import { describe, expect, it } from 'vite-plus/test';

import {
  AuthError,
  createApiKeyAuthorization,
  createOAuthAuthorization,
  createSecretRedactor,
  createStoredOAuthGrant,
  parseStoredOAuthGrant,
  serializeStoredOAuthGrant,
  type CredentialStore,
  type ResolvedAuthorization,
} from './index';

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

const VALID_API_ORIGIN = 'https://api.example.test';
const VALID_SCOPE = 'shareable_links:manage';

type ArrayFixture = {
  readonly accessed: () => boolean;
  readonly value: unknown[];
};

type ArrayFixtureFactory = (item: string) => ArrayFixture;

const strictArrayFixtures: readonly {
  readonly name: string;
  readonly create: ArrayFixtureFactory;
}[] = [
  {
    name: 'hole',
    create: () => {
      const value: unknown[] = [];
      value.length = 1;
      return { accessed: () => false, value };
    },
  },
  {
    name: 'accessor index',
    create: (item) => {
      let accessed = false;
      const value: unknown[] = [];
      Object.defineProperty(value, '0', {
        configurable: true,
        enumerable: true,
        get() {
          accessed = true;
          return item;
        },
      });
      return { accessed: () => accessed, value };
    },
  },
  {
    name: 'overridden map',
    create: (item) => {
      const value: unknown[] = [item];
      Object.defineProperty(value, 'map', {
        configurable: true,
        value: Array.prototype.map,
      });
      return { accessed: () => false, value };
    },
  },
  {
    name: 'overridden some',
    create: (item) => {
      const value: unknown[] = [item];
      Object.defineProperty(value, 'some', {
        configurable: true,
        value: Array.prototype.some,
      });
      return { accessed: () => false, value };
    },
  },
  {
    name: 'overridden iterator',
    create: (item) => {
      const value: unknown[] = [item];
      Object.defineProperty(value, Symbol.iterator, {
        configurable: true,
        value: Array.prototype[Symbol.iterator],
      });
      return { accessed: () => false, value };
    },
  },
  {
    name: 'extra property',
    create: (item) => {
      const value: unknown[] = [item];
      Object.defineProperty(value, 'extra', {
        configurable: true,
        value: true,
      });
      return { accessed: () => false, value };
    },
  },
  {
    name: 'undefined item',
    create: () => ({ accessed: () => false, value: [undefined] }),
  },
  {
    name: 'excessive length',
    create: (item) => ({
      accessed: () => false,
      value: Array.from({ length: 65 }, () => item),
    }),
  },
];

function createOAuthWithUnknownScopes(scopes: unknown): unknown {
  return Reflect.apply(createOAuthAuthorization, undefined, [
    {
      bearerToken: 'oat_access_token',
      tenantId: 'org_123',
      userId: 'user_123',
      clientId: 'client_123',
      scopes,
      allowedApiOrigins: [VALID_API_ORIGIN],
    },
  ]);
}

function requireObject(value: unknown): object {
  expect(typeof value).toBe('object');
  expect(value).not.toBeNull();
  if (typeof value !== 'object' || value === null) {
    throw new Error('Expected an object');
  }
  return value;
}

function ownValue(value: object, key: PropertyKey): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

function credentialStoreTypeContract(): CredentialStore {
  return {
    async read() {
      return { status: 'absent' };
    },
    async replace() {},
    async delete() {
      return 'deleted';
    },
  };
}

async function inspectDeleteResult(store: CredentialStore): Promise<string> {
  const result = await store.delete();
  if (result === 'deleted' || result === 'absent') {
    return result;
  }
  const exhaustive: never = result;
  return exhaustive;
}

