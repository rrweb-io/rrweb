import type * as KeytarModule from '@github/keytar';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vite-plus/test';

type Keytar = typeof KeytarModule;

const entryIdentity = (): { account: string; service: string } => ({
  account: `contract-account-${randomUUID()}`,
  service: `dev.rrweb.cli.contract.${randomUUID()}`,
});

const contractMode = process.env.RRWEB_CLI_KEYRING_CONTRACT_MODE;
const expectedRuntime = process.env.RRWEB_CLI_KEYRING_EXPECTED_RUNTIME;

const loadKeytar = async (): Promise<Keytar> => {
  const module = (await import('@github/keytar')) as Keytar & {
    default?: Keytar;
  };
  const keytar = module.default ?? module;
  expect(keytar).toMatchObject({
    deletePassword: expect.any(Function),
    getPassword: expect.any(Function),
    setPassword: expect.any(Function),
  });
  return keytar;
};

const unavailableProbe = (service: string, account: string): void => {
  const script = [
    "const module = await import('@github/keytar');",
    'const keytar = module.default ?? module;',
    'try {',
    `  await keytar.getPassword(${JSON.stringify(service)}, ${JSON.stringify(
      account,
    )});`,
    "  console.error('BACKEND_RESOLVED');",
    '  process.exitCode = 2;',
    '} catch {',
    "  console.log('BACKEND_UNAVAILABLE');",
    '}',
  ].join('\n');
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '--eval', script],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        DBUS_SESSION_BUS_ADDRESS:
          'unix:path=/tmp/rrweb-keytar-contract-no-such-bus',
      },
      timeout: 10_000,
    },
  );

  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('BACKEND_UNAVAILABLE\n');
  expect(result.stderr).toBe('');
};

describe('keytar contract mode', () => {
  it('accepts only explicit available or unavailable modes', () => {
    expect(
      contractMode === undefined ||
        contractMode === 'available' ||
        contractMode === 'unavailable',
    ).toBe(true);
  });

  it('attests the explicitly selected JavaScript runtime', () => {
    expect(
      expectedRuntime === undefined ||
        expectedRuntime === 'bun' ||
        expectedRuntime === 'node-22' ||
        expectedRuntime === 'node-24',
    ).toBe(true);

    if (expectedRuntime === 'bun') {
      expect(process.versions.bun).toBe('1.4.4');
      return;
    }

    if (expectedRuntime?.startsWith('node-')) {
      expect(process.versions.bun).toBeUndefined();
      expect(process.versions.node.split('.')[0]).toBe(
        expectedRuntime.slice('node-'.length),
      );
    }
  });
});

describe.skipIf(contractMode !== 'available')(
  '@github/keytar available-backend contracts',
  () => {
    it('returns null for a missing entry', async () => {
      const keytar = await loadKeytar();
      const { account, service } = entryIdentity();

      try {
        await keytar.deletePassword(service, account);
        await expect(keytar.getPassword(service, account)).resolves.toBeNull();
      } finally {
        await keytar.deletePassword(service, account);
      }
    });

    it('round-trips and deletes a password with unique coordinates', async () => {
      const keytar = await loadKeytar();
      const { account, service } = entryIdentity();

      try {
        await keytar.setPassword(service, account, 'rrweb-contract-secret');
        await expect(keytar.getPassword(service, account)).resolves.toBe(
          'rrweb-contract-secret',
        );
        await expect(keytar.deletePassword(service, account)).resolves.toBe(
          true,
        );
        await expect(keytar.getPassword(service, account)).resolves.toBeNull();
      } finally {
        await keytar.deletePassword(service, account);
      }
    });

    it.skipIf(process.platform !== 'linux')(
      'rejects instead of switching backends when the live entry loses its bus',
      async () => {
        const keytar = await loadKeytar();
        const { account, service } = entryIdentity();

        try {
          await keytar.setPassword(service, account, 'rrweb-contract-secret');
          await expect(keytar.getPassword(service, account)).resolves.toBe(
            'rrweb-contract-secret',
          );
          unavailableProbe(service, account);
        } finally {
          await keytar.deletePassword(service, account);
        }
      },
    );
  },
);

describe.skipIf(contractMode !== 'unavailable' || process.platform !== 'linux')(
  '@github/keytar unavailable-backend contract',
  () => {
    it('rejects rather than resolving null when Secret Service is unavailable', () => {
      const { account, service } = entryIdentity();
      unavailableProbe(service, account);
    });
  },
);
