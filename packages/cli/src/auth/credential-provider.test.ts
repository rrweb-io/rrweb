import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vite-plus/test';

import type { CredentialLock } from './adapters/file-lock';
import {
  createCredentialProvider,
  credentialLockKey,
  type CreateCredentialProviderInput,
} from './credential-provider';
import { AuthError } from './errors';
import {
  createTrustedInvalidGrantFailure,
  registerTrustedOAuthClient,
} from './internal/refresh-failure';
import type {
  OAuthProtocolClient,
  OAuthUserInfo,
  RefreshResult,
} from './oauth-client';
import type {
  CredentialStore,
  CredentialStoreRead,
  StoredOAuthGrant,
} from './types';

const ISSUER = new URL('https://issuer.example');
const CLIENT_ID = 'rrweb-cli';
const API_ORIGIN = 'https://api.rrweb.com';
const OTHER_ORIGIN = 'https://api.example.com';
const NOW = 1_800_000_000_000;

function grant(overrides: Partial<StoredOAuthGrant> = {}): StoredOAuthGrant {
  return {
    version: 1,
    issuer: ISSUER.origin,
    clientId: CLIENT_ID,
    refreshToken: 'refresh-old-secret',
    tenantId: 'org_123',
    userId: 'user_123',
    grantedScopes: [
      'shareable_links:manage',
      'user:org:read',
      'offline_access',
    ],
    updatedAt: new Date(NOW - 60_000).toISOString(),
    ...overrides,
  };
}

type Harness = {
  readonly calls: {
    fetchUserInfo: number;
    lock: number;
    read: number;
    refresh: number;
    replace: number;
  };
  readonly provider: ReturnType<typeof createCredentialProvider>;
  readonly replaced: StoredOAuthGrant[];
};

function oauthClient(input: {
  refresh?: () => Promise<RefreshResult>;
  userInfo?: () => Promise<OAuthUserInfo>;
  calls: Harness['calls'];
  issuer?: string;
  clientId?: string;
}): OAuthProtocolClient {
  const configuration = Object.freeze({
    issuer: input.issuer ?? ISSUER.origin,
    clientId: input.clientId ?? CLIENT_ID,
  });
  const client: OAuthProtocolClient = {
    configuration,
    async createAuthorizationAttempt() {
      throw new Error('unexpected authorization attempt');
    },
    disposeAuthorizationAttempt() {},
    async exchangeAuthorizationCode() {
      throw new Error('unexpected authorization exchange');
    },
    async refresh() {
      input.calls.refresh += 1;
      return input.refresh === undefined
        ? {
            accessToken: `oat_access_${input.calls.refresh}`,
            tokenType: 'bearer',
            expiresAtMs: NOW + 60_000,
            authorizationScopes: ['shareable_links:manage'],
          }
        : input.refresh();
    },
    async fetchUserInfo() {
      input.calls.fetchUserInfo += 1;
      return input.userInfo === undefined
        ? { userId: 'user_123', tenantId: 'org_123' }
        : input.userInfo();
    },
  };
  return Object.freeze(client);
}

function harness(
  overrides: Partial<CreateCredentialProviderInput> & {
    read?: () => Promise<CredentialStoreRead>;
    replace?: (grant: StoredOAuthGrant) => Promise<void>;
    refresh?: () => Promise<RefreshResult>;
    userInfo?: () => Promise<OAuthUserInfo>;
  } = {},
): Harness {
  const calls = {
    fetchUserInfo: 0,
    lock: 0,
    read: 0,
    refresh: 0,
    replace: 0,
  };
  const replaced: StoredOAuthGrant[] = [];
  const store: CredentialStore = overrides.store ?? {
    async read() {
      calls.read += 1;
      return overrides.read === undefined
        ? { status: 'present', grant: grant() }
        : overrides.read();
    },
    async replace(value) {
      calls.replace += 1;
      replaced.push(value);
      await overrides.replace?.(value);
    },
    async delete() {
      return 'deleted';
    },
  };
  const lock: CredentialLock = overrides.lock ?? {
    async runExclusive(operation) {
      calls.lock += 1;
      return operation();
    },
  };
  const oauth =
    overrides.oauth ??
    oauthClient({
      calls,
      refresh: overrides.refresh,
      userInfo: overrides.userInfo,
    });
  return {
    calls,
    replaced,
    provider: createCredentialProvider({
      issuer: ISSUER,
      clientId: CLIENT_ID,
      store,
      lock,
      oauth,
      allowedApiOrigins: [API_ORIGIN, OTHER_ORIGIN],
      now: () => NOW,
      refreshBeforeExpiryMs: 5_000,
      ...overrides,
    }),
  };
}

function expectAuthCode(promise: Promise<unknown>, code: string) {
  return expect(promise).rejects.toEqual(
    expect.objectContaining({ name: 'AuthError', code }),
  );
}

describe('credential lock key', () => {
  it('is available from the side-effect-free auth entry point', async () => {
    const auth = await import('./index');
    expect(auth.createCredentialProvider).toBe(createCredentialProvider);
    expect(auth.credentialLockKey).toBe(credentialLockKey);
    expect(Object.hasOwn(auth, 'createTrustedInvalidGrantFailure')).toBe(false);
    expect(Object.hasOwn(auth, 'isTrustedInvalidGrantFailure')).toBe(false);
    expect(Object.hasOwn(auth, 'registerTrustedOAuthClient')).toBe(false);
  });

  it('hashes the canonical issuer href and client ID with the plan formula', () => {
    const expected = createHash('sha256')
      .update(`${ISSUER.href}\0${CLIENT_ID}`)
      .digest('base64url');
    expect(credentialLockKey({ issuer: ISSUER, clientId: CLIENT_ID })).toBe(
      `oauth-${expected}`,
    );
  });

  it('rejects non-origin issuers and empty client IDs', () => {
    expect(() =>
      credentialLockKey({
        issuer: new URL('https://issuer.example/path'),
        clientId: CLIENT_ID,
      }),
    ).toThrowError(
      expect.objectContaining({ code: 'AUTH_CONFIGURATION_INVALID' }),
    );
    expect(() =>
      credentialLockKey({ issuer: ISSUER, clientId: ' ' }),
    ).toThrowError(
      expect.objectContaining({ code: 'AUTH_CONFIGURATION_INVALID' }),
    );
  });
});

