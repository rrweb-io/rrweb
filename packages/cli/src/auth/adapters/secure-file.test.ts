import type * as FsAtomicModule from '@openclaw/fs-safe/atomic';
import { spawnSync } from 'node:child_process';
import {
  access,
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { __setFsSafeTestHooksForTest } from '@openclaw/fs-safe/test-hooks';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

import { createSecureFileCredentialStore } from './secure-file';
import type { StoredOAuthGrant } from '../types';

const atomicFault = vi.hoisted(() => ({
  afterCall: undefined as (() => Promise<void>) | undefined,
  beforeCall: undefined as (() => Promise<void>) | undefined,
  beforeRename: undefined as
    | ((input: { filePath: string; tempPath: string }) => Promise<void>)
    | undefined,
}));

vi.mock('@openclaw/fs-safe/atomic', async (importOriginal) => {
  const actual = await importOriginal<typeof FsAtomicModule>();
  return {
    ...actual,
    replaceFileAtomic: (
      options: Parameters<typeof actual.replaceFileAtomic>[0],
    ) => {
      const execute = () =>
        actual.replaceFileAtomic({
          ...options,
          beforeRename: async (input) => {
            await atomicFault.beforeRename?.(input);
            await options.beforeRename?.(input);
          },
        });
      const result =
        atomicFault.beforeCall === undefined
          ? execute()
          : atomicFault.beforeCall().then(execute);
      return atomicFault.afterCall === undefined
        ? result
        : result.then(async (value) => {
            await atomicFault.afterCall?.();
            return value;
          });
    },
  };
});

const temporaryDirectories: string[] = [];

const storedGrant = {
  version: 1,
  issuer: 'https://clerk.example.test',
  clientId: 'client_123',
  refreshToken: 'refresh-token-old',
  tenantId: 'org_123',
  userId: 'user_123',
  grantedScopes: ['shareable_links:manage', 'user:org:read', 'offline_access'],
  updatedAt: '2026-09-04T12:00:00.000Z',
} as const satisfies StoredOAuthGrant;

async function temporaryFilePath(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'rrweb-secure-file-'));
  temporaryDirectories.push(root);
  return join(root, 'private', 'oauth.json');
}

function store(filePath: string, maxBytes = 4096) {
  return createSecureFileCredentialStore({
    filePath,
    maxBytes,
    operationTimeoutMs: 500,
  });
}

afterEach(async () => {
  atomicFault.beforeRename = undefined;
  atomicFault.beforeCall = undefined;
  atomicFault.afterCall = undefined;
  __setFsSafeTestHooksForTest();
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { force: true, recursive: true })),
  );
});

