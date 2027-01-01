import { describe, expect, it, vi } from 'vite-plus/test';

import type {
  CredentialProvider,
  LockedOAuthTransactionDecision,
  LockedOAuthTransactionState,
} from './credential-provider';
import { createCredentialProvider } from './credential-provider';
import type { CredentialLock } from './adapters/file-lock';
import { AuthError } from './errors';
import { createGrantApi, type GrantApi } from './grant-api';
import {
  createTrustedInvalidGrantFailure,
  registerTrustedOAuthClient,
} from './internal/refresh-failure';
import { createLogoutService } from './logout';
import type { OAuthProtocolClient, RefreshResult } from './oauth-client';
import { createMemoryCredentialStore } from './testing';
import type { CredentialStore, StoredOAuthGrant } from './types';

const ISSUER = new URL('https://issuer.example');
const CLIENT_ID = 'rrweb-cli';
const API_ORIGIN = 'https://api.rrweb.com';
const NOW = 1_800_000_000_000;

function storedGrant(): StoredOAuthGrant {
  return {
    version: 1,
    issuer: ISSUER.origin,
    clientId: CLIENT_ID,
    refreshToken: 'refresh-secret',
    tenantId: 'org_123',
    userId: 'user_123',
    grantedScopes: [
      'shareable_links:manage',
      'user:org:read',
      'offline_access',
    ],
    updatedAt: new Date(NOW - 60_000).toISOString(),
  };
}

function coupledHarness(input: {
  readonly fetch: typeof globalThis.fetch;
  readonly refresh?: (client: OAuthProtocolClient) => Promise<RefreshResult>;
  readonly deleteFails?: boolean;
}) {
  const memory = createMemoryCredentialStore(storedGrant());
  const replacements: StoredOAuthGrant[] = [];
  let reads = 0;
  let deletes = 0;
  const store: CredentialStore = {
    async read() {
      reads += 1;
      return memory.read();
    },
    async replace(grant) {
      replacements.push(grant);
      return memory.replace(grant);
    },
    async delete() {
      deletes += 1;
      if (input.deleteFails) throw new Error('delete-secret');
      return memory.delete();
    },
  };
  const lock: CredentialLock = {
    async runExclusive(operation) {
      return operation();
    },
  };
  let client!: OAuthProtocolClient;
  const implementation: OAuthProtocolClient = {
    configuration: Object.freeze({
      issuer: ISSUER.origin,
      clientId: CLIENT_ID,
    }),
    async createAuthorizationAttempt() {
      throw new Error('not used');
    },
    disposeAuthorizationAttempt() {},
    async exchangeAuthorizationCode() {
      throw new Error('not used');
    },
    async refresh() {
      return input.refresh === undefined
        ? {
            accessToken: 'access-secret',
            tokenType: 'bearer',
            expiresAtMs: NOW + 60_000,
            authorizationScopes: ['shareable_links:manage'],
          }
        : input.refresh(client);
    },
    async fetchUserInfo() {
      return { userId: 'user_123', tenantId: 'org_123' };
    },
  };
  client = Object.freeze(implementation);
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
  const grantApi = createGrantApi({
    fetch: input.fetch,
    operationTimeoutMs: 5,
  });
  return {
    client,
    get deletes() {
      return deletes;
    },
    get reads() {
      return reads;
    },
    memory,
    replacements,
    service: createLogoutService({ provider, grantApi, apiOrigin: API_ORIGIN }),
  };
}

function harness(input: {
  state: LockedOAuthTransactionState;
  remote?: 'revoked' | 'indeterminate';
  transactionError?: AuthError;
}) {
  const calls: string[] = [];
  const provider: CredentialProvider = Object.freeze({
    async resolve() {
      throw new Error('logout must not use unlocked resolve');
    },
    async runOAuthTransaction<T>(
      operation: (
        state: LockedOAuthTransactionState,
      ) => Promise<LockedOAuthTransactionDecision<T>>,
    ): Promise<T> {
      calls.push('lock:start');
      if (input.transactionError !== undefined) throw input.transactionError;
      const decision = await operation(input.state);
      calls.push(decision.deleteLocal ? 'delete' : 'retain');
      calls.push('lock:end');
      return decision.result;
    },
  });
  const grantApi: GrantApi = Object.freeze({
    async revokeCurrent() {
      calls.push('remote');
      return input.remote ?? 'revoked';
    },
  });
  return {
    calls,
    provider,
    service: createLogoutService({
      provider,
      grantApi,
      apiOrigin: 'https://api.rrweb.com',
    }),
  };
}

