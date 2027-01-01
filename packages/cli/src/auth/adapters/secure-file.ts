import { lstat, mkdir } from 'node:fs/promises';
import { basename, dirname, isAbsolute } from 'node:path';

import { replaceFileAtomic } from '@openclaw/fs-safe/atomic';
import { createPrivateDirectory } from '@openclaw/fs-safe/permissions';
import { root } from '@openclaw/fs-safe/root';
import type { OpenResult, Root } from '@openclaw/fs-safe/root';
import { readSecureFile } from '@openclaw/fs-safe/secure-file';

import { AuthError } from '../errors.js';
import {
  parseStoredOAuthGrant,
  serializeStoredOAuthGrant,
} from '../stored-grant.js';
import type { CredentialStore, CredentialStoreRead } from '../types.js';

const DEFAULT_MAX_BYTES = 64 * 1024;

function authError(
  code:
    | 'AUTH_CONFIGURATION_INVALID'
    | 'AUTH_CREDENTIAL_STORE_DELETE_FAILED'
    | 'AUTH_CREDENTIAL_STORE_READ_FAILED'
    | 'AUTH_CREDENTIAL_STORE_WRITE_FAILED'
    | 'AUTH_STORED_GRANT_INVALID',
  filePath: string,
  field?: string,
): AuthError {
  return new AuthError({
    code,
    context: field === undefined ? { filePath } : { field },
  });
}

function isMissing(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  try {
    return (
      Reflect.get(error, 'code') === 'ENOENT' ||
      Reflect.get(error, 'code') === 'not-found'
    );
  } catch {
    return false;
  }
}

async function requirePrivateDirectory(
  directoryPath: string,
  create: boolean,
): Promise<'missing' | 'present'> {
  if (create) {
    if (process.platform === 'win32') {
      await createPrivateDirectory(directoryPath);
    } else {
      await mkdir(directoryPath, { mode: 0o700, recursive: true });
    }
  }

  let directory;
  try {
    directory = await lstat(directoryPath);
  } catch (error) {
    if (isMissing(error)) return 'missing';
    throw error;
  }
  if (directory.isSymbolicLink() || !directory.isDirectory()) {
    throw new Error('private credential directory is not a directory');
  }
  if (process.platform !== 'win32' && (directory.mode & 0o777) !== 0o700) {
    throw new Error('private credential directory has the wrong mode');
  }
  return 'present';
}

function parseCredentialBuffer(buffer: Buffer, filePath: string) {
  let value: unknown;
  try {
    value = JSON.parse(buffer.toString('utf8'));
  } catch {
    throw authError('AUTH_STORED_GRANT_INVALID', filePath);
  }

  try {
    return parseStoredOAuthGrant(value);
  } catch {
    throw authError('AUTH_STORED_GRANT_INVALID', filePath);
  }
}

