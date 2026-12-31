import { lstat, mkdir } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';

import { acquireFileLock } from '@openclaw/fs-safe/file-lock';
import { createPrivateDirectory } from '@openclaw/fs-safe/permissions';
import { root } from '@openclaw/fs-safe/root';

import { AuthError } from '../errors.js';

export interface CredentialLock {
  runExclusive<T>(operation: () => Promise<T>): Promise<T>;
}

function configurationError(field: string): AuthError {
  return new AuthError({
    code: 'AUTH_CONFIGURATION_INVALID',
    context: { field },
  });
}

function unavailableError(targetPath: string): AuthError {
  return new AuthError({
    code: 'AUTH_CREDENTIAL_STORE_UNAVAILABLE',
    context: { targetPath },
  });
}

async function ensurePrivateDirectory(directoryPath: string): Promise<void> {
  if (process.platform === 'win32') {
    await createPrivateDirectory(directoryPath);
  } else {
    await mkdir(directoryPath, { mode: 0o700, recursive: true });
  }
  const directory = await lstat(directoryPath);
  if (directory.isSymbolicLink() || !directory.isDirectory()) {
    throw new Error('credential lock directory is not a directory');
  }
  if (process.platform !== 'win32' && (directory.mode & 0o777) !== 0o700) {
    throw new Error('credential lock directory has the wrong mode');
  }
}

function pidFromPayload(value: unknown): number | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  try {
    const pid = Reflect.get(value, 'pid');
    return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (typeof error !== 'object' || error === null) return true;
    try {
      return Reflect.get(error, 'code') !== 'ESRCH';
    } catch {
      return true;
    }
  }
}

export function createFsSafeCredentialLock(input: {
  readonly targetPath: string;
  readonly timeoutMs: number;
  readonly staleMs: number;
}): CredentialLock {
  if (!isAbsolute(input.targetPath) || input.targetPath.includes('\0')) {
    throw configurationError('targetPath');
  }
  if (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs <= 0) {
    throw configurationError('timeoutMs');
  }
  if (!Number.isSafeInteger(input.staleMs) || input.staleMs <= 0) {
    throw configurationError('staleMs');
  }

  const targetPath = input.targetPath;
  const directoryPath = dirname(targetPath);
  // Confirm the owner stays absent briefly before allowing fs-safe's
  // unchanged-snapshot reclaim. A reused PID therefore fails closed.
  const staleOwnerConfirmationMs = Math.min(25, input.timeoutMs);

  return {
    async runExclusive<T>(operation: () => Promise<T>): Promise<T> {
      try {
        await ensurePrivateDirectory(directoryPath);
      } catch {
        throw unavailableError(targetPath);
      }

      let lock;
      try {
        const lockRoot = await root(directoryPath, {
          hardlinks: 'reject',
          mode: 0o600,
          symlinks: 'reject',
        });
        lock = await acquireFileLock(targetPath, {
          lockPath: targetPath,
          lockRoot,
          staleMs: input.staleMs,
          timeoutMs: input.timeoutMs,
          retry: {
            factor: 1,
            minTimeout: 10,
            maxTimeout: 50,
            randomize: false,
          },
          staleRecovery: 'remove-if-unchanged',
          payload: () => ({
            createdAt: new Date().toISOString(),
            pid: process.pid,
          }),
          shouldRemoveStaleLock: async ({ payload }) => {
            const pid = pidFromPayload(payload);
            if (pid === undefined || processIsAlive(pid)) return false;
            await new Promise((resolve) =>
              setTimeout(resolve, staleOwnerConfirmationMs),
            );
            return !processIsAlive(pid);
          },
        });
      } catch {
        throw unavailableError(targetPath);
      }

      let operationFailed = false;
      let operationError: unknown;
      let result!: T;
      try {
        result = await operation();
      } catch (error) {
        operationFailed = true;
        operationError = error;
      }

      let lockFailed = false;
      try {
        lockFailed = !(await lock.verifyStillHeld());
      } catch {
        lockFailed = true;
      }
      try {
        await lock.release();
      } catch {
        lockFailed = true;
      }

      if (lockFailed) throw unavailableError(targetPath);
      if (operationFailed) throw operationError;
      return result;
    },
  };
}