describe('credential provider configuration', () => {
  it('rejects constructor accessors without invoking them', () => {
    const calls = {
      fetchUserInfo: 0,
      lock: 0,
      read: 0,
      refresh: 0,
      replace: 0,
    };
    let getterCalls = 0;
    const input: CreateCredentialProviderInput = {
      issuer: ISSUER,
      clientId: CLIENT_ID,
      store: {
        async read() {
          return { status: 'absent' };
        },
        async replace() {},
        async delete() {
          return 'absent';
        },
      },
      lock: {
        async runExclusive(operation) {
          return operation();
        },
      },
      oauth: oauthClient({ calls }),
      allowedApiOrigins: [API_ORIGIN],
      now: () => NOW,
      refreshBeforeExpiryMs: 5_000,
    };
    Object.defineProperty(input, 'issuer', {
      enumerable: true,
      get() {
        getterCalls += 1;
        return ISSUER;
      },
    });
    expect(() => createCredentialProvider(input)).toThrowError(
      expect.objectContaining({ code: 'AUTH_CONFIGURATION_INVALID' }),
    );
    expect(getterCalls).toBe(0);
  });

  it('requires immutable OAuth issuer/client attestation to match trusted config', () => {
    const calls = {
      fetchUserInfo: 0,
      lock: 0,
      read: 0,
      refresh: 0,
      replace: 0,
    };
    expect(() =>
      harness({ oauth: oauthClient({ calls, clientId: 'wrong-client' }) }),
    ).toThrowError(
      expect.objectContaining({ code: 'AUTH_CONFIGURATION_INVALID' }),
    );
    const mutable = { ...oauthClient({ calls }) } as OAuthProtocolClient;
    expect(() => harness({ oauth: mutable })).toThrowError(
      expect.objectContaining({ code: 'AUTH_CONFIGURATION_INVALID' }),
    );
  });

  it('requires nonempty unique canonical exact origins and safe timing', () => {
    expect(() => harness({ allowedApiOrigins: [] as never })).toThrowError(
      expect.objectContaining({ code: 'AUTH_CONFIGURATION_INVALID' }),
    );
    expect(() =>
      harness({ allowedApiOrigins: [API_ORIGIN, API_ORIGIN] }),
    ).toThrowError(
      expect.objectContaining({ code: 'AUTH_CONFIGURATION_INVALID' }),
    );
    expect(() =>
      harness({ allowedApiOrigins: ['https://*.rrweb.com'] }),
    ).toThrowError(
      expect.objectContaining({ code: 'AUTH_CONFIGURATION_INVALID' }),
    );
    expect(() => harness({ refreshBeforeExpiryMs: -1 })).toThrowError(
      expect.objectContaining({ code: 'AUTH_CONFIGURATION_INVALID' }),
    );
  });
});