describe('stored OAuth grant boundary', () => {
  it('parses the exact version-one record into a fresh value', () => {
    const parsed = parseStoredOAuthGrant(storedGrant);

    expect(parsed).toEqual(storedGrant);
    expect(parsed).not.toBe(storedGrant);
    expect(parsed.grantedScopes).not.toBe(storedGrant.grantedScopes);
  });

  it.each(['ownKeys', 'getOwnPropertyDescriptor'] as const)(
    'normalizes a proxy %s trap without leaking its message',
    (trap) => {
      const secret = `${trap}-proxy-secret-that-must-not-leak`;
      const trapped = new Proxy(
        { ...storedGrant },
        {
          [trap]() {
            throw new Error(secret);
          },
        },
      );

      expectStableStoredGrantError(
        () => serializeStoredOAuthGrant(trapped),
        secret,
      );
    },
  );

  it.each([
    ['parse', parseStoredOAuthGrant],
    ['serialize', serializeStoredOAuthGrant],
  ] as const)(
    'normalizes a nested thrown proxy during %s without inspecting it',
    (_boundary, operation) => {
      const secret = 'nested-getPrototypeOf-secret-that-must-not-leak';

      expectStableStoredGrantError(
        () => operation(nestedThrownProxyGrant(secret)),
        secret,
      );
    },
  );

  it('reads validated data descriptors without invoking a proxy get trap', () => {
    let accessed = false;
    const secret = 'get-proxy-secret-that-must-not-leak';
    const trapped = new Proxy(
      { ...storedGrant },
      {
        get() {
          accessed = true;
          throw new Error(secret);
        },
      },
    );

    expect(parseStoredOAuthGrant(trapped)).toEqual(storedGrant);
    expect(accessed).toBe(false);
  });

  it('rejects an accessor field without invoking or leaking it', () => {
    let accessed = false;
    const secret = 'accessor-secret-that-must-not-leak';
    const trapped = Object.defineProperty({ ...storedGrant }, 'refreshToken', {
      enumerable: true,
      get() {
        accessed = true;
        throw new Error(secret);
      },
    });

    expectStableStoredGrantError(
      () => serializeStoredOAuthGrant(trapped),
      secret,
    );
    expect(accessed).toBe(false);
  });

  it.each([
    ['an extra field', { ...storedGrant, accessToken: 'must-not-persist' }],
    ['the wrong version', { ...storedGrant, version: 2 }],
    ['an empty refresh token', { ...storedGrant, refreshToken: '' }],
    ['a non-record', null],
  ])('rejects %s', (_description, value) => {
    expect(() => parseStoredOAuthGrant(value)).toThrow(
      expect.objectContaining({
        code: 'AUTH_STORED_GRANT_INVALID',
      }),
    );
  });

  it('retains each known scope once and drops unrecognized scopes', () => {
    expect(
      parseStoredOAuthGrant({
        ...storedGrant,
        grantedScopes: [
          'future:scope',
          'offline_access',
          'shareable_links:manage',
          'offline_access',
          'user:org:read',
        ],
      }).grantedScopes,
    ).toEqual(['offline_access', 'shareable_links:manage', 'user:org:read']);
  });

  it.each(strictArrayFixtures)(
    'rejects a $name in stored grantedScopes without invoking accessors',
    ({ create }) => {
      const fixture = create(VALID_SCOPE);

      expect(() =>
        parseStoredOAuthGrant({
          ...storedGrant,
          grantedScopes: fixture.value,
        }),
      ).toThrow(
        expect.objectContaining({
          code: 'AUTH_STORED_GRANT_INVALID',
          context: { field: 'grantedScopes' },
        }),
      );
      expect(fixture.accessed()).toBe(false);
    },
  );

  it.each([
    'https://clerk.example.test/path',
    'https://user@clerk.example.test',
    'file:///tmp/issuer',
    'not an origin',
  ])('rejects an issuer that is not an exact HTTP origin: %s', (issuer) => {
    expect(() => parseStoredOAuthGrant({ ...storedGrant, issuer })).toThrow(
      AuthError,
    );
  });

  it.each(['accessToken', 'access_token', 'authorizationCode', 'code'])(
    'rejects a hostile %s field at every construction and serialization boundary',
    (field) => {
      const hostile = { ...storedGrant, [field]: 'must-not-persist' };

      expect(() => createStoredOAuthGrant(hostile)).toThrow(
        expect.objectContaining({ code: 'AUTH_STORED_GRANT_INVALID' }),
      );
      expect(() => serializeStoredOAuthGrant(hostile)).toThrow(
        expect.objectContaining({ code: 'AUTH_STORED_GRANT_INVALID' }),
      );
    },
  );

  it('rejects a non-enumerable credential field before serialization', () => {
    const hostile = Object.defineProperty({ ...storedGrant }, 'accessToken', {
      enumerable: false,
      value: 'must-not-persist',
    });

    expect(() => serializeStoredOAuthGrant(hostile)).toThrow(
      expect.objectContaining({ code: 'AUTH_STORED_GRANT_INVALID' }),
    );
  });

  it('serializes only a freshly reconstructed strict record', () => {
    const grant = createStoredOAuthGrant(storedGrant);
    const serialized = serializeStoredOAuthGrant(grant);

    expect(JSON.parse(serialized)).toEqual(storedGrant);
    expect(serialized).not.toContain('accessToken');
    expect(serialized).not.toContain('authorizationCode');
  });
});

