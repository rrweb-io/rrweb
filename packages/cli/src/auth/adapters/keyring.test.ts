import { createHash } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

import { createKeyringCredentialStore, keyringAccountKey } from './keyring';
import type { CredentialStore } from '../types';

const keyringMock = vi.hoisted(() => ({
  deletePassword: vi.fn(),
  getPassword: vi.fn(),
  importCount: 0,
  open: vi.fn(),
  setPassword: vi.fn(),
}));

vi.mock('@napi-rs/keyring', () => {
  keyringMock.importCount += 1;
  return {
    AsyncEntry: class {
      constructor(service: string, account: string, options: unknown) {
        keyringMock.open(service, account, options);
        return keyringMock;
      }
      static withTarget(target: string, service: string, account: string) {
        keyringMock.open(service, account, target);
        return {
          async getSecret() {
            const value = await keyringMock.getPassword();
            return typeof value === 'string' ? [...Buffer.from(value)] : value;
          },
          setSecret: (value: Buffer) =>
            keyringMock.setPassword(value.toString()),
          deleteCredential: keyringMock.deletePassword,
        };
      }
    },
  };
});

const input = {
  issuer: new URL('https://clerk.example.test/'),
  clientId: 'client_123',
  operationTimeoutMs: 50,
} as const;

const storedGrant = {
  version: 1,
  issuer: 'https://clerk.example.test',
  clientId: 'client_123',
  refreshToken: 'refresh-token-123',
  tenantId: 'org_123',
  userId: 'user_123',
  grantedScopes: ['shareable_links:manage', 'user:org:read', 'offline_access'],
  updatedAt: '2026-09-04T12:00:00.000Z',
} as const;

const TRAP_SECRET = 'proxy-trap-secret-that-must-not-leak';

const expectedAccount = (issuer: URL, clientId: string): string =>
  `oauth:${createHash('sha256')
    .update(`${issuer.href}\0${clientId}`)
    .digest('base64url')}`;

afterEach(() => {
  vi.useRealTimers();
  keyringMock.open.mockReset();
  keyringMock.deletePassword.mockReset();
  keyringMock.getPassword.mockReset();
  keyringMock.setPassword.mockReset();
});