describe('lock-held OAuth transactions', () => {
  function transactionProvider(
    input: {
      lock?: CredentialLock;
      refresh?: () => Promise<RefreshResult>;
      deleteGrant?: () => Promise<'deleted' | 'absent'>;
      read?: () => Promise<CredentialStoreRead>;
    } = {},
  ) {
    let current: StoredOAuthGrant | undefined = grant();
    let reads = 0;
    let deletes = 0;
    const calls = {
      fetchUserInfo: 0,
      lock: 0,
      read: 0,
      refresh: 0,
      replace: 0,
    };
    const store: CredentialStore = {
      async read() {
        reads += 1;
        if (input.read !== undefined) return input.read();
        return current === undefined
          ? { status: 'absent' }
          : { status: 'present', grant: current };
      },
      async replace(value) {
        current = value;
      },
      async delete() {
        deletes += 1;
        if (input.deleteGrant !== undefined) return input.deleteGrant();
        current = undefined;
        return 'deleted';
      },
    };
    const lock: CredentialLock = input.lock ?? {
      async runExclusive(operation) {
        return operation();
      },
    };
    const client = oauthClient({ calls, refresh: input.refresh });
    const provider = createCredentialProvider({
      issuer: ISSUER,
      clientId: CLIENT_ID,
      store,
      lock,
      oauth: client,
      allowedApiOrigins: [API_ORIGIN],
      now: () => NOW,
      refreshBeforeExpiryMs: 5_000,
    });
    return {
      client,
      provider,
      store,
      get current() {
        return current;
      },
      get deletes() {
        return deletes;
      },
      get reads() {
        return reads;
      },
    };
  }

  it('keeps refresh, remote work, deletion, and absence verification in one lock', async () => {
    let lockHeld = false;
    const events: string[] = [];
    const fixture = transactionProvider({
      lock: {
        async runExclusive(operation) {
          lockHeld = true;
          events.push('lock:start');
          try {
            return await operation();
          } finally {
            events.push('lock:end');
            lockHeld = false;
          }
        },
      },
    });
    const result = await fixture.provider.runOAuthTransaction(async (state) => {
      expect(state.kind).toBe('authenticated');
      expect(lockHeld).toBe(true);
      events.push('remote');
      return { result: 'done' as const, deleteLocal: true };
    });
    expect(result).toBe('done');
    expect(fixture.current).toBeUndefined();
    expect(fixture.reads).toBe(3);
    expect(fixture.deletes).toBe(1);
    expect(events).toEqual(['lock:start', 'remote', 'lock:end']);
  });

  it('does not delete a replacement queued behind the same credential lock', async () => {
    let tail = Promise.resolve();
    const lock: CredentialLock = {
      runExclusive<T>(operation: () => Promise<T>): Promise<T> {
        const result = tail.then(operation);
        tail = result.then(
          () => undefined,
          () => undefined,
        );
        return result;
      },
    };
    const fixture = transactionProvider({ lock });
    let releaseRemote!: () => void;
    const remoteGate = new Promise<void>((resolve) => {
      releaseRemote = resolve;
    });
    let remoteStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      remoteStarted = resolve;
    });
    const logout = fixture.provider.runOAuthTransaction(async () => {
      remoteStarted();
      await remoteGate;
      return { result: 'loggedOut' as const, deleteLocal: true };
    });
    await started;
    const replacement = grant({ refreshToken: 'concurrent-new-secret' });
    const replace = lock.runExclusive(() => fixture.store.replace(replacement));
    releaseRemote();
    await expect(logout).resolves.toBe('loggedOut');
    await replace;
    expect(fixture.current?.refreshToken).toBe('concurrent-new-secret');
  });

  it('refuses to delete a grant replaced during the remote operation', async () => {
    const fixture = transactionProvider();
    const replacement = grant({ refreshToken: 'replacement-during-remote' });
    await expect(
      fixture.provider.runOAuthTransaction(async () => {
        await fixture.store.replace(replacement);
        return { result: 'wrong-success', deleteLocal: true };
      }),
    ).rejects.toEqual(
      expect.objectContaining({ code: 'AUTH_CREDENTIAL_STORE_DELETE_FAILED' }),
    );
    expect(fixture.deletes).toBe(0);
    expect(fixture.current?.refreshToken).toBe('replacement-during-remote');
  });

  it('re-reads and fails incomplete when deletion throws or leaves a grant present', async () => {
    const throwing = transactionProvider({
      deleteGrant: async () => {
        throw new Error('delete-secret');
      },
    });
    await expect(
      throwing.provider.runOAuthTransaction(async () => ({
        result: 'wrong-success',
        deleteLocal: true,
      })),
    ).rejects.toEqual(
      expect.objectContaining({ code: 'AUTH_CREDENTIAL_STORE_DELETE_FAILED' }),
    );
    expect(throwing.current).toBeDefined();
    expect(throwing.reads).toBe(3);

    const lying = transactionProvider({ deleteGrant: async () => 'deleted' });
    await expect(
      lying.provider.runOAuthTransaction(async () => ({
        result: 'wrong-success',
        deleteLocal: true,
      })),
    ).rejects.toEqual(
      expect.objectContaining({ code: 'AUTH_CREDENTIAL_STORE_DELETE_FAILED' }),
    );
    expect(lying.current).toBeDefined();
    expect(lying.reads).toBe(3);
  });

  it('allows local deletion only for exact-client proven invalid_grant', async () => {
    let trustedClient!: OAuthProtocolClient;
    const trusted = transactionProvider({
      refresh: async () => {
        throw createTrustedInvalidGrantFailure(trustedClient);
      },
    });
    trustedClient = trusted.client;
    registerTrustedOAuthClient(trustedClient);
    await expect(
      trusted.provider.runOAuthTransaction(async (state) => {
        expect(state).toEqual({ kind: 'invalidGrant' });
        return { result: 'deleted' as const, deleteLocal: true };
      }),
    ).resolves.toBe('deleted');
    expect(trusted.current).toBeUndefined();

    const forged = transactionProvider({
      refresh: async () => {
        throw new AuthError({ code: 'AUTH_REFRESH_INVALID_GRANT' });
      },
    });
    await expect(
      forged.provider.runOAuthTransaction(async () => ({
        result: 'must-not-run',
        deleteLocal: true,
      })),
    ).rejects.toEqual(expect.objectContaining({ code: 'AUTH_REFRESH_FAILED' }));
    expect(forged.deletes).toBe(0);
    expect(forged.current).toBeDefined();
  });

  it('does no store or delete work after a lock returns before its callback', async () => {
    let reads = 0;
    const fixture = transactionProvider({
      lock: {
        async runExclusive(operation) {
          void operation();
          return undefined as never;
        },
      },
      read: async () => {
        reads += 1;
        return { status: 'present', grant: grant() };
      },
    });
    await expect(
      fixture.provider.runOAuthTransaction(async () => ({
        result: 'must-not-return',
        deleteLocal: true,
      })),
    ).rejects.toEqual(
      expect.objectContaining({ code: 'AUTH_CREDENTIAL_STORE_UNAVAILABLE' }),
    );
    await Promise.resolve();
    expect(reads).toBe(0);
    expect(fixture.deletes).toBe(0);
  });
});

