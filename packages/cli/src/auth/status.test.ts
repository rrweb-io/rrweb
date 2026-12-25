import { describe, expect, it } from 'vite-plus/test';

import type {
  CredentialProvider,
  LockedOAuthTransactionDecision,
  LockedOAuthTransactionState,
} from './credential-provider';
import { AuthError } from './errors';
import { createStatusService } from './status';
import type { ResolvedAuthorization } from './types';

function providerWith(state: LockedOAuthTransactionState): CredentialProvider {
  return Object.freeze({
    async resolve() {
      throw new Error('status must not use unlocked resolve');
    },
    async runOAuthTransaction<T>(
      operation: (
        state: LockedOAuthTransactionState,
      ) => Promise<LockedOAuthTransactionDecision<T>>,
    ): Promise<T> {
      const decision = await operation(state);
      return decision.result;
    },
  });
}

describe('auth status', () => {
  it('rejects a provider accessor without invoking it', () => {
    let calls = 0;
    const input = {} as { provider: CredentialProvider };
    Object.defineProperty(input, 'provider', {
      enumerable: true,
      get() {
        calls += 1;
        return providerWith({ kind: 'absent' });
      },
    });
    expect(() => createStatusService(input)).toThrow(TypeError);
    expect(calls).toBe(0);
  });

  it('maps an absent grant to loggedOut', async () => {
    const service = createStatusService({
      provider: providerWith({ kind: 'absent' }),
    });
    await expect(service.status()).resolves.toEqual({ kind: 'loggedOut' });
  });

  it('returns a frozen non-secret authenticated snapshot', async () => {
    const service = createStatusService({
      provider: providerWith({
        kind: 'authenticated',
        authorization: Object.freeze({
          kind: 'oauth',
          bearerToken: 'access-secret',
          tenantId: 'org_123',
          userId: 'user_123',
          clientId: 'client_123',
          scopes: Object.freeze([
            'shareable_links:manage',
            'user:org:read',
            'offline_access',
          ] as const),
          expiresAtMs: 1_900_000_000_000,
          allowedApiOrigins: Object.freeze(['https://api.rrweb.com'] as const),
        }) as Extract<ResolvedAuthorization, { kind: 'oauth' }>,
      }),
    });
    const status = await service.status();
    expect(status).toEqual({
      kind: 'authenticated',
      userId: 'user_123',
      tenantId: 'org_123',
      clientId: 'client_123',
      scopes: ['shareable_links:manage', 'user:org:read', 'offline_access'],
      expiresAtMs: 1_900_000_000_000,
    });
    expect(JSON.stringify(status)).not.toContain('access-secret');
    expect(Object.isFrozen(status)).toBe(true);
    if (status.kind === 'authenticated') {
      expect(Object.isFrozen(status.scopes)).toBe(true);
    }
  });

  it('maps only provider-proven invalid_grant to invalid', async () => {
    const invalid = createStatusService({
      provider: providerWith({ kind: 'invalidGrant' }),
    });
    await expect(invalid.status()).resolves.toEqual({
      kind: 'invalid',
      message: 'The OAuth grant is no longer valid.',
    });
  });

  it('maps lock, store, network, and hostile errors to stable indeterminate status', async () => {
    const provider: CredentialProvider = Object.freeze({
      async resolve() {
        throw new Error('not used');
      },
      async runOAuthTransaction() {
        throw new AuthError({ code: 'AUTH_REFRESH_FAILED' });
      },
    });
    const service = createStatusService({ provider });
    await expect(service.status()).resolves.toEqual({
      kind: 'indeterminate',
      message: 'Authentication status could not be determined.',
    });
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
    await expect(createStatusService({ provider }).status()).resolves.toEqual({
      kind: 'indeterminate',
      message: 'Authentication status could not be determined.',
    });
    expect(calls).toBe(0);
  });
});