describe('keyring credential store', () => {
  it('derives the exact deterministic issuer-client account key', () => {
    expect(keyringAccountKey(input)).toBe(
      'oauth:aBORqdhSLfziLRhXO-ZArCflUur9JOsEBsFf3iwCfmY',
    );
  });

  it('defers loading the native module until an operation is selected', async () => {
    const importsBeforeConstruction = keyringMock.importCount;
    const store = createKeyringCredentialStore(input);

    expect(keyringMock.importCount).toBe(importsBeforeConstruction);
    expect(keyringMock.getPassword).not.toHaveBeenCalled();

    keyringMock.getPassword.mockResolvedValue(null);
    await store.read();

    expect(keyringMock.importCount).toBe(importsBeforeConstruction + 1);
  });

  it('uses the exact default service and stable issuer-client account key', async () => {
    keyringMock.getPassword.mockResolvedValue(null);
    const store = createKeyringCredentialStore(input);

    await store.read();

    expect(keyringMock.open).toHaveBeenCalledWith(
      'rrweb-cloud-cli',
      expectedAccount(input.issuer, input.clientId),
      process.platform === 'win32'
        ? `rrweb-cloud-cli/${expectedAccount(input.issuer, input.clientId)}`
        : { linux: { store: 'secret-service' } },
    );
  });

  it('reads and writes Windows credentials with the original target and UTF-8 encoding', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    try {
      const store = createKeyringCredentialStore(input);
      const grant = { ...storedGrant, refreshToken: 'synthetic-ä' };
      keyringMock.getPassword.mockResolvedValue(JSON.stringify(grant));
      await expect(store.read()).resolves.toMatchObject({
        status: 'present',
        grant,
      });
      await store.replace(grant);
      expect(keyringMock.open).toHaveBeenCalledWith(
        'rrweb-cloud-cli',
        keyringAccountKey(input),
        `rrweb-cloud-cli/${keyringAccountKey(input)}`,
      );
      expect(keyringMock.setPassword).toHaveBeenCalledWith(
        JSON.stringify(grant),
      );
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('separates accounts by issuer and client id', async () => {
    keyringMock.getPassword.mockResolvedValue(null);
    const coordinates = [
      input,
      { ...input, issuer: new URL('https://other.example.test/') },
      { ...input, clientId: 'client_456' },
    ];

    for (const coordinate of coordinates) {
      await createKeyringCredentialStore(coordinate).read();
    }

    const accounts = keyringMock.open.mock.calls.map(([, account]) => account);
    expect(new Set(accounts)).toHaveLength(3);
    expect(accounts).toEqual(
      coordinates.map(({ issuer, clientId }) =>
        expectedAccount(issuer, clientId),
      ),
    );
  });

  it('distinguishes a documented missing entry from an unavailable backend', async () => {
    const store = createKeyringCredentialStore(input);
    keyringMock.getPassword.mockResolvedValueOnce(null);
    await expect(store.read()).resolves.toEqual({ status: 'absent' });

    keyringMock.getPassword.mockRejectedValueOnce(
      new Error('native backend leaked detail'),
    );
    await expect(store.read()).resolves.toMatchObject({
      status: 'unavailable',
      error: {
        code: 'AUTH_CREDENTIAL_STORE_UNAVAILABLE',
        context: {},
        message: 'The credential store is unavailable.',
      },
    });
  });

  it('does not treat undocumented native values as an absent entry', async () => {
    keyringMock.getPassword.mockResolvedValue(undefined);

    await expect(
      createKeyringCredentialStore(input).read(),
    ).resolves.toMatchObject({
      status: 'unavailable',
      error: { code: 'AUTH_STORED_GRANT_INVALID' },
    });
  });

  it('strictly parses stored JSON into a fresh grant', async () => {
    keyringMock.getPassword.mockResolvedValue(JSON.stringify(storedGrant));
    const result = await createKeyringCredentialStore(input).read();

    expect(result).toEqual({ status: 'present', grant: storedGrant });
    if (result.status !== 'present') {
      throw new Error('Expected a present credential');
    }
    expect(result.grant).not.toBe(storedGrant);
    expect(result.grant.grantedScopes).not.toBe(storedGrant.grantedScopes);
  });

  it.each([
    ['malformed JSON', '{'],
    [
      'a hostile field',
      JSON.stringify({ ...storedGrant, accessToken: 'must-not-persist' }),
    ],
  ])('rejects stored JSON containing %s', async (_description, password) => {
    keyringMock.getPassword.mockResolvedValue(password);

    await expect(
      createKeyringCredentialStore(input).read(),
    ).resolves.toMatchObject({
      status: 'unavailable',
      error: {
        code: 'AUTH_STORED_GRANT_INVALID',
        message: 'The stored OAuth grant is invalid.',
      },
    });
  });

  it('serializes a strict fresh record when replacing', async () => {
    keyringMock.setPassword.mockResolvedValue(undefined);
    const store = createKeyringCredentialStore(input);

    await store.replace(storedGrant);

    expect(keyringMock.setPassword).toHaveBeenCalledWith(
      JSON.stringify(storedGrant),
    );
    await expect(
      replaceUnknown(store, {
        ...storedGrant,
        authorizationCode: 'must-not-persist',
      }),
    ).rejects.toMatchObject({ code: 'AUTH_STORED_GRANT_INVALID' });
    expect(keyringMock.setPassword).toHaveBeenCalledTimes(1);
  });

  it('normalizes a trapped replacement without leaking trap text', async () => {
    const store = createKeyringCredentialStore(input);
    const trappedGrant = new Proxy(
      { ...storedGrant },
      {
        ownKeys() {
          throw new Error(TRAP_SECRET);
        },
      },
    );

    await expect(replaceUnknown(store, trappedGrant)).rejects.toMatchObject({
      code: 'AUTH_STORED_GRANT_INVALID',
      message: 'The stored OAuth grant is invalid.',
    });
    await expect(replaceUnknown(store, trappedGrant)).rejects.not.toThrow(
      TRAP_SECRET,
    );
    expect(keyringMock.setPassword).not.toHaveBeenCalled();
  });

  it('normalizes a nested thrown proxy without inspecting it', async () => {
    const secret = 'keyring-nested-getPrototypeOf-secret-that-must-not-leak';
    const store = createKeyringCredentialStore(input);
    const trappedGrant = nestedThrownProxyGrant(secret);

    await expect(replaceUnknown(store, trappedGrant)).rejects.toMatchObject({
      code: 'AUTH_STORED_GRANT_INVALID',
      message: 'The stored OAuth grant is invalid.',
    });
    await expect(replaceUnknown(store, trappedGrant)).rejects.not.toThrow(
      secret,
    );
    expect(keyringMock.setPassword).not.toHaveBeenCalled();
  });

  it('reports whether the native entry was deleted', async () => {
    const store = createKeyringCredentialStore(input);
    keyringMock.deletePassword.mockResolvedValueOnce(false);
    await expect(store.delete()).resolves.toBe('absent');

    keyringMock.deletePassword.mockResolvedValueOnce(true);
    await expect(store.delete()).resolves.toBe('deleted');
  });

  it('bounds a pending read operation and hides backend details', async () => {
    vi.useFakeTimers();
    keyringMock.getPassword.mockReturnValue(new Promise<never>(() => {}));
    const store = createKeyringCredentialStore({
      ...input,
      operationTimeoutMs: 10,
    });

    const assertion = expect(store.read()).resolves.toMatchObject({
      status: 'unavailable',
      error: {
        code: 'AUTH_CREDENTIAL_STORE_UNAVAILABLE',
        message: 'The credential store is unavailable.',
      },
    });

    await vi.advanceTimersByTimeAsync(10);
    await assertion;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('awaits a pending native replacement past the read timeout', async () => {
    vi.useFakeTimers();
    const nativeWrite = deferred<void>();
    keyringMock.setPassword.mockReturnValue(nativeWrite.promise);
    const store = createKeyringCredentialStore({
      ...input,
      operationTimeoutMs: 10,
    });
    const replacement = store.replace(storedGrant);
    let outcome = 'pending';
    void replacement.then(
      () => {
        outcome = 'resolved';
      },
      () => {
        outcome = 'rejected';
      },
    );

    await vi.advanceTimersByTimeAsync(100);
    expect(outcome).toBe('pending');
    expect(vi.getTimerCount()).toBe(0);

    nativeWrite.resolve();
    await expect(replacement).resolves.toBeUndefined();
    expect(outcome).toBe('resolved');
  });

  it('awaits a pending native deletion past the read timeout', async () => {
    vi.useFakeTimers();
    const nativeDelete = deferred<boolean>();
    keyringMock.deletePassword.mockReturnValue(nativeDelete.promise);
    const store = createKeyringCredentialStore({
      ...input,
      operationTimeoutMs: 10,
    });
    const deletion = store.delete();
    let outcome = 'pending';
    void deletion.then(
      () => {
        outcome = 'resolved';
      },
      () => {
        outcome = 'rejected';
      },
    );

    await vi.advanceTimersByTimeAsync(100);
    expect(outcome).toBe('pending');
    expect(vi.getTimerCount()).toBe(0);

    nativeDelete.resolve(true);
    await expect(deletion).resolves.toBe('deleted');
    expect(outcome).toBe('resolved');
  });

  it('rejects an invalid operation bound before touching the native module', () => {
    expect(() =>
      createKeyringCredentialStore({ ...input, operationTimeoutMs: 0 }),
    ).toThrow(expect.objectContaining({ code: 'AUTH_CONFIGURATION_INVALID' }));
    expect(keyringMock.getPassword).not.toHaveBeenCalled();
  });
});

function replaceUnknown(store: CredentialStore, value: unknown): Promise<void> {
  return Reflect.apply(store.replace, store, [value]) as Promise<void>;
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function nestedThrownProxyGrant(secret: string): object {
  const thrown = new Proxy(
    {},
    {
      getPrototypeOf() {
        throw new Error(secret);
      },
    },
  );
  return new Proxy(
    { ...storedGrant },
    {
      ownKeys() {
        throw thrown;
      },
    },
  );
}
