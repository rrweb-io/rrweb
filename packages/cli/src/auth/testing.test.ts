import { describe, expect, it } from 'vite-plus/test';

import * as productionAuth from './index';
import { createMemoryCredentialStore } from './testing';
import type { CredentialStore, StoredOAuthGrant } from './types';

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

const TRAP_SECRET = 'memory-proxy-trap-secret-that-must-not-leak';

describe('memory credential store', () => {
  it('starts absent and reports an absent deletion', async () => {
    const store = createMemoryCredentialStore();

    await expect(store.read()).resolves.toEqual({ status: 'absent' });
    await expect(store.delete()).resolves.toBe('absent');
  });

  it('copies grants when replacing and reading', async () => {
    const store = createMemoryCredentialStore();
    const writableGrant = {
      ...storedGrant,
      refreshToken: String(storedGrant.refreshToken),
      grantedScopes: [...storedGrant.grantedScopes],
    };

    await store.replace(writableGrant as StoredOAuthGrant);
    writableGrant.refreshToken = 'mutated-after-replace';
    writableGrant.grantedScopes.length = 0;

    const firstRead = await store.read();
    expect(firstRead).toEqual({ status: 'present', grant: storedGrant });
    if (firstRead.status !== 'present') {
      throw new Error('Expected a present credential');
    }

    const mutableRead = firstRead.grant as unknown as {
      refreshToken: string;
      grantedScopes: string[];
    };
    mutableRead.refreshToken = 'mutated-after-read';
    mutableRead.grantedScopes.length = 0;

    await expect(store.read()).resolves.toEqual({
      status: 'present',
      grant: storedGrant,
    });
  });

  it('strictly validates initial and replacement grants', async () => {
    expect(() =>
      Reflect.apply(createMemoryCredentialStore, undefined, [
        { ...storedGrant, accessToken: 'must-not-persist' },
      ]),
    ).toThrow(expect.objectContaining({ code: 'AUTH_STORED_GRANT_INVALID' }));

    const store = createMemoryCredentialStore();
    await expect(
      replaceUnknown(store, {
        ...storedGrant,
        authorizationCode: 'must-not-persist',
      }),
    ).rejects.toMatchObject({ code: 'AUTH_STORED_GRANT_INVALID' });
  });

  it('normalizes trapped grants without leaking trap text', async () => {
    const trappedGrant = new Proxy(
      { ...storedGrant },
      {
        ownKeys() {
          throw new Error(TRAP_SECRET);
        },
      },
    );

    expect(() =>
      Reflect.apply(createMemoryCredentialStore, undefined, [trappedGrant]),
    ).toThrow(
      expect.objectContaining({
        code: 'AUTH_STORED_GRANT_INVALID',
        message: 'The stored OAuth grant is invalid.',
      }),
    );
    expect(() =>
      Reflect.apply(createMemoryCredentialStore, undefined, [trappedGrant]),
    ).not.toThrow(TRAP_SECRET);

    const store = createMemoryCredentialStore();
    await expect(replaceUnknown(store, trappedGrant)).rejects.toMatchObject({
      code: 'AUTH_STORED_GRANT_INVALID',
      message: 'The stored OAuth grant is invalid.',
    });
    await expect(replaceUnknown(store, trappedGrant)).rejects.not.toThrow(
      TRAP_SECRET,
    );
  });

  it('normalizes a nested thrown proxy without inspecting it', async () => {
    const secret = 'memory-nested-getPrototypeOf-secret-that-must-not-leak';
    const trappedGrant = nestedThrownProxyGrant(secret);

    expect(() =>
      Reflect.apply(createMemoryCredentialStore, undefined, [trappedGrant]),
    ).toThrow(
      expect.objectContaining({
        code: 'AUTH_STORED_GRANT_INVALID',
        message: 'The stored OAuth grant is invalid.',
      }),
    );
    expect(() =>
      Reflect.apply(createMemoryCredentialStore, undefined, [trappedGrant]),
    ).not.toThrow(secret);

    const store = createMemoryCredentialStore();
    await expect(replaceUnknown(store, trappedGrant)).rejects.toMatchObject({
      code: 'AUTH_STORED_GRANT_INVALID',
      message: 'The stored OAuth grant is invalid.',
    });
    await expect(replaceUnknown(store, trappedGrant)).rejects.not.toThrow(
      secret,
    );
  });

  it('deletes a present grant without retaining it', async () => {
    const store = createMemoryCredentialStore(storedGrant);

    await expect(store.delete()).resolves.toBe('deleted');
    await expect(store.read()).resolves.toEqual({ status: 'absent' });
  });

  it('is not exported by the production auth entry point', () => {
    expect(productionAuth).not.toHaveProperty('createMemoryCredentialStore');
  });
});

function replaceUnknown(store: CredentialStore, value: unknown): Promise<void> {
  return Reflect.apply(store.replace, store, [value]) as Promise<void>;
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
