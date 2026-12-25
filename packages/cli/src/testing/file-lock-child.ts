import { existsSync, renameSync, watch } from 'node:fs';
import { access, readFile, rename, writeFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';

import { createFsSafeCredentialLock } from '../auth/adapters/file-lock.js';

const [operation, targetPath, argument, staleMsInput, timeoutMsInput] =
  process.argv.slice(2);

if (!operation || !targetPath) {
  throw new Error('operation and targetPath are required');
}

if (operation === 'replace-on-reclaim') {
  const replacementPath = `${targetPath}.replacement`;
  const reclaimPath = `${targetPath}.reclaim`;
  await writeFile(replacementPath, 'fresh replacement');
  await new Promise<void>((resolve, reject) => {
    let replaced = false;
    const finish = () => {
      replaced = true;
      try {
        renameSync(replacementPath, targetPath);
        process.stdout.write('replaced\n');
        clearTimeout(timeout);
        clearInterval(poll);
        watcher.close();
        resolve();
      } catch (error) {
        clearTimeout(timeout);
        clearInterval(poll);
        watcher.close();
        reject(error);
      }
    };
    const inspect = (filename?: string | Buffer | null) => {
      if (
        replaced ||
        (filename != null && filename.toString() !== basename(reclaimPath)) ||
        !existsSync(reclaimPath)
      ) {
        return;
      }
      finish();
    };
    const watcher = watch(dirname(targetPath), (_event, filename) => {
      inspect(filename);
    });
    const poll = setInterval(() => inspect(), 1);
    const timeout = setTimeout(() => {
      clearInterval(poll);
      watcher.close();
      reject(new Error('timed out waiting for reclaim guard'));
    }, 5_000);
    process.stdout.write('armed\n');
  });
  process.exit(0);
}

const staleMs = staleMsInput === undefined ? 30_000 : Number(staleMsInput);
const credentialsLock = createFsSafeCredentialLock({
  targetPath,
  timeoutMs: timeoutMsInput === undefined ? 5_000 : Number(timeoutMsInput),
  staleMs,
});

const protectedOperation =
  operation === 'contend'
    ? 'once'
    : operation === 'contended-read'
    ? 'read'
    : operation;

async function runProtectedOperation(
  credentialsLock: ReturnType<typeof createFsSafeCredentialLock>,
): Promise<void> {
  await credentialsLock.runExclusive(async () => {
    process.stdout.write('acquired\n');
    if (protectedOperation === 'hold') {
      if (!argument) throw new Error('release path is required');
      while (true) {
        try {
          await access(argument);
          break;
        } catch {
          await new Promise((resolve_) => setTimeout(resolve_, 10));
        }
      }
    } else if (protectedOperation === 'read') {
      if (!argument) throw new Error('data path is required');
      process.stdout.write(`value:${await readFile(argument, 'utf8')}\n`);
    } else if (protectedOperation === 'replace') {
      const replacement = `${targetPath}.replacement`;
      await writeFile(replacement, 'replacement');
      await rename(replacement, targetPath);
    } else if (protectedOperation !== 'once') {
      throw new Error('unsupported operation');
    }
  });
}

process.stdout.write('attempting\n');
try {
  await runProtectedOperation(credentialsLock);
} catch (error) {
  if (
    (operation === 'replace' ||
      operation === 'contend' ||
      operation === 'contended-read') &&
    typeof error === 'object' &&
    error !== null &&
    Reflect.get(error, 'code') === 'AUTH_CREDENTIAL_STORE_UNAVAILABLE'
  ) {
    if (operation === 'replace') {
      process.stdout.write('compromised\n');
    } else {
      process.stdout.write('blocked\n');
      await runProtectedOperation(
        createFsSafeCredentialLock({
          targetPath,
          timeoutMs: 5_000,
          staleMs,
        }),
      );
    }
  } else {
    throw error;
  }
}