async function openExistingFile(
  privateRoot: Root,
  relativePath: string,
): Promise<OpenResult | undefined> {
  try {
    return await privateRoot.open(relativePath, {
      hardlinks: 'reject',
      symlinks: 'reject',
    });
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

async function closeOpenedFile(opened: OpenResult | undefined): Promise<void> {
  await opened?.handle.close();
}

function hasSameIdentity(first: OpenResult, second: OpenResult): boolean {
  return (
    first.stat.dev === second.stat.dev && first.stat.ino === second.stat.ino
  );
}

// Only an empty file or an rrweb login (even a stale one) may be replaced or
// deleted, so a mistyped --credential-file cannot destroy an unrelated file.
async function assertReplaceableCredentialFile(
  opened: OpenResult | undefined,
  maxBytes: number,
): Promise<void> {
  if (opened === undefined || opened.stat.size === 0) return;
  if (!opened.stat.isFile() || opened.stat.size > maxBytes) {
    throw new Error('credential destination is not an rrweb login');
  }
  const buffer = Buffer.alloc(opened.stat.size);
  const { bytesRead } = await opened.handle.read(buffer, 0, buffer.length, 0);
  let value: unknown;
  try {
    value = JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'));
  } catch {
    throw new Error('credential destination is not an rrweb login');
  }
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    !Object.hasOwn(value, 'clientId') ||
    !Object.hasOwn(value, 'refreshToken')
  ) {
    throw new Error('credential destination is not an rrweb login');
  }
}

async function assertDestinationUnchanged(
  privateRoot: Root,
  relativePath: string,
  initial: OpenResult | undefined,
): Promise<void> {
  const current = await openExistingFile(privateRoot, relativePath);
  try {
    if (
      (initial === undefined) !== (current === undefined) ||
      (initial !== undefined &&
        current !== undefined &&
        !hasSameIdentity(initial, current))
    ) {
      throw new Error('credential destination changed while staging');
    }
  } finally {
    await closeOpenedFile(current);
  }
}

export function createSecureFileCredentialStore(input: {
  readonly filePath: string;
  readonly maxBytes?: number;
  readonly operationTimeoutMs: number;
}): CredentialStore {
  if (!isAbsolute(input.filePath) || input.filePath.includes('\0')) {
    throw authError('AUTH_CONFIGURATION_INVALID', input.filePath, 'filePath');
  }
  const maxBytes = input.maxBytes ?? DEFAULT_MAX_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw authError('AUTH_CONFIGURATION_INVALID', input.filePath, 'maxBytes');
  }
  if (
    !Number.isSafeInteger(input.operationTimeoutMs) ||
    input.operationTimeoutMs <= 0
  ) {
    throw authError(
      'AUTH_CONFIGURATION_INVALID',
      input.filePath,
      'operationTimeoutMs',
    );
  }

  const filePath = input.filePath;
  const directoryPath = dirname(filePath);

  return {
    async read(): Promise<CredentialStoreRead> {
      try {
        if (
          (await requirePrivateDirectory(directoryPath, false)) === 'missing'
        ) {
          return { status: 'absent' };
        }
        const result = await readSecureFile({
          filePath,
          label: 'OAuth credential file',
          trust: { allowSymlink: false, trustedDirs: [directoryPath] },
          io: { maxBytes, timeoutMs: input.operationTimeoutMs },
        });
        if (
          process.platform !== 'win32' &&
          (result.stat.mode & 0o777) !== 0o600
        ) {
          throw new Error('OAuth credential file has the wrong mode');
        }
        return {
          status: 'present',
          grant: parseCredentialBuffer(result.buffer, filePath),
        };
      } catch (error) {
        if (isMissing(error)) return { status: 'absent' };
        if (
          typeof error === 'object' &&
          error !== null &&
          Reflect.get(error, 'code') === 'AUTH_STORED_GRANT_INVALID'
        ) {
          return {
            status: 'unavailable',
            error: authError('AUTH_STORED_GRANT_INVALID', filePath),
          };
        }
        return {
          status: 'unavailable',
          error: authError('AUTH_CREDENTIAL_STORE_READ_FAILED', filePath),
        };
      }
    },

    async replace(grant) {
      const content = serializeStoredOAuthGrant(grant);
      if (Buffer.byteLength(content, 'utf8') > maxBytes) {
        throw authError('AUTH_CREDENTIAL_STORE_WRITE_FAILED', filePath);
      }
      try {
        await requirePrivateDirectory(directoryPath, true);
        const relativePath = basename(filePath);
        const privateRoot = await root(directoryPath, {
          hardlinks: 'reject',
          symlinks: 'reject',
        });
        const initial = await openExistingFile(privateRoot, relativePath);
        try {
          await assertReplaceableCredentialFile(initial, maxBytes);
          await replaceFileAtomic({
            filePath,
            content,
            dirMode: 0o700,
            mode: 0o600,
            preserveExistingMode: false,
            syncTempFile: true,
            syncParentDir: true,
            destinationHardlinks: 'reject',
            renameIdentity: 'strict',
            throwOnCleanupError: true,
            beforeRename: async () => {
              await assertDestinationUnchanged(
                privateRoot,
                relativePath,
                initial,
              );
            },
          });
        } finally {
          await closeOpenedFile(initial);
        }
      } catch {
        throw authError('AUTH_CREDENTIAL_STORE_WRITE_FAILED', filePath);
      }
    },

    async delete() {
      try {
        if (
          (await requirePrivateDirectory(directoryPath, false)) === 'missing'
        ) {
          return 'absent';
        }
        const privateRoot = await root(directoryPath, {
          hardlinks: 'reject',
          symlinks: 'reject',
        });
        const relativePath = basename(filePath);
        const existing = await openExistingFile(privateRoot, relativePath);
        if (existing === undefined) return 'absent';
        try {
          await assertReplaceableCredentialFile(existing, maxBytes);
          await privateRoot.remove(relativePath);
          return 'deleted';
        } catch (error) {
          if (isMissing(error)) return 'absent';
          throw error;
        } finally {
          await closeOpenedFile(existing);
        }
      } catch {
        throw authError('AUTH_CREDENTIAL_STORE_DELETE_FAILED', filePath);
      }
    },
  };
}
