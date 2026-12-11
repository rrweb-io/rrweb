import {
  chmod,
  mkdtemp,
  mkdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { resolveRrwebCredential } from './credentials.js';

const publicKey = 'public_key_rr_browser-test-value';
const testPublicKey = 'test_public_key_rr_browser-test-value';
const privateKey = 'secret_key_rr_trusted-test-value';
const testPrivateKey = 'test_secret_key_rr_trusted-test-value';

describe('resolveRrwebCredential', () => {
  it('uses a nonempty environment value before any credential file', async () => {
    let fileRead = false;

    const result = await resolveRrwebCredential('public', {
      env: {
        RRWEB_PUBLIC_API_KEY: `  ${publicKey}\n`,
        RRWEB_PUBLIC_API_KEY_FILE: '/tmp/unused-public-key',
      },
      homeDir: '/home/agent',
      readFile: async () => {
        fileRead = true;
        throw new Error('environment precedence should avoid file access');
      },
      stat: async () => {
        throw new Error('environment precedence should avoid stat');
      },
    });

    expect(result).toBe(publicKey);
    expect(fileRead).toBe(false);
  });

  it('uses the explicit public credential file before the default file', async () => {
    const reads: string[] = [];

    const result = await resolveRrwebCredential('public', {
      env: { RRWEB_PUBLIC_API_KEY_FILE: '/run/secrets/rrweb-public' },
      homeDir: '/home/agent',
      readFile: async (path: string) => {
        reads.push(path);
        return `\n${testPublicKey}  `;
      },
      stat: async () => ({ mode: 0o100600 }),
    });

    expect(result).toBe(testPublicKey);
    expect(reads).toEqual(['/run/secrets/rrweb-public']);
  });

  it('uses the explicit private credential file and trims it', async () => {
    const result = await resolveRrwebCredential('private', {
      env: { RRWEB_PRIVATE_API_KEY_FILE: '/run/secrets/rrweb-private' },
      homeDir: '/home/agent',
      readFile: async () => ` \t${testPrivateKey}\r\n`,
      stat: async () => ({ mode: 0o100600 }),
    });

    expect(result).toBe(testPrivateKey);
  });

  it('treats a whitespace-only environment value as absent', async () => {
    const paths: string[] = [];

    const result = await resolveRrwebCredential('private', {
      env: {
        RRWEB_PRIVATE_API_KEY: ' \t\r\n',
        RRWEB_PRIVATE_API_KEY_FILE: '/run/secrets/rrweb-private',
      },
      readFile: async (path: string) => {
        paths.push(path);
        return privateKey;
      },
      stat: async () => ({ mode: 0o100600 }),
    });

    expect(result).toBe(privateKey);
    expect(paths).toEqual(['/run/secrets/rrweb-private']);
  });

  it.each([
    ['public', '/home/agent/.config/rrweb/pr-replay/public-api-key', publicKey],
    [
      'private',
      '/home/agent/.config/rrweb/pr-replay/private-api-key',
      privateKey,
    ],
  ] as const)(
    'uses the default %s credential file when no override exists',
    async (kind, expectedPath, value) => {
      const reads: string[] = [];

      const result = await resolveRrwebCredential(kind, {
        env: {},
        homeDir: '/home/agent',
        readFile: async (path: string) => {
          reads.push(path);
          return `${value}\n`;
        },
        stat: async () => ({ mode: 0o100600 }),
      });

      expect(result).toBe(value);
      expect(reads).toEqual([expectedPath]);
    },
  );

  it.each([
    ['public', publicKey],
    ['public', testPublicKey],
    ['private', privateKey],
    ['private', testPrivateKey],
  ] as const)(
    'accepts the supported %s key prefix for %s',
    async (kind, value) => {
      await expect(
        resolveRrwebCredential(kind, {
          env: {
            [kind === 'public'
              ? 'RRWEB_PUBLIC_API_KEY'
              : 'RRWEB_PRIVATE_API_KEY']: value,
          },
        }),
      ).resolves.toBe(value);
    },
  );

  it.each([
    ['public', privateKey],
    ['public', testPrivateKey],
    ['private', publicKey],
    ['private', testPublicKey],
    ['public', 'rr_public_unknown'],
    ['private', 'rr_secret_unknown'],
  ] as const)(
    'rejects an invalid %s key prefix without echoing the key',
    async (kind, value) => {
      const promise = resolveRrwebCredential(kind, {
        env: {
          [kind === 'public'
            ? 'RRWEB_PUBLIC_API_KEY'
            : 'RRWEB_PRIVATE_API_KEY']: value,
        },
      });

      await expect(promise).rejects.toThrow(/RRWEB_(PUBLIC|PRIVATE)_API_KEY/);
      await expect(promise).rejects.not.toThrow(value);
    },
  );

  it('accepts a credential file with mode 0600', async () => {
    const statPaths: string[] = [];

    await expect(
      resolveRrwebCredential('private', {
        env: { RRWEB_PRIVATE_API_KEY_FILE: '/secure/private-api-key' },
        readFile: async () => privateKey,
        stat: async (path: string) => {
          statPaths.push(path);
          return { mode: 0o100600 };
        },
      }),
    ).resolves.toBe(privateKey);
    expect(statPaths).toEqual(['/secure/private-api-key']);
  });

  it.each([0o100640, 0o100604, 0o100666])(
    'rejects credential file mode %s and requires mode 0600',
    async (mode) => {
      const promise = resolveRrwebCredential('private', {
        env: { RRWEB_PRIVATE_API_KEY_FILE: '/insecure/private-api-key' },
        readFile: async () => privateKey,
        stat: async () => ({ mode }),
      });

      await expect(promise).rejects.toThrow(/\/insecure\/private-api-key/);
      await expect(promise).rejects.toThrow(/0600/);
      await expect(promise).rejects.not.toThrow(privateKey);
    },
  );

  it('requires owner read and write permissions instead of accepting mode 0400', async () => {
    const promise = resolveRrwebCredential('private', {
      env: { RRWEB_PRIVATE_API_KEY_FILE: '/read-only/private-api-key' },
      readFile: async () => privateKey,
      stat: async () => ({ mode: 0o100400 }),
    });

    await expect(promise).rejects.toThrow(/0600/);
    await expect(promise).rejects.not.toThrow(privateKey);
  });

  it('rejects an insecure default credential file after checking its mode', async () => {
    const defaultPath = '/home/agent/.config/rrweb/pr-replay/private-api-key';
    const statPaths: string[] = [];
    const promise = resolveRrwebCredential('private', {
      env: {},
      homeDir: '/home/agent',
      readFile: async () => privateKey,
      stat: async (path: string) => {
        statPaths.push(path);
        return { mode: 0o100644 };
      },
    });

    await expect(promise).rejects.toThrow(defaultPath);
    await expect(promise).rejects.toThrow(/0600/);
    await expect(promise).rejects.not.toThrow(privateKey);
    expect(statPaths).toEqual([defaultPath]);
  });

  it('does not fall back when an explicit credential file is unreadable', async () => {
    const paths: string[] = [];

    const promise = resolveRrwebCredential('private', {
      env: { RRWEB_PRIVATE_API_KEY_FILE: '/missing/private-api-key' },
      homeDir: '/home/agent',
      readFile: async (path: string) => {
        paths.push(path);
        if (path === '/missing/private-api-key') {
          throw new Error('ENOENT');
        }
        return privateKey;
      },
      stat: async () => ({ mode: 0o100600 }),
    });

    await expect(promise).rejects.toThrow(/\/missing\/private-api-key/);
    await expect(promise).rejects.not.toThrow(privateKey);
    expect(paths).toEqual(['/missing/private-api-key']);
  });

  it('does not fall back when an explicit credential file is empty', async () => {
    const paths: string[] = [];

    const promise = resolveRrwebCredential('public', {
      env: { RRWEB_PUBLIC_API_KEY_FILE: '/empty/public-api-key' },
      homeDir: '/home/agent',
      readFile: async (path: string) => {
        paths.push(path);
        return path === '/empty/public-api-key' ? ' \n' : publicKey;
      },
      stat: async () => ({ mode: 0o100600 }),
    });

    await expect(promise).rejects.toThrow(/\/empty\/public-api-key/);
    expect(paths).toEqual(['/empty/public-api-key']);
  });

  it('names the missing variable and default file without exposing another key', async () => {
    const unrelatedSecret = 'secret_key_rr_do-not-print-this';
    const promise = resolveRrwebCredential('public', {
      env: { RRWEB_PRIVATE_API_KEY: unrelatedSecret },
      homeDir: '/home/agent',
      readFile: async () => {
        throw new Error('ENOENT');
      },
      stat: async () => {
        throw new Error('ENOENT');
      },
    });

    await expect(promise).rejects.toThrow(/RRWEB_PUBLIC_API_KEY/);
    await expect(promise).rejects.toThrow(
      /\/home\/agent\/\.config\/rrweb\/pr-replay\/public-api-key/,
    );
    await expect(promise).rejects.not.toThrow(unrelatedSecret);
  });

  it('rejects a symlink without following it to a credential', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'rrweb-credential-'));
    const targetPath = join(directory, 'private-target');
    const linkPath = join(directory, 'private-api-key');

    try {
      await writeFile(targetPath, privateKey, { mode: 0o600 });
      await chmod(targetPath, 0o600);
      await symlink(targetPath, linkPath);

      const promise = resolveRrwebCredential('private', {
        env: { RRWEB_PRIVATE_API_KEY_FILE: linkPath },
      });

      await expect(promise).rejects.toThrow(linkPath);
      await expect(promise).rejects.not.toThrow(privateKey);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects a nonregular credential path', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'rrweb-credential-'));
    const nonregularPath = join(directory, 'private-api-key');

    try {
      await mkdir(nonregularPath, { mode: 0o700 });
      const promise = resolveRrwebCredential('private', {
        env: { RRWEB_PRIVATE_API_KEY_FILE: nonregularPath },
      });

      await expect(promise).rejects.toThrow(nonregularPath);
      await expect(promise).rejects.not.toThrow(privateKey);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
