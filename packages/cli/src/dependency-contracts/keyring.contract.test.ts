import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vite-plus/test';

const entryIdentity = (): { account: string; service: string } => ({
  account: `contract-account-${randomUUID()}`,
  service: `dev.rrweb.cli.contract.${randomUUID()}`,
});

const contractMode = process.env.RRWEB_CLI_KEYRING_CONTRACT_MODE;
const expectedRuntime = process.env.RRWEB_CLI_KEYRING_EXPECTED_RUNTIME;

const openEntry = async (service: string, account: string) => {
  const { AsyncEntry } = await import('@napi-rs/keyring');
  return new AsyncEntry(service, account, {
    linux: { store: 'secret-service' },
  });
};

const unavailableProbe = (service: string, account: string): void => {
  const script = [
    "const { AsyncEntry } = await import('@napi-rs/keyring');",
    'try {',
    `  await new AsyncEntry(${JSON.stringify(service)}, ${JSON.stringify(
      account,
    )}, { linux: { store: 'secret-service' } }).getPassword();`,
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
          'unix:path=/tmp/rrweb-keyring-contract-no-such-bus',
      },
      timeout: 10_000,
    },
  );

  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('BACKEND_UNAVAILABLE\n');
  expect(result.stderr).toBe('');
};

describe('keyring contract mode', () => {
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
  '@napi-rs/keyring available-backend contracts',
  () => {
    it('returns null for a missing entry', async () => {
      const { account, service } = entryIdentity();
      const entry = await openEntry(service, account);

      try {
        await entry.deletePassword();
        await expect(entry.getPassword()).resolves.toBeNull();
      } finally {
        await entry.deletePassword();
      }
    });

    it('round-trips and deletes a password with unique coordinates', async () => {
      const { account, service } = entryIdentity();
      const entry = await openEntry(service, account);

      try {
        await entry.setPassword('rrweb-contract-secret');
        await expect(entry.getPassword()).resolves.toBe(
          'rrweb-contract-secret',
        );
        await expect(entry.deletePassword()).resolves.toBe(true);
        await expect(entry.getPassword()).resolves.toBeNull();
      } finally {
        await entry.deletePassword();
      }
    });

    it.skipIf(process.platform !== 'linux')(
      'rejects instead of switching backends when the live entry loses its bus',
      async () => {
        const { account, service } = entryIdentity();
        const entry = await openEntry(service, account);

        try {
          await entry.setPassword('rrweb-contract-secret');
          await expect(entry.getPassword()).resolves.toBe(
            'rrweb-contract-secret',
          );
          unavailableProbe(service, account);
        } finally {
          await entry.deletePassword();
        }
      },
    );
  },
);

describe.skipIf(contractMode !== 'unavailable' || process.platform !== 'linux')(
  '@napi-rs/keyring unavailable-backend contract',
  () => {
    it('rejects rather than resolving null when Secret Service is unavailable', () => {
      const { account, service } = entryIdentity();
      unavailableProbe(service, account);
    });
  },
);