const AUTHORIZATION = Object.freeze({
  kind: 'oauth' as const,
  bearerToken: 'access-secret',
  tenantId: 'org_123',
  userId: 'user_123',
  clientId: 'client_123',
  scopes: Object.freeze([
    'shareable_links:manage' as const,
    'user:org:read' as const,
    'offline_access' as const,
  ]),
  allowedApiOrigins: Object.freeze(['https://api.rrweb.com'] as const),
});

describe('remote-first logout', () => {
  it('rejects constructor accessors without invoking them', () => {
    let calls = 0;
    const input = {
      provider: harness({ state: { kind: 'absent' } }).provider,
      grantApi: { revokeCurrent: async () => 'revoked' as const },
    } as unknown as {
      provider: CredentialProvider;
      grantApi: GrantApi;
      apiOrigin: string;
    };
    Object.defineProperty(input, 'apiOrigin', {
      enumerable: true,
      get() {
        calls += 1;
        return 'https://api.rrweb.com';
      },
    });
    expect(() => createLogoutService(input)).toThrow(TypeError);
    expect(calls).toBe(0);
  });

  it('returns alreadyLoggedOut without a remote call for an absent local grant', async () => {
    const { service, calls } = harness({ state: { kind: 'absent' } });
    await expect(service.logout()).resolves.toEqual({
      kind: 'alreadyLoggedOut',
    });
    expect(calls).toEqual(['lock:start', 'retain', 'lock:end']);
  });

  it('revokes remotely then requests local deletion while the transaction remains locked', async () => {
    const { service, calls } = harness({
      state: { kind: 'authenticated', authorization: AUTHORIZATION },
    });
    await expect(service.logout()).resolves.toEqual({ kind: 'loggedOut' });
    expect(calls).toEqual(['lock:start', 'remote', 'delete', 'lock:end']);
  });

  it('deletes locally after exact provider-proven invalid_grant without calling remote', async () => {
    const { service, calls } = harness({ state: { kind: 'invalidGrant' } });
    await expect(service.logout()).resolves.toEqual({ kind: 'loggedOut' });
    expect(calls).toEqual(['lock:start', 'delete', 'lock:end']);
  });

  it.each(['indeterminate' as const])(
    'retains the local grant after an indeterminate remote result',
    async (remote) => {
      const { service, calls } = harness({
        state: { kind: 'authenticated', authorization: AUTHORIZATION },
        remote,
      });
      await expect(service.logout()).resolves.toEqual({
        kind: 'indeterminate',
        message: 'OAuth logout could not be completed remotely.',
      });
      expect(calls).toEqual(['lock:start', 'remote', 'retain', 'lock:end']);
    },
  );

  it('does not call the remote API or delete when lock/refresh/store fails', async () => {
    const { service, calls } = harness({
      state: { kind: 'authenticated', authorization: AUTHORIZATION },
      transactionError: new AuthError({
        code: 'AUTH_CREDENTIAL_STORE_UNAVAILABLE',
      }),
    });
    await expect(service.logout()).resolves.toEqual({
      kind: 'indeterminate',
      message: 'OAuth logout could not be completed.',
    });
    expect(calls).toEqual(['lock:start']);
  });

  it('reports a verified local deletion failure as incomplete', async () => {
    const { service } = harness({
      state: { kind: 'authenticated', authorization: AUTHORIZATION },
      transactionError: new AuthError({
        code: 'AUTH_CREDENTIAL_STORE_DELETE_FAILED',
      }),
    });
    await expect(service.logout()).resolves.toEqual({
      kind: 'incomplete',
      message:
        'The remote OAuth grant was revoked, but the local credential could not be removed.',
    });
  });

  it('never sends OAuth metadata or secrets anywhere except the bearer field', async () => {
    const revokeCurrent = vi.fn(async () => 'revoked' as const);
    const fixture = harness({
      state: { kind: 'authenticated', authorization: AUTHORIZATION },
    });
    const service = createLogoutService({
      provider: fixture.provider,
      grantApi: { revokeCurrent },
      apiOrigin: 'https://api.rrweb.com',
    });
    await service.logout();
    expect(revokeCurrent).toHaveBeenCalledWith({
      apiOrigin: 'https://api.rrweb.com',
      accessToken: 'access-secret',
    });
  });

  it('does not send the bearer to an origin outside provider authority', async () => {
    const revokeCurrent = vi.fn(async () => 'revoked' as const);
    const fixture = harness({
      state: { kind: 'authenticated', authorization: AUTHORIZATION },
    });
    const service = createLogoutService({
      provider: fixture.provider,
      grantApi: { revokeCurrent },
      apiOrigin: 'https://attacker.example',
    });
    await expect(service.logout()).resolves.toEqual({
      kind: 'indeterminate',
      message: 'OAuth logout could not be completed.',
    });
    expect(revokeCurrent).not.toHaveBeenCalled();
  });

  it('does not invoke accessors on a hostile transaction state', async () => {
    let calls = 0;
    const state = {};
    Object.defineProperty(state, 'kind', {
      enumerable: true,
      get() {
        calls += 1;
        throw new Error('state-secret');
      },
    });
    const revokeCurrent = vi.fn(async () => 'revoked' as const);
    const provider: CredentialProvider = Object.freeze({
      async resolve() {
        throw new Error('not used');
      },
      async runOAuthTransaction<T>(
        operation: (
          state: LockedOAuthTransactionState,
        ) => Promise<LockedOAuthTransactionDecision<T>>,
      ) {
        return (await operation(state as LockedOAuthTransactionState)).result;
      },
    });
    await expect(
      createLogoutService({
        provider,
        grantApi: { revokeCurrent },
        apiOrigin: 'https://api.rrweb.com',
      }).logout(),
    ).resolves.toEqual({
      kind: 'indeterminate',
      message: 'OAuth logout could not be completed.',
    });
    expect(calls).toBe(0);
    expect(revokeCurrent).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: '401',
      fetch: async () => new Response('{}', { status: 401 }),
    },
    {
      name: 'redirect',
      fetch: async () => new Response(null, { status: 302 }),
    },
    {
      name: 'network failure',
      fetch: async () => {
        throw new Error('network-secret');
      },
    },
    {
      name: 'timeout',
      fetch: () => new Promise<Response>(() => undefined),
    },
    {
      name: '5xx',
      fetch: async () => new Response('{}', { status: 503 }),
    },
  ] as const)(
    'retains the real stored grant when real revocation ends in $name',
    async ({ fetch }) => {
      const fixture = coupledHarness({
        fetch: fetch as typeof globalThis.fetch,
      });
      await expect(fixture.service.logout()).resolves.toEqual({
        kind: 'indeterminate',
        message: 'OAuth logout could not be completed remotely.',
      });
      expect(fixture.deletes).toBe(0);
      const retained = await fixture.memory.read();
      expect(retained.status).toBe('present');
    },
  );

  it('reports incomplete and re-reads a retained grant after 204 then local delete failure', async () => {
    const fixture = coupledHarness({
      fetch: async () => new Response(null, { status: 204 }),
      deleteFails: true,
    });
    await expect(fixture.service.logout()).resolves.toEqual({
      kind: 'incomplete',
      message:
        'The remote OAuth grant was revoked, but the local credential could not be removed.',
    });
    expect(fixture.deletes).toBe(1);
    expect(fixture.reads).toBe(3);
    expect((await fixture.memory.read()).status).toBe('present');
  });

  it('reports incomplete and re-reads a retained grant after genuine invalid_grant then local delete failure', async () => {
    let owner!: OAuthProtocolClient;
    const fixture = coupledHarness({
      fetch: vi.fn(async () => new Response(null, { status: 204 })),
      deleteFails: true,
      refresh: async () => {
        throw createTrustedInvalidGrantFailure(owner);
      },
    });
    owner = fixture.client;
    registerTrustedOAuthClient(owner);
    await expect(fixture.service.logout()).resolves.toEqual({
      kind: 'incomplete',
      message:
        'The remote OAuth grant was revoked, but the local credential could not be removed.',
    });
    expect(fixture.deletes).toBe(1);
    expect(fixture.reads).toBe(3);
    expect((await fixture.memory.read()).status).toBe('present');
  });

  it('persists refresh rotation and revokes the current grant after publication scope removal', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    const fixture = coupledHarness({
      fetch,
      refresh: async () => ({
        accessToken: 'access-without-publication-scope',
        refreshToken: 'rotated-refresh-secret',
        tokenType: 'bearer',
        expiresAtMs: NOW + 60_000,
        authorizationScopes: [],
      }),
    });

    await expect(fixture.service.logout()).resolves.toEqual({
      kind: 'loggedOut',
    });
    expect(fixture.replacements).toEqual([
      expect.objectContaining({ refreshToken: 'rotated-refresh-secret' }),
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fixture.deletes).toBe(1);
    expect((await fixture.memory.read()).status).toBe('absent');
  });
});