describe('source precedence and origin authority', () => {
  it('uses a single direct API key and bypasses lower sources, store, lock, and OAuth', async () => {
    const { provider, calls } = harness();
    const result = await provider.resolve({
      apiOrigin: API_ORIGIN,
      candidates: {
        direct: ['direct-secret'],
        environment: new Proxy([], {
          ownKeys() {
            throw new Error('lower-source-secret');
          },
        }),
      },
    });
    expect(result).toEqual({
      kind: 'apiKey',
      source: 'direct',
      bearerToken: 'direct-secret',
      allowedApiOrigins: [API_ORIGIN, OTHER_ORIGIN],
    });
    expect(calls).toEqual({
      fetchUserInfo: 0,
      lock: 0,
      read: 0,
      refresh: 0,
      replace: 0,
    });
  });

  it('uses environment before OAuth and preserves the API-key source', async () => {
    const { provider, calls } = harness();
    const result = await provider.resolve({
      apiOrigin: API_ORIGIN,
      candidates: { direct: [], environment: ['environment-secret'] },
    });
    expect(result).toEqual(
      expect.objectContaining({
        kind: 'apiKey',
        source: 'environment',
        bearerToken: 'environment-secret',
      }),
    );
    expect(calls.read).toBe(0);
    expect(calls.lock).toBe(0);
    expect(calls.refresh).toBe(0);
  });

  it('uses configured-file only when the locked store read is absent', async () => {
    const { provider, calls } = harness({
      read: async () => ({ status: 'absent' }),
    });
    const result = await provider.resolve({
      apiOrigin: API_ORIGIN,
      candidates: { configuredFile: ['file-secret'] },
    });
    expect(result).toEqual(
      expect.objectContaining({
        kind: 'apiKey',
        source: 'configuredFile',
        bearerToken: 'file-secret',
      }),
    );
    expect(calls).toEqual({
      fetchUserInfo: 0,
      lock: 1,
      read: 1,
      refresh: 0,
      replace: 0,
    });
  });

  it('snapshots configured-file before awaiting the store read', async () => {
    const configuredFile = ['file-before-await'];
    const { provider } = harness({
      read: async () => {
        configuredFile[0] = 'file-after-await';
        return { status: 'absent' };
      },
    });

    await expect(
      provider.resolve({
        apiOrigin: API_ORIGIN,
        candidates: { configuredFile },
      }),
    ).resolves.toEqual(
      expect.objectContaining({
        source: 'configuredFile',
        bearerToken: 'file-before-await',
      }),
    );
  });

  it('defers malformed configured-file failure until stored OAuth is absent', async () => {
    const { provider, calls } = harness();
    await expect(
      provider.resolve({
        apiOrigin: API_ORIGIN,
        candidates: { configuredFile: ['one', 'two'] },
      }),
    ).resolves.toEqual(expect.objectContaining({ kind: 'oauth' }));
    expect(calls.refresh).toBe(1);

    const absent = harness({ read: async () => ({ status: 'absent' }) });
    await expectAuthCode(
      absent.provider.resolve({
        apiOrigin: API_ORIGIN,
        candidates: { configuredFile: ['one', 'two'] },
      }),
      'AUTH_CONFIGURATION_INVALID',
    );
  });

  it('fails closed for unavailable, thrown, and invalid stored OAuth without file fallback', async () => {
    const cases: Array<{
      code: string;
      read: () => Promise<CredentialStoreRead>;
    }> = [
      {
        code: 'AUTH_CREDENTIAL_STORE_UNAVAILABLE',
        read: async () => ({
          status: 'unavailable',
          error: new AuthError({ code: 'AUTH_CREDENTIAL_STORE_UNAVAILABLE' }),
        }),
      },
      {
        code: 'AUTH_CREDENTIAL_STORE_READ_FAILED',
        read: async () => {
          throw new Error('raw-store-secret');
        },
      },
      {
        code: 'AUTH_STORED_GRANT_INVALID',
        read: async () => ({
          status: 'present',
          grant: grant({ issuer: 'https://issuer.example/path' }),
        }),
      },
    ];
    for (const testCase of cases) {
      const { provider, calls } = harness({ read: testCase.read });
      const resolution = provider.resolve({
        apiOrigin: API_ORIGIN,
        candidates: { configuredFile: ['must-not-fallback'] },
      });
      await expectAuthCode(resolution, testCase.code);
      await expect(resolution).rejects.not.toThrow(/raw-store-secret/);
      expect(calls.refresh).toBe(0);
    }
  });

  it('rejects malformed or duplicate candidates in the selected source', async () => {
    const sparse = new Array<string>(1);
    const getter = Object.defineProperty([], '0', {
      enumerable: true,
      get() {
        return 'getter-secret';
      },
    });
    const malformed = [['one', 'two'], [''], sparse, getter];
    for (const direct of malformed) {
      const { provider, calls } = harness();
      await expectAuthCode(
        provider.resolve({
          apiOrigin: API_ORIGIN,
          candidates: { direct: direct as string[] },
        }),
        'AUTH_CONFIGURATION_INVALID',
      );
      expect(calls.read).toBe(0);
    }
  });

  it('rejects oversized candidate collections before enumerating them', async () => {
    let enumerations = 0;
    const oversized = new Proxy(new Array<string>(1_000_000), {
      ownKeys() {
        enumerations += 1;
        throw new Error('oversized-secret');
      },
    });
    const { provider, calls } = harness();
    const resolution = provider.resolve({
      apiOrigin: API_ORIGIN,
      candidates: { direct: oversized },
    });
    await expectAuthCode(resolution, 'AUTH_CONFIGURATION_INVALID');
    await expect(resolution).rejects.not.toThrow(/oversized-secret/);
    expect(enumerations).toBe(0);
    expect(calls.read).toBe(0);
  });

  it('does not inspect malformed lower-priority collections after selecting direct', async () => {
    const { provider } = harness();
    await expect(
      provider.resolve({
        apiOrigin: API_ORIGIN,
        candidates: {
          direct: ['direct-secret'],
          configuredFile: ['one', 'two'],
        },
      }),
    ).resolves.toEqual(expect.objectContaining({ source: 'direct' }));
  });

  it.each([
    'https://user:password@api.rrweb.com',
    'https://api.rrweb.com/path',
    'https://api.rrweb.com?query=1',
    'https://api.rrweb.com#fragment',
    'https://*.rrweb.com',
    'https://api.rrweb.com.evil.example',
    'http://api.rrweb.com',
    'https://api.rrweb.com:444',
  ])(
    'rejects non-exact or untrusted origin %s before candidate/store access',
    async (apiOrigin) => {
      const { provider, calls } = harness();
      let candidateReads = 0;
      const candidates = new Proxy(
        {},
        {
          getOwnPropertyDescriptor() {
            candidateReads += 1;
            throw new Error('candidate-secret');
          },
        },
      );
      const resolution = provider.resolve({
        apiOrigin,
        candidates: candidates as never,
      });
      await expectAuthCode(resolution, 'AUTH_CONFIGURATION_INVALID');
      await expect(resolution).rejects.not.toThrow(/candidate-secret/);
      expect(candidateReads).toBe(0);
      expect(calls.read).toBe(0);
      expect(calls.lock).toBe(0);
    },
  );
});