function expectStableStoredGrantError(
  operation: () => unknown,
  secret: string,
): void {
  let thrown: unknown;
  try {
    operation();
  } catch (error) {
    thrown = error;
  }

  expect(thrown).toMatchObject({
    code: 'AUTH_STORED_GRANT_INVALID',
    message: 'The stored OAuth grant is invalid.',
  });
  expect(String(thrown)).not.toContain(secret);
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

describe('resolved authorization constructors', () => {
  it('exposes the exact credential-store deletion result union', async () => {
    await expect(
      inspectDeleteResult(credentialStoreTypeContract()),
    ).resolves.toBe('deleted');
  });

  it('constructs both variants with non-empty exact allowed origins', () => {
    expect(
      createApiKeyAuthorization({
        source: 'environment',
        bearerToken: 'private-api-key',
        allowedApiOrigins: ['https://api.example.test'],
      }),
    ).toEqual({
      kind: 'apiKey',
      source: 'environment',
      bearerToken: 'private-api-key',
      allowedApiOrigins: ['https://api.example.test'],
    });

    const oauth = createOAuthAuthorization({
      bearerToken: 'oat_access_token',
      tenantId: 'org_123',
      userId: 'user_123',
      clientId: 'client_123',
      scopes: ['shareable_links:manage', 'user:org:read', 'offline_access'],
      expiresAtMs: 1_788_523_200_000,
      allowedApiOrigins: ['https://api.example.test'],
    });

    expect(oauth).toEqual({
      kind: 'oauth',
      bearerToken: 'oat_access_token',
      tenantId: 'org_123',
      userId: 'user_123',
      clientId: 'client_123',
      scopes: ['shareable_links:manage', 'user:org:read', 'offline_access'],
      expiresAtMs: 1_788_523_200_000,
      allowedApiOrigins: ['https://api.example.test'],
    });
    // @ts-expect-error The old origin property is not part of the public shape.
    void oauth.allowedOrigins;

    expect(
      createOAuthAuthorization({
        bearerToken: 'oat_without_expiration',
        tenantId: 'org_123',
        userId: 'user_123',
        clientId: 'client_123',
        scopes: ['shareable_links:manage'],
        allowedApiOrigins: ['https://api.example.test'],
      }),
    ).not.toHaveProperty('expiresAtMs');
  });

  it.each([
    { allowedOrigins: [] },
    { allowedOrigins: ['https://api.example.test/path'] },
    { allowedOrigins: ['https://api.example.test?token=secret'] },
    { allowedOrigins: ['https://api.example.test?'] },
    { allowedOrigins: ['https://api.example.test#'] },
    { allowedOrigins: ['https://api.example.test/a/..'] },
    { allowedOrigins: ['https://user@api.example.test'] },
    { allowedOrigins: [' https://api.example.test'] },
    { allowedOrigins: ['https://api.example.test '] },
    { allowedOrigins: ['https://api.example.test/'] },
    { allowedOrigins: ['https://api.example.test:443'] },
    { allowedOrigins: ['HTTPS://API.EXAMPLE.TEST'] },
    { allowedOrigins: ['https://*.example.test'] },
    { allowedOrigins: ['http://api.example.test'] },
    { allowedOrigins: ['ftp://api.example.test'] },
  ])(
    'rejects invalid allowed origins: $allowedOrigins',
    ({ allowedOrigins }) => {
      expect(() =>
        createApiKeyAuthorization({
          source: 'direct',
          bearerToken: 'private-api-key',
          allowedApiOrigins: allowedOrigins,
        }),
      ).toThrow(
        expect.objectContaining({
          code: 'AUTH_CONFIGURATION_INVALID',
          context: { field: 'allowedApiOrigins' },
        }),
      );
    },
  );

  it('allows a plaintext loopback origin for local OAuth fixtures', () => {
    expect(
      createApiKeyAuthorization({
        source: 'direct',
        bearerToken: 'private-api-key',
        allowedApiOrigins: ['http://127.0.0.1:49152'],
      }).allowedApiOrigins,
    ).toEqual(['http://127.0.0.1:49152']);
  });

  it.each(strictArrayFixtures)(
    'rejects a $name in allowedApiOrigins without invoking accessors',
    ({ create }) => {
      const fixture = create(VALID_API_ORIGIN);

      expect(() =>
        createApiKeyAuthorization({
          source: 'direct',
          bearerToken: 'private-api-key',
          allowedApiOrigins: fixture.value,
        }),
      ).toThrow(
        expect.objectContaining({
          code: 'AUTH_CONFIGURATION_INVALID',
          context: { field: 'allowedApiOrigins' },
        }),
      );
      expect(fixture.accessed()).toBe(false);
    },
  );

  it.each(strictArrayFixtures)(
    'rejects a $name in scopes without invoking accessors',
    ({ create }) => {
      const fixture = create(VALID_SCOPE);

      expect(() => createOAuthWithUnknownScopes(fixture.value)).toThrow(
        expect.objectContaining({
          code: 'AUTH_CONFIGURATION_INVALID',
          context: { field: 'scopes' },
        }),
      );
      expect(fixture.accessed()).toBe(false);
    },
  );

  it('narrows variant-only fields by kind', () => {
    const inspect = (authorization: ResolvedAuthorization): string => {
      if (authorization.kind === 'apiKey') {
        // @ts-expect-error OAuth identity fields do not exist for API keys.
        void authorization.userId;
        return authorization.source;
      }

      // @ts-expect-error API-key source metadata does not exist for OAuth.
      void authorization.source;
      return authorization.userId;
    };

    expect(
      inspect(
        createApiKeyAuthorization({
          source: 'configuredFile',
          bearerToken: 'private-api-key',
          allowedApiOrigins: ['https://api.example.test'],
        }),
      ),
    ).toBe('configuredFile');
  });
});

describe('secret redaction boundary', () => {
  it('returns unknown for structured values until the caller narrows them', () => {
    const result = createSecretRedactor().redact({ safe: true });

    // @ts-expect-error Structured redaction results must be narrowed first.
    void result.safe;
    expect(result).toEqual({ safe: true });
  });

  it('redacts exact registered values and their URL-encoded forms', () => {
    const authorizationCode = 'auth/code+with=symbols';
    const redactor = createSecretRedactor([authorizationCode]);

    expect(
      redactor.redact(
        `callback?code=${encodeURIComponent(
          authorizationCode,
        )} raw=${authorizationCode}`,
      ),
    ).toBe('callback?code=[REDACTED] raw=[REDACTED]');
    expect(redactor.redact('auth/code+with=symbol')).toBe(
      'auth/code+with=symbol',
    );
  });

  it('redacts registered values with mixed-case percent escapes', () => {
    const authorizationCode = 'auth/code+with=symbols';
    const encoded = encodeURIComponent(authorizationCode).replace(
      /%[0-9A-F]{2}/g,
      (escape) => escape.toLowerCase(),
    );

    expect(createSecretRedactor([authorizationCode]).redact(encoded)).toBe(
      '[REDACTED]',
    );
  });

  it.each([
    {
      secret: 'auth/code with=symbols',
      value: 'auth%2fcode+with%3dsymbols',
    },
    {
      secret: 'auth/code with=symbols',
      value: 'a%75th/code%20with=symbols',
    },
    {
      secret: 'auth/code+with=symbols',
      value: 'auth/code%2Bwith%3dsymbols',
    },
  ])(
    'redacts an equivalent partially/form-encoded secret: $value',
    ({ secret, value }) => {
      expect(createSecretRedactor([secret]).redact(value)).toBe('[REDACTED]');
    },
  );

  it('fails closed without throwing on malformed or oversized encoded input', () => {
    const redactor = createSecretRedactor(['auth/code with=symbols']);

    expect(redactor.redact('callback?code=auth%ZZcode')).toBe('[REDACTED]');
    expect(redactor.redact('x'.repeat(70_000))).toBe('[REDACTED]');
  });

  it('does not suppress diagnostics when a registered secret cannot be encoded', () => {
    const redactor = createSecretRedactor(['\uD800']);

    expect(() => redactor.redact('original diagnostic')).not.toThrow();
    expect(redactor.redact('original diagnostic')).toBe('[REDACTED]');
  });

  it.each([
    ['Authorization: Bearer secret-value', 'Authorization: Bearer [REDACTED]'],
    ['authorization=bearer oat_opaque_123', 'authorization=bearer [REDACTED]'],
    ['Bearer arbitrary-token', 'Bearer [REDACTED]'],
    [
      '{"authorization":"Bearer arbitrary-token"}',
      '{"authorization":"Bearer [REDACTED]"}',
    ],
    ['Authorization: secret_key_rr_private', 'Authorization: [REDACTED]'],
    ['key=public_key_rr_private', 'key=[REDACTED]'],
    [
      'token oat_opaque-value remains secret',
      'token [REDACTED] remains secret',
    ],
  ])(
    'redacts bearer and opaque access credentials in strings',
    (value, expected) => {
      expect(createSecretRedactor().redact(value)).toBe(expected);
    },
  );

  it.each([
    'test_secret_key_rr_private-test-value',
    'test_public_key_rr_public-test-value',
  ])('redacts raw test-mode API keys: %s', (apiKey) => {
    expect(createSecretRedactor().redact(apiKey)).toBe('[REDACTED]');
  });

  it('redacts test-mode API keys in JSON and prose without hiding nearby text', () => {
    const privateApiKey = 'test_secret_key_rr_private-json-value';
    const publicApiKey = 'test_public_key_rr_public-prose-value';
    const message = `Publish failed: {"privateApiKey":"${privateApiKey}"}; retry with ${publicApiKey} after login.`;

    expect(createSecretRedactor().redact(message)).toBe(
      'Publish failed: {"privateApiKey":"[REDACTED]"}; retry with [REDACTED] after login.',
    );
  });

  it.each([
    ['a JSON quote', '"'],
    ['a space', ' '],
    ['a closing parenthesis', ')'],
    ['punctuation', ','],
  ])('redacts a share token before %s', (_name, suffix) => {
    const shareToken = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde';

    expect(
      createSecretRedactor().redact(`/shares/${shareToken}${suffix}`),
    ).toBe(`/shares/[REDACTED]${suffix}`);
  });

  it.each([
    ['an encoded JSON quote', '%22'],
    ['an encoded space', '%20'],
    ['an encoded closing parenthesis', '%29'],
    ['encoded punctuation', '%2C'],
  ])('redacts an encoded share token before %s', (_name, suffix) => {
    const shareToken = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde';
    const encodedToken = `%41${shareToken.slice(1)}`;

    expect(
      createSecretRedactor().redact(`/shares/${encodedToken}${suffix}`),
    ).toBe(`/shares/[REDACTED]${suffix}`);
  });

  it.each(['sh%61res', '%73%68%61%72%65%73', 'SH%41RES'])(
    'redacts a share token after the encoded path segment %s',
    (segment) => {
      for (const token of [
        '7kP9xM2vQ4nR8wL1tB5cHj',
        'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde',
      ]) {
        expect(
          createSecretRedactor().redact(
            `https://api.rrweb.com/${segment}/${token}/events`,
          ),
        ).toBe(`https://api.rrweb.com/${segment}/[REDACTED]/events`);
      }
    },
  );

  it.each(['"', '(', '=', ' ', '%20', '%22'])(
    'redacts a relative share path after %j',
    (prefix) => {
      const shareToken = 'a'.repeat(43);
      expect(
        createSecretRedactor().redact(`open${prefix}shares/${shareToken}`),
      ).toBe(`open${prefix}shares/[REDACTED]`);
    },
  );

  it.each(['my-shares', 'my.shares', 'my_shares'])(
    'leaves the unrelated %s path alone',
    (segment) => {
      const shareToken = 'a'.repeat(43);
      const value = `${segment}/${shareToken}`;
      expect(createSecretRedactor().redact(value)).toBe(value);
    },
  );

  it('preserves share paths that do not contain a valid token', () => {
    const value = '/shares/short-token, still a safe path';

    expect(createSecretRedactor().redact(value)).toBe(value);
  });

  it('redacts sensitive fields and share tokens inside nested structures', () => {
    const shareToken = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde';
    const unchanged = { safe: true };
    const value = {
      unchanged,
      nested: {
        refreshToken: 'refresh-secret',
        refresh_token: 'refresh-secret-2',
        access_token: 'access-secret',
        authorization: 'secret_key_rr_structured',
        bearerToken: 'arbitrary-api-key',
        bearer_token: 'arbitrary-oauth-token',
        callback: { authorizationCode: 'authorization-secret' },
        replay: `/shares/${shareToken}/player`,
      },
    };

    const result = requireObject(createSecretRedactor().redact(value));

    expect(result).toEqual({
      unchanged,
      nested: {
        refreshToken: '[REDACTED]',
        refresh_token: '[REDACTED]',
        access_token: '[REDACTED]',
        authorization: '[REDACTED]',
        bearerToken: '[REDACTED]',
        bearer_token: '[REDACTED]',
        callback: { authorizationCode: '[REDACTED]' },
        replay: '/shares/[REDACTED]/player',
      },
    });
    expect(result).not.toBe(value);
    expect(ownValue(result, 'nested')).not.toBe(value.nested);
    expect(ownValue(result, 'unchanged')).toBe(unchanged);
    expect(value.nested.refreshToken).toBe('refresh-secret');
  });

  it('returns the original value when no redaction is needed', () => {
    const value = { message: 'safe', nested: ['also safe'] };

    expect(createSecretRedactor().redact(value)).toBe(value);
  });

  it('preserves the identity of an unchanged cyclic structure', () => {
    type CyclicValue = { message: string; self?: CyclicValue };
    const value: CyclicValue = { message: 'safe' };
    value.self = value;

    const result = requireObject(createSecretRedactor().redact(value));

    expect(result).toBe(value);
    expect(ownValue(result, 'self')).toBe(value);
  });

  it('clones and reconnects a changed cyclic structure', () => {
    type CyclicValue = { message: string; self?: CyclicValue };
    const value: CyclicValue = { message: 'oat_secret' };
    value.self = value;

    const result = requireObject(createSecretRedactor().redact(value));

    expect(result).not.toBe(value);
    expect(ownValue(result, 'message')).toBe('[REDACTED]');
    expect(ownValue(result, 'self')).toBe(result);
    expect(value.message).toBe('oat_secret');
  });

  it('preserves a null prototype and an own __proto__ property safely', () => {
    const value = Object.create(null);
    Object.defineProperty(value, '__proto__', {
      configurable: true,
      enumerable: true,
      value: 'oat_secret',
      writable: true,
    });

    const result = requireObject(createSecretRedactor().redact(value));

    expect(Object.getPrototypeOf(result)).toBeNull();
    expect(Object.getOwnPropertyDescriptor(result, '__proto__')).toMatchObject({
      enumerable: true,
      value: '[REDACTED]',
    });
  });

  it('does not invoke accessors and replaces their values fail-closed', () => {
    let accessed = false;
    const value = Object.defineProperty({}, 'authorization', {
      configurable: true,
      enumerable: false,
      get() {
        accessed = true;
        return 'secret_key_rr_accessor';
      },
    });

    const result = requireObject(createSecretRedactor().redact(value));

    expect(accessed).toBe(false);
    expect(
      Object.getOwnPropertyDescriptor(result, 'authorization'),
    ).toMatchObject({
      enumerable: false,
      value: '[REDACTED]',
    });
  });

  it('preserves sparse array holes, length, symbols, and non-enumerable fields', () => {
    const metadata = Symbol('metadata');
    const value: unknown[] = new Array(4);
    value[2] = 'oat_secret';
    Object.defineProperty(value, metadata, {
      configurable: true,
      enumerable: false,
      value: 'safe metadata',
    });
    Object.defineProperty(value, 'label', {
      configurable: true,
      enumerable: false,
      value: 'safe label',
    });

    const result = createSecretRedactor().redact(value);

    expect(Array.isArray(result)).toBe(true);
    if (!Array.isArray(result)) {
      throw new Error('Expected an array');
    }
    expect(result).toHaveLength(4);
    expect(0 in result).toBe(false);
    expect(1 in result).toBe(false);
    expect(result[2]).toBe('[REDACTED]');
    expect(3 in result).toBe(false);
    expect(Object.getOwnPropertyDescriptor(result, metadata)).toMatchObject({
      enumerable: false,
      value: 'safe metadata',
    });
    expect(Object.getOwnPropertyDescriptor(result, 'label')).toMatchObject({
      enumerable: false,
      value: 'safe label',
    });
  });

  it('preserves shared aliases while redacting their changed target', () => {
    const shared = { token: 'oat_secret' };
    const value = { first: shared, second: shared };

    const result = requireObject(createSecretRedactor().redact(value));
    const first = Object.getOwnPropertyDescriptor(result, 'first')?.value;
    const second = Object.getOwnPropertyDescriptor(result, 'second')?.value;

    expect(first).toBe(second);
    expect(first).toEqual({ token: '[REDACTED]' });
  });

  it('handles a 20k-deep structure through a bounded fail-closed path', () => {
    type DeepValue = { next?: DeepValue; message?: string };
    const value: DeepValue = {};
    let cursor = value;
    for (let index = 0; index < 20_000; index += 1) {
      const next: DeepValue = {};
      cursor.next = next;
      cursor = next;
    }
    cursor.message = 'secret_key_rr_at-limit';

    expect(() => createSecretRedactor().redact(value)).not.toThrow();
    expect(createSecretRedactor().redact(value)).toBe('[REDACTED]');
  });

  it('stops pulling initial secrets as soon as the registry fails closed', () => {
    let pulls = 0;
    const initialSecrets = {
      [Symbol.iterator]() {
        return {
          next() {
            pulls += 1;
            if (pulls > 65) {
              throw new Error('initial secret iterable was over-consumed');
            }
            return { done: false as const, value: `secret-${pulls}` };
          },
        };
      },
    };

    const redactor = createSecretRedactor(initialSecrets);

    expect(pulls).toBe(65);
    expect(redactor.redact('original diagnostic')).toBe('[REDACTED]');
  });

  it.each([
    {
      name: 'throwing iterator getter',
      value: Object.defineProperty({}, Symbol.iterator, {
        get() {
          throw new Error('iterator getter failure');
        },
      }),
    },
    {
      name: 'throwing iterator factory',
      value: {
        [Symbol.iterator]() {
          throw new Error('iterator factory failure');
        },
      },
    },
    {
      name: 'throwing next operation',
      value: {
        [Symbol.iterator]() {
          return {
            next() {
              throw new Error('iterator next failure');
            },
          };
        },
      },
    },
    {
      name: 'malformed secret value',
      value: {
        [Symbol.iterator]() {
          let pulls = 0;
          return {
            next() {
              pulls += 1;
              if (pulls > 1) {
                throw new Error('malformed iterable was over-consumed');
              }
              return { done: false, value: 123 };
            },
          };
        },
      },
    },
  ])('contains a $name and returns a fail-closed redactor', ({ value }) => {
    let redactor: ReturnType<typeof createSecretRedactor> | undefined;

    expect(() => {
      redactor = Reflect.apply(createSecretRedactor, undefined, [value]);
    }).not.toThrow();
    expect(redactor?.redact('original diagnostic')).toBe('[REDACTED]');
  });

  it.each([
    '%73.rrweb.com',
    's%2Errweb.com',
    's.rrweb%2ecom',
    '%53.%52rweb.co%6D',
    's.rrweb.com%2E',
    's\u3002rrweb.com',
    's.rrweb\uff0ecom',
    '\uff53.rrweb.com',
    '%EF%BD%93.rrweb.com',
    'user@s\u3002rrweb.com:443',
    'user%23@%73.rrweb.com',
    'user%ZZ@s\u3002rrweb.com',
  ])(
    'redacts tokens when the URL parser reads %s as the share host',
    (host) => {
      const token = 'aB3dE5fG7hJ9kL1mN3pQ5r';
      const redactor = createSecretRedactor();

      expect(redactor.redact(`https://${host}/${token}`)).toBe(
        `https://${host}/[REDACTED]`,
      );
    },
  );

  it('redacts an intact token when a pasted URL wraps before it', () => {
    const token = 'aB3dE5fG7hJ9kL1mN3pQ5r';
    const redactor = createSecretRedactor();
    const beforeToken = 'https://s.rrweb.com/';

    for (const lineBreak of ['\n', '\r\n', '\t']) {
      for (let at = 'https:'.length; at <= beforeToken.length; at += 1) {
        const wrapped = `${beforeToken.slice(
          0,
          at,
        )}${lineBreak}${beforeToken.slice(at)}`;
        expect(redactor.redact(`${wrapped}${token}`)).toBe(
          `${wrapped}[REDACTED]`,
        );
      }
    }
    expect(redactor.redact(`https://s.rrweb.com\n/${token}_x`)).toBe(
      'https://s.rrweb.com\n/[REDACTED]_x',
    );
    expect(redactor.redact(`https://example.com\n/${token}_x`)).toContain(
      token,
    );
    expect(
      redactor.redact(`https://example.com\nhttps://s.rrweb.com/${token}`),
    ).toBe('https://example.com\nhttps://s.rrweb.com/[REDACTED]');
  });

  it.each([
    'https://s.rrweb.com/',
    'https://api.rrweb.com/shares/',
    's.rrweb.com/',
    'https:\\/\\/s.rrweb.com\\/',
    'https:\\/\\/api.rrweb.com\\/shares\\/',
  ])('redacts both token lengths in Markdown emphasis after %s', (prefix) => {
    const redactor = createSecretRedactor();
    const shortToken = 'aB3dE5fG7hJ9kL1mN3pQ5r';
    const legacyToken = `${shortToken}_-${'Z'.repeat(19)}`;

    for (const token of [shortToken, legacyToken]) {
      expect(redactor.redact(`_${prefix}${token}_`)).toBe(
        `_${prefix}[REDACTED]_`,
      );
      expect(redactor.redact(`__${prefix}${token}__ next`)).toBe(
        `__${prefix}[REDACTED]__ next`,
      );
    }
  });

  it('finds a share host nested in another URL and leaves other hosts alone', () => {
    const token = 'aB3dE5fG7hJ9kL1mN3pQ5r';
    const redactor = createSecretRedactor();
    const nested = encodeURIComponent(`https://s\u3002rrweb.com/${token}`);

    expect(redactor.redact(`https://example.com/?to=${nested}`)).not.toContain(
      token,
    );
    expect(
      redactor.redact(
        `?to=${encodeURIComponent(
          `https://user@s\u3002rrweb.com:443/${token}`,
        )}`,
      ),
    ).not.toContain(token);
    expect(redactor.redact(`?q=a%20s.rrweb.com%2F${token}`)).toBe(
      '?q=a%20s.rrweb.com%2F[REDACTED]',
    );
    expect(redactor.redact(`https://example.com/${token}`)).toContain(token);
  });

  it('redacts 22-char base62 replay share tokens on s.rrweb.com and /shares', () => {
    const shortToken = '7kP9xM2vQ4nR8wL1tB5cHj';
    const redactor = createSecretRedactor();

    expect(redactor.redact(`https://s.rrweb.com/${shortToken}`)).toBe(
      'https://s.rrweb.com/[REDACTED]',
    );
    expect(
      redactor.redact(`https://s.rrweb.com/${shortToken}/events?x=1`),
    ).toBe('https://s.rrweb.com/[REDACTED]/events?x=1');
    expect(
      redactor.redact(`https://api.rrweb.com/shares/${shortToken}/player`),
    ).toBe('https://api.rrweb.com/shares/[REDACTED]/player');
    expect(
      redactor.redact(
        `https%3A%2F%2Fs.rrweb.com%2F${shortToken.replace('7', '%37')}`,
      ),
    ).toBe('https%3A%2F%2Fs.rrweb.com%2F[REDACTED]');
    expect(redactor.redact(`https://s.rrweb.com:443/${shortToken}`)).toBe(
      'https://s.rrweb.com:443/[REDACTED]',
    );
    expect(
      redactor.redact(
        `https%3A%2F%2Fs.rrweb.com%3A443%2F${shortToken.replace('7', '%37')}`,
      ),
    ).toBe('https%3A%2F%2Fs.rrweb.com%3A443%2F[REDACTED]');
    expect(redactor.redact(`s.rrweb.com/foo s.rrweb.com/${shortToken}`)).toBe(
      's.rrweb.com/foo s.rrweb.com/[REDACTED]',
    );
    expect(
      redactor.redact(`[s.rrweb.com/foo](s.rrweb.com/${shortToken})`),
    ).toBe('[s.rrweb.com/foo](s.rrweb.com/[REDACTED])');
    expect(
      redactor.redact(`(s.rrweb.com/foo)(s.rrweb.com/${shortToken})`),
    ).toBe('(s.rrweb.com/foo)(s.rrweb.com/[REDACTED])');
    expect(redactor.redact(`_https://s.rrweb.com/${shortToken}_`)).toBe(
      '_https://s.rrweb.com/[REDACTED]_',
    );
    expect(
      redactor.redact(
        `Link%3A%20%3Chttps%3A%2F%2Fs.rrweb.com%2F${shortToken}%3E`,
      ),
    ).toBe('Link%3A%20%3Chttps%3A%2F%2Fs.rrweb.com%2F[REDACTED]%3E');
    expect(
      redactor.redact(
        `{"url":"https:\\/\\/api.rrweb.com\\/shares\\/${shortToken}"}`,
      ),
    ).not.toContain(shortToken);
    expect(redactor.redact(`https://s.rrweb.com./${shortToken}`)).toBe(
      'https://s.rrweb.com./[REDACTED]',
    );
    expect(redactor.redact('https://[::1]/OrganizationMembership')).toBe(
      'https://[::1]/OrganizationMembership',
    );
    // Ordinary paths can be 22 letters long too.
    expect(redactor.redact('GET /OrganizationMembership')).toBe(
      'GET /OrganizationMembership',
    );
    expect(redactor.redact('progress: /100%')).toBe('progress: /100%');
    expect(redactor.redact('format="/%s"')).toBe('format="/%s"');
    expect(redactor.redact('GET /search%ZZ')).toBe('GET /search%ZZ');
    expect(redactor.redact('ratio=(/50%)')).toBe('ratio=(/50%)');
    expect(redactor.redact('https://s.rrweb.com/favicon.ico')).toBe(
      'https://s.rrweb.com/favicon.ico',
    );
    expect(redactor.redact(`https://other.example.test/${shortToken}`)).toBe(
      `https://other.example.test/${shortToken}`,
    );
  });
});