describe('secure file credential store', () => {
  it('validates its public configuration before touching the filesystem', () => {
    expect(() =>
      createSecureFileCredentialStore({
        filePath: 'relative.json',
        operationTimeoutMs: 100,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: 'AUTH_CONFIGURATION_INVALID',
        context: { field: 'filePath' },
      }),
    );
    expect(() =>
      createSecureFileCredentialStore({
        filePath: '/tmp/oauth.json',
        maxBytes: 0,
        operationTimeoutMs: 100,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: 'AUTH_CONFIGURATION_INVALID',
        context: { field: 'maxBytes' },
      }),
    );
    expect(() =>
      createSecureFileCredentialStore({
        filePath: '/tmp/oauth.json',
        operationTimeoutMs: 0,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: 'AUTH_CONFIGURATION_INVALID',
        context: { field: 'operationTimeoutMs' },
      }),
    );
  });

  it('distinguishes a missing record from a present strict record', async () => {
    const filePath = await temporaryFilePath();
    const credentials = store(filePath);

    await expect(credentials.read()).resolves.toEqual({ status: 'absent' });
    await credentials.replace(storedGrant);
    await expect(credentials.read()).resolves.toEqual({
      status: 'present',
      grant: storedGrant,
    });
  });

  it('creates POSIX-private directories and files', async () => {
    const filePath = await temporaryFilePath();
    await store(filePath).replace(storedGrant);

    if (process.platform !== 'win32') {
      expect((await lstat(dirname(filePath))).mode & 0o777).toBe(0o700);
      expect((await lstat(filePath)).mode & 0o777).toBe(0o600);
    }
  });

  it('rejects an oversized replacement before mutating the filesystem', async () => {
    const filePath = await temporaryFilePath();
    const privateDirectory = dirname(filePath);
    const credentials = store(filePath, 1);

    const error = await credentials
      .replace(storedGrant)
      .catch((cause) => cause);

    expect(error).toMatchObject({
      code: 'AUTH_CREDENTIAL_STORE_WRITE_FAILED',
      message: 'The credential store could not be updated.',
    });
    expect(JSON.stringify(error)).not.toContain(storedGrant.refreshToken);
    await expect(access(privateDirectory)).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expect(access(filePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects oversized and corrupt records without exposing contents', async () => {
    const filePath = await temporaryFilePath();
    await mkdir(dirname(filePath), { mode: 0o700 });
    await writeFile(filePath, '{private-corrupt-value}', { mode: 0o600 });
    await expect(store(filePath, 4).read()).resolves.toMatchObject({
      status: 'unavailable',
      error: {
        code: 'AUTH_CREDENTIAL_STORE_READ_FAILED',
        message: 'The credential store could not be read.',
      },
    });
    const corrupt = await store(filePath).read();
    expect(corrupt).toMatchObject({
      status: 'unavailable',
      error: {
        code: 'AUTH_STORED_GRANT_INVALID',
        message: 'The stored OAuth grant is invalid.',
      },
    });
    expect(JSON.stringify(corrupt)).not.toContain('private-corrupt-value');
  });

  it.runIf(process.platform !== 'win32')(
    'rejects wrong directory and file modes',
    async () => {
      const filePath = await temporaryFilePath();
      await mkdir(dirname(filePath), { mode: 0o755 });
      await writeFile(filePath, JSON.stringify(storedGrant), { mode: 0o644 });

      await expect(store(filePath).read()).resolves.toMatchObject({
        status: 'unavailable',
        error: { code: 'AUTH_CREDENTIAL_STORE_READ_FAILED' },
      });

      await chmod(dirname(filePath), 0o700);
      await chmod(filePath, 0o600);
      await expect(store(filePath).read()).resolves.toMatchObject({
        status: 'present',
      });
    },
  );

  it('rejects symlinks and directories', async () => {
    const filePath = await temporaryFilePath();
    await mkdir(dirname(filePath), { mode: 0o700 });
    const target = join(
      dirname(dirname(filePath)),
      process.platform === 'win32' ? 'target-directory' : 'target.json',
    );
    if (process.platform === 'win32') {
      await mkdir(target);
      await symlink(target, filePath, 'junction');
    } else {
      await writeFile(target, JSON.stringify(storedGrant), { mode: 0o600 });
      await symlink(target, filePath);
    }

    await expect(store(filePath).read()).resolves.toMatchObject({
      status: 'unavailable',
      error: { code: 'AUTH_CREDENTIAL_STORE_READ_FAILED' },
    });

    await rm(filePath);
    await mkdir(filePath);
    await expect(store(filePath).read()).resolves.toMatchObject({
      status: 'unavailable',
      error: { code: 'AUTH_CREDENTIAL_STORE_READ_FAILED' },
    });
  });

  it.runIf(process.platform !== 'win32')(
    'rejects a FIFO without blocking',
    async () => {
      const filePath = await temporaryFilePath();
      await mkdir(dirname(filePath), { mode: 0o700 });
      const result = spawnSync('mkfifo', [filePath]);
      expect(result.status).toBe(0);

      await expect(store(filePath).read()).resolves.toMatchObject({
        status: 'unavailable',
        error: { code: 'AUTH_CREDENTIAL_STORE_READ_FAILED' },
      });
    },
  );

  it('does not replace or delete a symbolic-link destination', async () => {
    const filePath = await temporaryFilePath();
    const deletePath = join(dirname(filePath), 'oauth-delete.json');
    const target = join(
      dirname(dirname(filePath)),
      process.platform === 'win32' ? 'target-directory' : 'target.json',
    );
    await mkdir(dirname(filePath), { mode: 0o700 });
    if (process.platform === 'win32') {
      await mkdir(target);
      await symlink(target, filePath, 'junction');
      await symlink(target, deletePath, 'junction');
    } else {
      await writeFile(target, 'target contents', { mode: 0o600 });
      await symlink(target, filePath);
      await symlink(target, deletePath);
    }

    await expect(store(filePath).replace(storedGrant)).rejects.toMatchObject({
      code: 'AUTH_CREDENTIAL_STORE_WRITE_FAILED',
    });
    await expect(store(deletePath).delete()).rejects.toMatchObject({
      code: 'AUTH_CREDENTIAL_STORE_DELETE_FAILED',
    });
    expect((await lstat(filePath)).isSymbolicLink()).toBe(true);
    expect((await lstat(deletePath)).isSymbolicLink()).toBe(true);
    if (process.platform === 'win32') {
      expect((await lstat(target)).isDirectory()).toBe(true);
    } else {
      expect(await readFile(target, 'utf8')).toBe('target contents');
    }
  });

  it.runIf(process.platform !== 'win32')(
    'rejects a destination replaced by a symbolic link while staging',
    async () => {
      const filePath = await temporaryFilePath();
      const target = join(dirname(dirname(filePath)), 'raced-target.json');
      await mkdir(dirname(filePath), { mode: 0o700 });
      await writeFile(filePath, JSON.stringify(storedGrant), { mode: 0o600 });
      await writeFile(target, 'target contents', { mode: 0o600 });
      atomicFault.beforeRename = async () => {
        await rm(filePath);
        await symlink(target, filePath);
      };

      await expect(store(filePath).replace(storedGrant)).rejects.toMatchObject({
        code: 'AUTH_CREDENTIAL_STORE_WRITE_FAILED',
      });
      expect((await lstat(filePath)).isSymbolicLink()).toBe(true);
      expect(await readFile(target, 'utf8')).toBe('target contents');
    },
  );

  it('does not replace or delete a file that is not an rrweb login', async () => {
    const filePath = await temporaryFilePath();
    const deletePath = join(dirname(filePath), 'id_ed25519');
    await mkdir(dirname(filePath), { mode: 0o700 });
    for (const path of [filePath, deletePath]) {
      await writeFile(path, 'unrelated private key', { mode: 0o600 });
    }

    await expect(store(filePath).replace(storedGrant)).rejects.toMatchObject({
      code: 'AUTH_CREDENTIAL_STORE_WRITE_FAILED',
    });
    await expect(store(deletePath).delete()).rejects.toMatchObject({
      code: 'AUTH_CREDENTIAL_STORE_DELETE_FAILED',
    });
    expect(await readFile(filePath, 'utf8')).toBe('unrelated private key');
    expect(await readFile(deletePath, 'utf8')).toBe('unrelated private key');
  });

  it('does not replace JSON that lacks rrweb login fields', async () => {
    const filePath = await temporaryFilePath();
    await mkdir(dirname(filePath), { mode: 0o700 });
    const unrelated = JSON.stringify({ name: 'app', version: '1.0.0' });
    await writeFile(filePath, unrelated, { mode: 0o600 });

    await expect(store(filePath).replace(storedGrant)).rejects.toMatchObject({
      code: 'AUTH_CREDENTIAL_STORE_WRITE_FAILED',
    });
    expect(await readFile(filePath, 'utf8')).toBe(unrelated);
  });

  it('replaces an empty file or a stale rrweb login', async () => {
    const filePath = await temporaryFilePath();
    const stalePath = join(dirname(filePath), 'stale.json');
    await mkdir(dirname(filePath), { mode: 0o700 });
    await writeFile(filePath, '', { mode: 0o600 });
    await writeFile(
      stalePath,
      JSON.stringify({ version: 0, clientId: 'old', refreshToken: 'old' }),
      { mode: 0o600 },
    );

    for (const path of [filePath, stalePath]) {
      await store(path).replace(storedGrant);
      await expect(store(path).read()).resolves.toEqual({
        status: 'present',
        grant: storedGrant,
      });
    }
    await expect(store(stalePath).delete()).resolves.toBe('deleted');
  });

  it('does not replace or delete a directory destination', async () => {
    const filePath = await temporaryFilePath();
    const deletePath = join(dirname(filePath), 'oauth-delete.json');
    await mkdir(dirname(filePath), { mode: 0o700 });
    await mkdir(filePath);
    await mkdir(deletePath);

    await expect(store(filePath).replace(storedGrant)).rejects.toMatchObject({
      code: 'AUTH_CREDENTIAL_STORE_WRITE_FAILED',
    });
    await expect(store(deletePath).delete()).rejects.toMatchObject({
      code: 'AUTH_CREDENTIAL_STORE_DELETE_FAILED',
    });
    expect((await lstat(filePath)).isDirectory()).toBe(true);
    expect((await lstat(deletePath)).isDirectory()).toBe(true);
  });

  it.runIf(process.platform !== 'win32')(
    'does not replace or delete a FIFO destination',
    async () => {
      const filePath = await temporaryFilePath();
      const deletePath = join(dirname(filePath), 'oauth-delete.json');
      await mkdir(dirname(filePath), { mode: 0o700 });
      expect(spawnSync('mkfifo', [filePath]).status).toBe(0);
      expect(spawnSync('mkfifo', [deletePath]).status).toBe(0);

      await expect(store(filePath).replace(storedGrant)).rejects.toMatchObject({
        code: 'AUTH_CREDENTIAL_STORE_WRITE_FAILED',
      });
      await expect(store(deletePath).delete()).rejects.toMatchObject({
        code: 'AUTH_CREDENTIAL_STORE_DELETE_FAILED',
      });
      expect((await lstat(filePath)).isFIFO()).toBe(true);
      expect((await lstat(deletePath)).isFIFO()).toBe(true);
    },
  );

  it('does not replace or delete a hardlinked destination', async () => {
    const filePath = await temporaryFilePath();
    const peerPath = join(dirname(filePath), 'oauth-peer.json');
    const deletePath = join(dirname(filePath), 'oauth-delete.json');
    const deletePeerPath = join(dirname(filePath), 'oauth-delete-peer.json');
    const content = JSON.stringify(storedGrant);
    await mkdir(dirname(filePath), { mode: 0o700 });
    await writeFile(filePath, content, { mode: 0o600 });
    await link(filePath, peerPath);
    await writeFile(deletePath, content, { mode: 0o600 });
    await link(deletePath, deletePeerPath);

    await expect(store(filePath).replace(storedGrant)).rejects.toMatchObject({
      code: 'AUTH_CREDENTIAL_STORE_WRITE_FAILED',
    });
    await expect(store(deletePath).delete()).rejects.toMatchObject({
      code: 'AUTH_CREDENTIAL_STORE_DELETE_FAILED',
    });
    expect(await readFile(filePath, 'utf8')).toBe(content);
    expect(await readFile(peerPath, 'utf8')).toBe(content);
    expect(await readFile(deletePath, 'utf8')).toBe(content);
    expect(await readFile(deletePeerPath, 'utf8')).toBe(content);
  });

  it('preserves the old complete record when staging fails before writing', async () => {
    const filePath = await temporaryFilePath();
    const credentials = store(filePath);
    await credentials.replace(storedGrant);
    atomicFault.beforeCall = async () => {
      throw new Error('injected pre-write failure');
    };

    await expect(
      credentials.replace({
        ...storedGrant,
        refreshToken: 'refresh-token-new',
      }),
    ).rejects.toMatchObject({ code: 'AUTH_CREDENTIAL_STORE_WRITE_FAILED' });
    expect(JSON.parse(await readFile(filePath, 'utf8'))).toEqual(storedGrant);
  });

  it('preserves old-or-new complete JSON when failure is injected after writing', async () => {
    const filePath = await temporaryFilePath();
    const credentials = store(filePath);
    await credentials.replace(storedGrant);
    atomicFault.beforeRename = async () => {
      throw new Error('injected after-write failure');
    };
    const next = { ...storedGrant, refreshToken: 'refresh-token-new' };

    await expect(credentials.replace(next)).rejects.toMatchObject({
      code: 'AUTH_CREDENTIAL_STORE_WRITE_FAILED',
    });
    expect([storedGrant, next]).toContainEqual(
      JSON.parse(await readFile(filePath, 'utf8')),
    );
  });

  it('leaves the complete new record when a post-publication failure is reported', async () => {
    const filePath = await temporaryFilePath();
    const credentials = store(filePath);
    await credentials.replace(storedGrant);
    const next = { ...storedGrant, refreshToken: 'refresh-token-new' };
    atomicFault.afterCall = async () => {
      throw new Error('injected post-publication failure');
    };

    await expect(credentials.replace(next)).rejects.toMatchObject({
      code: 'AUTH_CREDENTIAL_STORE_WRITE_FAILED',
    });
    expect(JSON.parse(await readFile(filePath, 'utf8'))).toEqual(next);
  });

  it('never exposes partial JSON to concurrent readers', async () => {
    const filePath = await temporaryFilePath();
    const credentials = store(filePath);
    await credentials.replace(storedGrant);
    const next = { ...storedGrant, refreshToken: 'refresh-token-new' };

    const reads = Array.from({ length: 100 }, async () => credentials.read());
    await credentials.replace(next);
    const results = await Promise.all(reads);

    for (const result of results) {
      expect(result.status).toBe('present');
      if (result.status === 'present') {
        expect([storedGrant.refreshToken, next.refreshToken]).toContain(
          result.grant.refreshToken,
        );
      }
    }
  });

  it('uses root-bounded deletion and reports absent entries', async () => {
    const filePath = await temporaryFilePath();
    const credentials = store(filePath);
    await expect(credentials.delete()).resolves.toBe('absent');
    await credentials.replace(storedGrant);
    await expect(credentials.delete()).resolves.toBe('deleted');
    await expect(credentials.delete()).resolves.toBe('absent');
  });
});
