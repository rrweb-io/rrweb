import { mkdir, mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { writeTextAtomic } from '@openclaw/fs-safe/atomic';
import { FsSafeError, categorizeFsSafeError } from '@openclaw/fs-safe/errors';
import { acquireFileLock } from '@openclaw/fs-safe/file-lock';
import {
  createPrivateDirectory,
  inspectPathPermissions,
} from '@openclaw/fs-safe/permissions';
import { readSecureFile } from '@openclaw/fs-safe/secure-file';
import { fileStore } from '@openclaw/fs-safe/store';
import {
  __setFsSafeTestHooksForTest,
  getFsSafeTestHooks,
} from '@openclaw/fs-safe/test-hooks';
import envPaths from 'env-paths';
import { afterEach, describe, expect, it } from 'vite-plus/test';

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'rrweb-fs-safe-contract-'));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  __setFsSafeTestHooksForTest();
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, {
        force: true,
        recursive: true,
      }),
    ),
  );
});

describe('@openclaw/fs-safe exact subpath contracts', () => {
  it('stores and reads a private file through /store and /secure-file', async () => {
    const rootDir = await temporaryDirectory();
    const store = fileStore({ rootDir, private: true });
    const filePath = await store.writeText('credentials/token.txt', 'secret', {
      mode: 0o600,
    });

    const result = await readSecureFile({
      filePath,
      trust: { trustedDirs: [rootDir] },
    });

    expect(result.buffer.toString('utf8')).toBe('secret');
    expect(result.realPath).toBe(await realpath(filePath));
    expect(result.permissions?.ok).toBe(true);
    if (process.platform === 'win32') {
      expect(result.permissions).toMatchObject({
        source: 'windows-acl',
        ownerTrusted: true,
        worldReadable: false,
        worldWritable: false,
        groupReadable: false,
        groupWritable: false,
      });
    } else {
      expect(result.stat.mode & 0o777).toBe(0o600);
      expect((await stat(dirname(filePath))).mode & 0o777).toBe(0o700);
    }
  });

  it('writes atomically and creates private directories through exact subpaths', async () => {
    const rootDir = await temporaryDirectory();
    const privateDirectory = join(rootDir, 'private');
    const filePath = join(privateDirectory, 'state.json');

    if (process.platform === 'win32') {
      await createPrivateDirectory(privateDirectory);
    } else {
      await mkdir(privateDirectory, { mode: 0o700 });
    }
    await writeTextAtomic(filePath, '{"ok":true}', { mode: 0o600 });

    const permissions = await inspectPathPermissions(filePath);
    expect(permissions.isDir).toBe(false);
    if (process.platform !== 'win32') {
      expect(permissions.ok).toBe(true);
      expect(permissions.worldReadable).toBe(false);
      expect(permissions.groupReadable).toBe(false);
    }
  });

  it('acquires and releases a sidecar lock through /file-lock', async () => {
    const rootDir = await temporaryDirectory();
    const targetPath = join(rootDir, 'credentials.json');
    const lock = await acquireFileLock(targetPath, {
      staleMs: 30_000,
      payload: () => ({ pid: process.pid }),
    });

    expect(await lock.verifyStillHeld()).toBe(true);
    await lock.release();
    expect(await lock.verifyStillHeld()).toBe(false);
  });

  it('exposes categorized errors through /errors', () => {
    const error = new FsSafeError('insecure-permissions', 'too broad');

    expect(error).toMatchObject({
      category: 'policy',
      code: 'insecure-permissions',
      message: 'too broad',
    });
    expect(categorizeFsSafeError('read-failed')).toBe('operational');
  });

  it('exposes isolated hooks through /test-hooks', () => {
    const hook = () => undefined;

    __setFsSafeTestHooksForTest({ beforeSiblingTempWrite: hook });

    expect(getFsSafeTestHooks()?.beforeSiblingTempWrite).toBe(hook);
  });
});

describe('env-paths contract', () => {
  it('returns distinct per-user locations for CLI state', () => {
    const paths = envPaths('rrweb', { suffix: '' });

    expect(paths.config).toBeTruthy();
    expect(paths.data).toBeTruthy();
    expect(paths.cache).toBeTruthy();
    expect(new Set([paths.config, paths.data, paths.cache])).toHaveLength(3);
  });
});