describe('locked OAuth refresh', () => {
  it('rereads, refreshes, verifies stored identity, and retains an omitted refresh token', async () => {
    let lockHeld = false;
    let expectedIdentity: unknown;
    const base = harness();
    const oauth = Object.freeze({
      ...oauthClient({ calls: base.calls }),
      configuration: Object.freeze({
        issuer: ISSUER.origin,
        clientId: CLIENT_ID,
      }),
      async refresh(input: { refreshToken: string }) {
        base.calls.refresh += 1;
        expect(lockHeld).toBe(true);
        expect(input).toEqual({ refreshToken: 'refresh-old-secret' });
        return {
          accessToken: 'oat_new_access',
          tokenType: 'bearer' as const,
          expiresAtMs: NOW + 60_000,
          authorizationScopes: ['shareable_links:manage'] as const,
        };
      },
      async fetchUserInfo(input: unknown) {
        base.calls.fetchUserInfo += 1;
        expect(lockHeld).toBe(true);
        expectedIdentity = input;
        return { userId: 'user_123', tenantId: 'org_123' };
      },
    });
    const { provider, calls } = harness({
      oauth,
      lock: {
        async runExclusive(operation) {
          calls.lock += 1;
          lockHeld = true;
          try {
            return await operation();
          } finally {
            lockHeld = false;
          }
        },
      },
    });
    const result = await provider.resolve({ apiOrigin: API_ORIGIN });
    expect(expectedIdentity).toEqual({
      accessToken: 'oat_new_access',
      expectedIdentity: { userId: 'user_123', tenantId: 'org_123' },
    });
    expect(result).toEqual({
      kind: 'oauth',
      bearerToken: 'oat_new_access',
      tenantId: 'org_123',
      userId: 'user_123',
      clientId: CLIENT_ID,
      scopes: ['shareable_links:manage', 'user:org:read', 'offline_access'],
      expiresAtMs: NOW + 60_000,
      allowedApiOrigins: [API_ORIGIN, OTHER_ORIGIN],
    });
    expect(calls.replace).toBe(0);
  });

  it('persists a rotated refresh token under the lock before exposing access', async () => {
    let lockHeld = false;
    let replaceFinished = false;
    const { provider, calls, replaced } = harness({
      refresh: async () => ({
        accessToken: 'oat_rotated_access',
        refreshToken: 'refresh-rotated-secret',
        tokenType: 'bearer',
        expiresAtMs: NOW + 60_000,
        authorizationScopes: ['shareable_links:manage'],
      }),
      lock: {
        async runExclusive(operation) {
          calls.lock += 1;
          lockHeld = true;
          try {
            return await operation();
          } finally {
            lockHeld = false;
          }
        },
      },
      replace: async () => {
        expect(lockHeld).toBe(true);
        await Promise.resolve();
        replaceFinished = true;
      },
    });
    const result = await provider.resolve({ apiOrigin: API_ORIGIN });
    expect(replaceFinished).toBe(true);
    expect(result.bearerToken).toBe('oat_rotated_access');
    expect(replaced).toEqual([
      expect.objectContaining({
        refreshToken: 'refresh-rotated-secret',
        updatedAt: new Date(NOW).toISOString(),
      }),
    ]);
  });

  it('persists a rotated refresh token before a later user-info failure', async () => {
    let rotatedTokenPersisted = false;
    const accessToken = 'oat_never_returned_secret';
    const { provider, calls, replaced } = harness({
      refresh: async () => ({
        accessToken,
        refreshToken: 'refresh-rotated-secret',
        tokenType: 'bearer',
        expiresAtMs: NOW + 60_000,
        authorizationScopes: ['shareable_links:manage'],
      }),
      replace: async () => {
        rotatedTokenPersisted = true;
      },
      userInfo: async () => {
        expect(rotatedTokenPersisted).toBe(true);
        throw new Error(`transient user-info failure ${accessToken}`);
      },
    });

    const resolution = provider.resolve({ apiOrigin: API_ORIGIN });
    await expectAuthCode(resolution, 'AUTH_REFRESH_FAILED');
    await expect(resolution).rejects.not.toThrow(accessToken);
    expect(calls.fetchUserInfo).toBe(1);
    expect(replaced).toEqual([
      expect.objectContaining({
        refreshToken: 'refresh-rotated-secret',
        updatedAt: new Date(NOW).toISOString(),
      }),
    ]);
  });

  it('does not expose its closure-owned outcome to the lock implementation', async () => {
    let callbackResultType: string | undefined;
    const { provider } = harness({
      lock: {
        async runExclusive(operation) {
          const callbackResult = await operation();
          callbackResultType = typeof callbackResult;
          return callbackResult;
        },
      },
    });
    const result = await provider.resolve({ apiOrigin: API_ORIGIN });
    expect(callbackResultType).toBe('symbol');
    expect(result).toEqual(
      expect.objectContaining({ kind: 'oauth', bearerToken: 'oat_access_1' }),
    );
    expect(result.allowedApiOrigins).toEqual([API_ORIGIN, OTHER_ORIGIN]);
  });

  it('requires the lock to fulfill with the private callback sentinel', async () => {
    let lockCalls = 0;
    let releaseEarlyLock!: () => void;
    let signalOperationFinished!: () => void;
    const earlyLockDelay = new Promise<void>((resolve) => {
      releaseEarlyLock = resolve;
    });
    const operationFinished = new Promise<void>((resolve) => {
      signalOperationFinished = resolve;
    });
    let refreshAttempt = 0;
    const { provider, calls } = harness({
      lock: {
        async runExclusive(operation) {
          lockCalls += 1;
          if (lockCalls === 1) {
            void operation().then(() => signalOperationFinished());
            await earlyLockDelay;
            return undefined as never;
          }
          return operation();
        },
      },
      refresh: async () => {
        refreshAttempt += 1;
        return {
          accessToken: `oat_attempt_${refreshAttempt}`,
          tokenType: 'bearer',
          expiresAtMs: NOW + 60_000,
          authorizationScopes: ['shareable_links:manage'],
        };
      },
    });

    const first = provider.resolve({ apiOrigin: API_ORIGIN });
    await operationFinished;
    releaseEarlyLock();
    await expectAuthCode(first, 'AUTH_CREDENTIAL_STORE_UNAVAILABLE');

    const second = await provider.resolve({ apiOrigin: API_ORIGIN });
    expect(second.bearerToken).toBe('oat_attempt_2');
    expect(calls.refresh).toBe(2);
    expect(await provider.resolve({ apiOrigin: API_ORIGIN })).toBe(second);
    expect(calls.refresh).toBe(2);
  });

  it('discards a new access token when rotated-grant persistence fails', async () => {
    let refreshAttempt = 0;
    const { provider } = harness({
      refresh: async () => {
        refreshAttempt += 1;
        return {
          accessToken: `oat_discard_${refreshAttempt}`,
          refreshToken: `refresh-rotated-${refreshAttempt}`,
          tokenType: 'bearer',
          expiresAtMs: NOW + 60_000,
          authorizationScopes: ['shareable_links:manage'],
        };
      },
      replace: async () => {
        throw new Error('persistence-secret');
      },
    });
    const first = provider.resolve({ apiOrigin: API_ORIGIN });
    await expectAuthCode(first, 'AUTH_CREDENTIAL_STORE_WRITE_FAILED');
    await expect(first).rejects.not.toThrow(/persistence-secret|oat_discard/);
    await expectAuthCode(
      provider.resolve({ apiOrigin: API_ORIGIN }),
      'AUTH_CREDENTIAL_STORE_WRITE_FAILED',
    );
    expect(refreshAttempt).toBe(2);
  });

  it('preserves only the stable invalid-grant discriminator without fallback or cache', async () => {
    const packageCalls = harness().calls;
    let packageClient!: OAuthProtocolClient;
    packageClient = oauthClient({
      calls: packageCalls,
      refresh: async () => {
        throw createTrustedInvalidGrantFailure(packageClient);
      },
    });
    registerTrustedOAuthClient(packageClient);
    const { provider } = harness({ oauth: packageClient });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const resolution = provider.resolve({
        apiOrigin: API_ORIGIN,
        candidates: { configuredFile: ['must-not-fallback'] },
      });
      await expect(resolution).rejects.toEqual(
        expect.objectContaining({
          code: 'AUTH_REFRESH_INVALID_GRANT',
          message: 'The OAuth grant is no longer valid.',
          context: {},
        }),
      );
      await expect(resolution).rejects.not.toThrow(/refresh-error-secret/);
    }
    expect(packageCalls.refresh).toBe(2);
    expect(packageCalls.fetchUserInfo).toBe(0);
    expect(packageCalls.replace).toBe(0);
  });

  it('does not trust a caller-constructed public invalid-grant AuthError', async () => {
    const { provider, calls } = harness({
      refresh: async () => {
        throw new AuthError({
          code: 'AUTH_REFRESH_INVALID_GRANT',
          context: { secret: 'forged-invalid-grant-secret' },
        });
      },
    });
    const resolution = provider.resolve({
      apiOrigin: API_ORIGIN,
      candidates: { configuredFile: ['must-not-fallback'] },
    });
    await expectAuthCode(resolution, 'AUTH_REFRESH_FAILED');
    await expect(resolution).rejects.not.toThrow(/forged-invalid-grant-secret/);
    expect(calls.refresh).toBe(1);
    expect(calls.fetchUserInfo).toBe(0);
    expect(calls.replace).toBe(0);
  });

  it('does not preserve invalid-grant lookalikes from injected protocol clients', async () => {
    const { provider } = harness({
      refresh: async () => {
        throw {
          name: 'AuthError',
          code: 'AUTH_REFRESH_INVALID_GRANT',
          message: 'lookalike-secret',
        };
      },
    });
    const resolution = provider.resolve({ apiOrigin: API_ORIGIN });
    await expectAuthCode(resolution, 'AUTH_REFRESH_FAILED');
    await expect(resolution).rejects.not.toThrow(/lookalike-secret/);
  });

  it('does not cache access when lock verification fails after refresh', async () => {
    let lockAttempt = 0;
    const { provider, calls } = harness({
      lock: {
        async runExclusive(operation) {
          lockAttempt += 1;
          const result = await operation();
          if (lockAttempt === 1) throw new Error('lost-lock-secret');
          return result;
        },
      },
    });
    const first = provider.resolve({ apiOrigin: API_ORIGIN });
    await expectAuthCode(first, 'AUTH_CREDENTIAL_STORE_UNAVAILABLE');
    await expect(first).rejects.not.toThrow(/lost-lock-secret|oat_access/);
    const second = await provider.resolve({ apiOrigin: API_ORIGIN });
    expect(second.bearerToken).toBe('oat_access_2');
    expect(calls.refresh).toBe(2);
  });

  it.each([
    {
      name: 'wrong stored issuer',
      stored: grant({ issuer: 'https://other-issuer.example' }),
    },
    {
      name: 'wrong stored client',
      stored: grant({ clientId: 'other-client' }),
    },
    {
      name: 'missing stored management authorization',
      stored: grant({ grantedScopes: ['user:org:read', 'offline_access'] }),
    },
    {
      name: 'unknown stored authorization',
      stored: grant({
        grantedScopes: [
          'shareable_links:manage',
          'user:org:read',
          'offline_access',
          'unknown:scope' as never,
        ],
      }),
    },
    {
      name: 'duplicate stored authorization',
      stored: grant({
        grantedScopes: [
          'shareable_links:manage',
          'user:org:read',
          'offline_access',
          'offline_access',
        ],
      }),
    },
  ])('rejects $name before refresh', async ({ stored }) => {
    const { provider, calls } = harness({
      read: async () => ({ status: 'present', grant: stored }),
    });
    await expectAuthCode(
      provider.resolve({ apiOrigin: API_ORIGIN }),
      'AUTH_STORED_GRANT_INVALID',
    );
    expect(calls.refresh).toBe(0);
  });

  it('rejects stateful proxy grants before reading or refreshing them', async () => {
    const descriptorReads = new Map<PropertyKey, number>();
    const stored = new Proxy(grant(), {
      getOwnPropertyDescriptor(target, property) {
        descriptorReads.set(property, (descriptorReads.get(property) ?? 0) + 1);
        return Reflect.getOwnPropertyDescriptor(target, property);
      },
    });
    const { provider, calls } = harness({
      read: async () => ({ status: 'present', grant: stored }),
    });
    await expectAuthCode(
      provider.resolve({ apiOrigin: API_ORIGIN }),
      'AUTH_STORED_GRANT_INVALID',
    );
    expect(calls.refresh).toBe(0);
    expect([...descriptorReads.values()].every((count) => count <= 1)).toBe(
      true,
    );
  });

  it.each([
    {
      name: 'missing access authorization',
      refresh: {
        accessToken: 'oat_access',
        tokenType: 'bearer',
        expiresAtMs: NOW + 60_000,
        authorizationScopes: [],
      },
      userInfo: { userId: 'user_123', tenantId: 'org_123' },
    },
    {
      name: 'expired access token',
      refresh: {
        accessToken: 'oat_access',
        tokenType: 'bearer',
        expiresAtMs: NOW,
        authorizationScopes: ['shareable_links:manage'],
      },
      userInfo: { userId: 'user_123', tenantId: 'org_123' },
    },
    {
      name: 'wrong user',
      refresh: {
        accessToken: 'oat_access',
        tokenType: 'bearer',
        expiresAtMs: NOW + 60_000,
        authorizationScopes: ['shareable_links:manage'],
      },
      userInfo: { userId: 'user_other', tenantId: 'org_123' },
    },
    {
      name: 'wrong organization',
      refresh: {
        accessToken: 'oat_access',
        tokenType: 'bearer',
        expiresAtMs: NOW + 60_000,
        authorizationScopes: ['shareable_links:manage'],
      },
      userInfo: { userId: 'user_123', tenantId: 'org_other' },
    },
  ])(
    'fails refresh for $name without persistence or fallback',
    async (testCase) => {
      const { provider, calls } = harness({
        refresh: async () => testCase.refresh as RefreshResult,
        userInfo: async () => testCase.userInfo,
      });
      await expectAuthCode(
        provider.resolve({
          apiOrigin: API_ORIGIN,
          candidates: { configuredFile: ['must-not-fallback'] },
        }),
        'AUTH_REFRESH_FAILED',
      );
      expect(calls.replace).toBe(0);
    },
  );

  it('reuses only a safely unexpired access token and refreshes at the margin', async () => {
    let now = NOW;
    const base = harness();
    const provider = createCredentialProvider({
      issuer: ISSUER,
      clientId: CLIENT_ID,
      store: {
        async read() {
          base.calls.read += 1;
          return { status: 'present', grant: grant() };
        },
        async replace() {
          base.calls.replace += 1;
        },
        async delete() {
          return 'deleted';
        },
      },
      lock: {
        async runExclusive(operation) {
          base.calls.lock += 1;
          return operation();
        },
      },
      oauth: oauthClient({
        calls: base.calls,
        refresh: async () => ({
          accessToken: `oat_access_${base.calls.refresh}`,
          tokenType: 'bearer',
          expiresAtMs: now + 10_000,
          authorizationScopes: ['shareable_links:manage'],
        }),
      }),
      allowedApiOrigins: [API_ORIGIN],
      now: () => now,
      refreshBeforeExpiryMs: 5_000,
    });
    const first = await provider.resolve({ apiOrigin: API_ORIGIN });
    now = NOW + 4_999;
    const cached = await provider.resolve({ apiOrigin: API_ORIGIN });
    expect(cached.bearerToken).toBe(first.bearerToken);
    expect(base.calls.refresh).toBe(1);
    now = NOW + 5_000;
    await provider.resolve({ apiOrigin: API_ORIGIN });
    expect(base.calls.refresh).toBe(2);
  });

  it('returns a still-valid short-lived token once without caching it', async () => {
    let refreshes = 0;
    const { provider } = harness({
      refresh: async () => {
        refreshes += 1;
        return {
          accessToken: `oat_short_${refreshes}`,
          tokenType: 'bearer',
          expiresAtMs: NOW + 1_000,
          authorizationScopes: ['shareable_links:manage'],
        };
      },
    });
    await expect(provider.resolve({ apiOrigin: API_ORIGIN })).resolves.toEqual(
      expect.objectContaining({ bearerToken: 'oat_short_1' }),
    );
    await expect(provider.resolve({ apiOrigin: API_ORIGIN })).resolves.toEqual(
      expect.objectContaining({ bearerToken: 'oat_short_2' }),
    );
    expect(refreshes).toBe(2);
  });

  it('evicts on an invalid clock and keeps effective time monotonic after rollback', async () => {
    let now = NOW;
    let refreshes = 0;
    const { provider } = harness({
      now: () => now,
      refresh: async () => {
        refreshes += 1;
        return {
          accessToken: `oat_monotonic_${refreshes}`,
          tokenType: 'bearer',
          expiresAtMs: refreshes === 1 ? NOW + 10_000 : NOW + 3_000,
          authorizationScopes: ['shareable_links:manage'],
        };
      },
    });

    const first = await provider.resolve({ apiOrigin: API_ORIGIN });
    now = NOW + 4_000;
    expect(await provider.resolve({ apiOrigin: API_ORIGIN })).toBe(first);

    now = Number.NaN;
    await expectAuthCode(
      provider.resolve({ apiOrigin: API_ORIGIN }),
      'AUTH_REFRESH_FAILED',
    );

    now = NOW - 1_000;
    await expectAuthCode(
      provider.resolve({ apiOrigin: API_ORIGIN }),
      'AUTH_REFRESH_FAILED',
    );
    expect(refreshes).toBe(2);
  });

  it('does not resurrect a margin-evicted token after wall-clock rollback', async () => {
    let now = NOW;
    let refreshes = 0;
    const { provider } = harness({
      now: () => now,
      refresh: async () => {
        refreshes += 1;
        if (refreshes === 2) throw new Error('transient-refresh-secret');
        return {
          accessToken: `oat_rollback_${refreshes}`,
          tokenType: 'bearer',
          expiresAtMs: NOW + 10_000,
          authorizationScopes: ['shareable_links:manage'],
        };
      },
    });

    const first = await provider.resolve({ apiOrigin: API_ORIGIN });
    now = NOW + 5_000;
    await expectAuthCode(
      provider.resolve({ apiOrigin: API_ORIGIN }),
      'AUTH_REFRESH_FAILED',
    );

    now = NOW - 1_000;
    const afterRollback = await provider.resolve({ apiOrigin: API_ORIGIN });
    expect(afterRollback.bearerToken).toBe('oat_rollback_3');
    expect(afterRollback).not.toBe(first);
    expect(refreshes).toBe(3);
  });

  it('serializes concurrent status/publisher callers and checks cache inside lock', async () => {
    let tail = Promise.resolve();
    const base = harness();
    const provider = createCredentialProvider({
      issuer: ISSUER,
      clientId: CLIENT_ID,
      store: {
        async read() {
          base.calls.read += 1;
          return { status: 'present', grant: grant() };
        },
        async replace() {},
        async delete() {
          return 'deleted';
        },
      },
      lock: {
        async runExclusive(operation) {
          base.calls.lock += 1;
          const previous = tail;
          let release!: () => void;
          tail = new Promise<void>((resolve) => {
            release = resolve;
          });
          await previous;
          try {
            return await operation();
          } finally {
            release();
          }
        },
      },
      oauth: oauthClient({
        calls: base.calls,
        refresh: async () => {
          await Promise.resolve();
          return {
            accessToken: 'oat_shared',
            tokenType: 'bearer',
            expiresAtMs: NOW + 60_000,
            authorizationScopes: ['shareable_links:manage'],
          };
        },
      }),
      allowedApiOrigins: [API_ORIGIN],
      now: () => NOW,
      refreshBeforeExpiryMs: 5_000,
    });
    const [status, publisher] = await Promise.all([
      provider.resolve({ apiOrigin: API_ORIGIN }),
      provider.resolve({ apiOrigin: API_ORIGIN }),
    ]);
    expect(status.bearerToken).toBe('oat_shared');
    expect(publisher.bearerToken).toBe('oat_shared');
    expect(base.calls.lock).toBe(2);
    expect(base.calls.read).toBe(1);
    expect(base.calls.refresh).toBe(1);
  });

  it('requires the lock to invoke its callback exactly once and await settlement', async () => {
    const zero = harness({
      lock: { async runExclusive() {} } as CredentialLock,
    });
    await expectAuthCode(
      zero.provider.resolve({ apiOrigin: API_ORIGIN }),
      'AUTH_CREDENTIAL_STORE_UNAVAILABLE',
    );

    const double = harness({
      lock: {
        async runExclusive(operation) {
          await operation();
          return operation();
        },
      },
    });
    await expectAuthCode(
      double.provider.resolve({ apiOrigin: API_ORIGIN }),
      'AUTH_CREDENTIAL_STORE_UNAVAILABLE',
    );

    let release!: () => void;
    let signalReadStarted!: () => void;
    let settleEarlyLock!: () => void;
    let readCalls = 0;
    let lockCalls = 0;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const readStarted = new Promise<void>((resolve) => {
      signalReadStarted = resolve;
    });
    const earlyLock = new Promise<void>((resolve) => {
      settleEarlyLock = resolve;
    });
    const early = harness({
      read: async () => {
        readCalls += 1;
        if (readCalls === 1) {
          signalReadStarted();
          await pending;
        }
        return { status: 'present', grant: grant() };
      },
      lock: {
        async runExclusive(operation) {
          lockCalls += 1;
          if (lockCalls === 1) {
            void operation();
            return earlyLock as never;
          }
          return operation();
        },
      },
    });
    const first = early.provider.resolve({ apiOrigin: API_ORIGIN });
    await readStarted;
    settleEarlyLock();
    await expectAuthCode(first, 'AUTH_CREDENTIAL_STORE_UNAVAILABLE');
    const second = await early.provider.resolve({ apiOrigin: API_ORIGIN });
    expect(second.bearerToken).toBe('oat_access_1');
    release();
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(early.calls.refresh).toBe(1);
    expect(early.calls.fetchUserInfo).toBe(1);
    expect(early.calls.replace).toBe(0);
  });

  it('does not start credential work when a lock returns before its callback', async () => {
    let lockCalls = 0;
    const early = harness({
      lock: {
        async runExclusive(operation) {
          lockCalls += 1;
          if (lockCalls === 1) {
            void operation();
            return undefined as never;
          }
          return operation();
        },
      },
      refresh: async () => ({
        accessToken: 'oat_access_1',
        refreshToken: 'refresh-rotated-secret',
        tokenType: 'bearer',
        expiresAtMs: NOW + 60_000,
        authorizationScopes: ['shareable_links:manage'],
      }),
    });

    const first = early.provider.resolve({ apiOrigin: API_ORIGIN });
    const second = early.provider.resolve({ apiOrigin: API_ORIGIN });
    await expectAuthCode(first, 'AUTH_CREDENTIAL_STORE_UNAVAILABLE');
    const resolved = await second;

    expect(resolved.bearerToken).toBe('oat_access_1');
    expect(early.calls).toEqual({
      fetchUserInfo: 1,
      lock: 0,
      read: 1,
      refresh: 1,
      replace: 1,
    });
    expect(lockCalls).toBe(2);

    const cached = await early.provider.resolve({ apiOrigin: API_ORIGIN });
    expect(cached).toBe(resolved);
    expect(lockCalls).toBe(2);
    expect(early.calls.refresh).toBe(1);
  });

  it('rejects a synchronously settling lock thenable before credential work', async () => {
    const hostile = harness({
      lock: {
        runExclusive(operation) {
          void operation();
          return {
            then(onFulfilled: (value: unknown) => void) {
              onFulfilled(undefined);
            },
          } as never;
        },
      },
    });

    await expectAuthCode(
      hostile.provider.resolve({ apiOrigin: API_ORIGIN }),
      'AUTH_CREDENTIAL_STORE_UNAVAILABLE',
    );
    expect(hostile.calls.read).toBe(0);
    expect(hostile.calls.refresh).toBe(0);
    expect(hostile.calls.fetchUserInfo).toBe(0);
    expect(hostile.calls.replace).toBe(0);
  });

  it('closes the callback gate when the lock throws synchronously', async () => {
    const secret = 'synchronous-lock-secret';
    const throwing = harness({
      lock: {
        runExclusive(operation) {
          void operation();
          throw new Error(secret);
        },
      },
    });

    const resolution = throwing.provider.resolve({ apiOrigin: API_ORIGIN });
    await expectAuthCode(resolution, 'AUTH_CREDENTIAL_STORE_UNAVAILABLE');
    await expect(resolution).rejects.not.toThrow(secret);
    expect(throwing.calls.read).toBe(0);
    expect(throwing.calls.refresh).toBe(0);
    expect(throwing.calls.fetchUserInfo).toBe(0);
    expect(throwing.calls.replace).toBe(0);
  });

  it('turns hostile adapter reflection failures into fresh stable errors', async () => {
    const secret = 'caller-thrown-super-secret';
    const thrownProxy = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error(secret);
        },
      },
    );
    const { provider } = harness({
      read: async () =>
        new Proxy(
          {},
          {
            ownKeys() {
              throw thrownProxy;
            },
          },
        ) as CredentialStoreRead,
    });
    const resolution = provider.resolve({ apiOrigin: API_ORIGIN });
    await expectAuthCode(resolution, 'AUTH_CREDENTIAL_STORE_READ_FAILED');
    await expect(resolution).rejects.not.toThrow(secret);
  });
});
