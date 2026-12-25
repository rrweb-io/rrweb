import { describe, expect, test } from 'vite-plus/test';

import type { CredentialLock } from './adapters/file-lock';
import { AuthError } from './errors';
import { createLoginService } from './login';
import type {
  AuthorizationAttempt,
  AuthorizationCodeResult,
  OAuthProtocolClient,
  OAuthUserInfo,
} from './oauth-client';
import type { OAuthCallbackSession } from './loopback-callback';
import type { CredentialStore, StoredOAuthGrant } from './types';

const ISSUER = new URL('https://issuer.example');
const CLIENT_ID = 'client_123';
const NOW_MS = Date.parse('2026-09-04T12:00:00.000Z');
const PRIOR_GRANT: StoredOAuthGrant = {
  version: 1,
  issuer: ISSUER.origin,
  clientId: CLIENT_ID,
  refreshToken: 'prior-refresh-token',
  tenantId: 'org_prior',
  userId: 'user_prior',
  grantedScopes: ['shareable_links:manage', 'user:org:read', 'offline_access'],
  updatedAt: '2026-09-03T12:00:00.000Z',
};

type HarnessOptions = {
  attemptError?: unknown;
  callbackError?: unknown;
  closeError?: unknown;
  exchangeError?: unknown;
  lockError?: unknown;
  lockAfterOperationError?: unknown;
  lockMode?: 'duplicate' | 'ignore' | 'skip' | 'swallow';
  oauthClientId?: string;
  oauthIssuer?: string;
  onAuthorizationUrlError?: unknown;
  beforeUserInfo?: () => void;
  replaceGate?: Promise<void>;
  replaceError?: unknown;
  rawResult?: unknown;
  result?: Partial<AuthorizationCodeResult>;
  userInfo?: Partial<OAuthUserInfo>;
  userInfoError?: unknown;
};

function createHarness(options: HarnessOptions = {}) {
  const events: string[] = [];
  let storedGrant: StoredOAuthGrant = PRIOR_GRANT;
  let replaceCalls = 0;
  let closeCalls = 0;
  let disposeCalls = 0;
  let exchangeCalls = 0;
  let userInfoCalls = 0;
  const redirectUri = new URL('http://127.0.0.1:43123/oauth/callback');
  const callbackUrl = new URL(
    `${redirectUri.href}?code=authorization-code-secret&state=state-secret`,
  );
  const attempt: AuthorizationAttempt = {
    authorizationUrl: new URL(
      'https://issuer.example/authorize?state=state-secret',
    ),
    redirectUri,
    expiresAtMs: NOW_MS + 5_000,
  };
  const result: unknown =
    options.rawResult ??
    ({
      accessToken: 'oat_access-secret',
      refreshToken: 'refresh-secret',
      tokenType: 'bearer',
      expiresAtMs: NOW_MS + 60_000,
      grantedScopes: [
        'shareable_links:manage',
        'user:org:read',
        'offline_access',
      ],
      authorizationScopes: ['shareable_links:manage'],
      ...options.result,
    } satisfies AuthorizationCodeResult);
  const userInfo: OAuthUserInfo = {
    userId: 'user_123',
    tenantId: 'org_123',
    ...options.userInfo,
  };

  const session: OAuthCallbackSession = {
    redirectUri,
    async waitForCallback() {
      events.push('callback');
      if (options.callbackError !== undefined) throw options.callbackError;
      return callbackUrl;
    },
    async close() {
      closeCalls += 1;
      events.push('close');
      if (options.closeError !== undefined) throw options.closeError;
    },
  };

  const oauth = Object.freeze({
    configuration: Object.freeze({
      issuer: options.oauthIssuer ?? ISSUER.origin,
      clientId: options.oauthClientId ?? CLIENT_ID,
    }),
    async createAuthorizationAttempt(input) {
      events.push('attempt');
      expect(input.redirectUri).toEqual(redirectUri);
      expect(input.expiresAtMs).toBe(NOW_MS + 5_000);
      if (options.attemptError !== undefined) throw options.attemptError;
      return attempt;
    },
    async exchangeAuthorizationCode(input) {
      events.push('exchange');
      exchangeCalls += 1;
      expect(input.callbackUrl).toBe(callbackUrl);
      expect(input.attempt).toBe(attempt);
      if (options.exchangeError !== undefined) throw options.exchangeError;
      return result as AuthorizationCodeResult;
    },
    disposeAuthorizationAttempt(disposedAttempt) {
      events.push('dispose');
      disposeCalls += 1;
      expect(disposedAttempt).toBe(attempt);
      disposedAttempt.authorizationUrl.search = '';
    },
    async fetchUserInfo(input) {
      events.push('userinfo');
      userInfoCalls += 1;
      options.beforeUserInfo?.();
      expect(input).toEqual({ accessToken: 'oat_access-secret' });
      if (options.userInfoError !== undefined) throw options.userInfoError;
      return userInfo;
    },
    async refresh() {
      throw new Error('refresh must not run during login');
    },
  } satisfies OAuthProtocolClient);

  const store: CredentialStore = {
    async read() {
      return { status: 'present', grant: storedGrant };
    },
    async replace(grant) {
      events.push('replace');
      replaceCalls += 1;
      if (options.replaceError !== undefined) throw options.replaceError;
      if (options.replaceGate !== undefined) await options.replaceGate;
      storedGrant = grant;
    },
    async delete() {
      throw new Error('delete must not run during login');
    },
  };

  const lock: CredentialLock = {
    async runExclusive(operation) {
      events.push('lock');
      if (options.lockError !== undefined) throw options.lockError;
      if (options.lockMode === 'skip') return undefined as never;
      if (options.lockMode === 'ignore') {
        void operation().catch(() => undefined);
        return undefined as never;
      }
      if (options.lockMode === 'swallow') {
        await operation().catch(() => undefined);
        return undefined as never;
      }
      const result = await operation();
      if (options.lockMode === 'duplicate') await operation();
      if (options.lockAfterOperationError !== undefined) {
        throw options.lockAfterOperationError;
      }
      return result;
    },
  };

  const service = createLoginService({
    issuer: ISSUER,
    clientId: CLIENT_ID,
    oauth,
    store,
    lock,
    listen: async (input) => {
      events.push('listen');
      expect(input.callbackPath).toBe('/oauth/callback');
      expect(input.expiresAtMs).toBe(NOW_MS + 5_000);
      expect(input.now).toBeDefined();
      expect(input.redactor).toBeDefined();
      return session;
    },
    now: () => NOW_MS,
  });

  return {
    attempt,
    callbackUrl,
    events,
    get closeCalls() {
      return closeCalls;
    },
    get disposeCalls() {
      return disposeCalls;
    },
    get exchangeCalls() {
      return exchangeCalls;
    },
    get replaceCalls() {
      return replaceCalls;
    },
    get storedGrant() {
      return storedGrant;
    },
    get userInfoCalls() {
      return userInfoCalls;
    },
    service,
  };
}

describe('OAuth login transaction', () => {
  test('stores a verified grant only inside the credential lock and closes the listener', async () => {
    const harness = createHarness();
    const seenUrls: string[] = [];

    const grant = await harness.service.login({
      timeoutMs: 5_000,
      async onAuthorizationUrl(url) {
        harness.events.push('authorization-url');
        seenUrls.push(url.href);
      },
    });

    expect(seenUrls).toEqual([
      'https://issuer.example/authorize?state=state-secret',
    ]);
    expect(grant).toEqual({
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
      updatedAt: '2026-09-04T12:00:00.000Z',
    });
    expect(harness.storedGrant).toEqual(grant);
    expect(harness.events).toEqual([
      'listen',
      'attempt',
      'authorization-url',
      'callback',
      'exchange',
      'userinfo',
      'lock',
      'replace',
      'dispose',
      'close',
    ]);
    expect(harness.closeCalls).toBe(1);
    expect(harness.disposeCalls).toBe(1);
    expect(harness.attempt.authorizationUrl.search).toBe('');
    expect(harness.callbackUrl.search).toBe('');
  });

  test.each([
    [
      'authorization URL delivery',
      { onAuthorizationUrlError: new Error('url failure') },
    ],
    ['callback wait', { callbackError: new Error('callback failure') }],
  ] satisfies ReadonlyArray<readonly [string, HarnessOptions]>)(
    'disposes the one-shot attempt without exchanging after %s failure',
    async (_label, options) => {
      const harnessOptions: HarnessOptions = options;
      const harness = createHarness(harnessOptions);

      await expect(
        harness.service.login({
          timeoutMs: 5_000,
          async onAuthorizationUrl() {
            if (harnessOptions.onAuthorizationUrlError !== undefined) {
              throw harnessOptions.onAuthorizationUrlError;
            }
          },
        }),
      ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
      expect(harness.disposeCalls).toBe(1);
      expect(harness.exchangeCalls).toBe(0);
      expect(harness.attempt.authorizationUrl.search).toBe('');
      expect(harness.closeCalls).toBe(1);
    },
  );

  test('rejects OAuth protocol metadata accessors without invoking them', () => {
    let configurationReads = 0;
    const oauth = Object.freeze({
      get configuration() {
        configurationReads += 1;
        return Object.freeze({ issuer: ISSUER.origin, clientId: CLIENT_ID });
      },
      async createAuthorizationAttempt() {
        throw new Error('must not run');
      },
      disposeAuthorizationAttempt() {},
      async exchangeAuthorizationCode() {
        throw new Error('must not run');
      },
      async fetchUserInfo() {
        throw new Error('must not run');
      },
      async refresh() {
        throw new Error('must not run');
      },
    }) as OAuthProtocolClient;

    expect(() =>
      createLoginService({
        issuer: ISSUER,
        clientId: CLIENT_ID,
        oauth,
        store: {} as CredentialStore,
        lock: {} as CredentialLock,
        listen: async () => {
          throw new Error('must not listen');
        },
        now: () => NOW_MS,
      }),
    ).toThrow(expect.objectContaining({ code: 'AUTH_CONFIGURATION_INVALID' }));
    expect(configurationReads).toBe(0);
  });

  test.each([
    ['consent denial', { exchangeError: new Error('access_denied secret') }],
    [
      'authorization-attempt failure',
      { attemptError: new Error('attempt secret') },
    ],
    ['callback timeout', { callbackError: new Error('timeout secret') }],
    ['malformed callback', { callbackError: new Error('malformed secret') }],
    ['duplicate callback', { callbackError: new Error('duplicate secret') }],
    ['token exchange failure', { exchangeError: new Error('token secret') }],
    [
      'authorization URL delivery failure',
      { onAuthorizationUrlError: new Error('browser secret') },
    ],
    ['UserInfo failure', { userInfoError: new Error('userinfo secret') }],
    ['credential lock failure', { lockError: new Error('lock secret') }],
    ['credential write failure', { replaceError: new Error('write secret') }],
  ] satisfies ReadonlyArray<readonly [string, HarnessOptions]>)(
    'preserves the prior grant and closes the listener after %s',
    async (_label, options) => {
      const harnessOptions: HarnessOptions = options;
      const harness = createHarness(harnessOptions);

      await expect(
        harness.service.login({
          timeoutMs: 5_000,
          async onAuthorizationUrl() {
            if (harnessOptions.onAuthorizationUrlError !== undefined) {
              throw harnessOptions.onAuthorizationUrlError;
            }
          },
        }),
      ).rejects.toMatchObject({
        code: 'AUTH_LOGIN_FAILED',
        message: 'OAuth login failed.',
      });
      expect(harness.storedGrant).toEqual(PRIOR_GRANT);
      expect(harness.closeCalls).toBe(1);
    },
  );

  test('does not mutate storage when lock acquisition fails', async () => {
    const harness = createHarness({ lockError: new Error('unavailable') });

    await expect(
      harness.service.login({
        timeoutMs: 5_000,
        async onAuthorizationUrl() {},
      }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
    expect(harness.replaceCalls).toBe(0);
  });

  test('does not claim success when lock verification fails after the replacement callback committed', async () => {
    const harness = createHarness({
      lockAfterOperationError: new AuthError({
        code: 'AUTH_CREDENTIAL_STORE_UNAVAILABLE',
      }),
    });

    await expect(
      harness.service.login({
        timeoutMs: 5_000,
        async onAuthorizationUrl() {},
      }),
    ).rejects.toMatchObject({ code: 'AUTH_CREDENTIAL_STORE_UNAVAILABLE' });
    expect(harness.replaceCalls).toBe(1);
    expect(harness.storedGrant).toMatchObject({
      refreshToken: 'refresh-secret',
      tenantId: 'org_123',
      userId: 'user_123',
    });
    expect(harness.closeCalls).toBe(1);
  });

  test('does not claim success when listener cleanup fails after replacement', async () => {
    const harness = createHarness({ closeError: new Error('close failed') });

    await expect(
      harness.service.login({
        timeoutMs: 5_000,
        async onAuthorizationUrl() {},
      }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
    expect(harness.replaceCalls).toBe(1);
    expect(harness.storedGrant).toMatchObject({
      refreshToken: 'refresh-secret',
    });
    expect(harness.closeCalls).toBe(1);
  });

  test.each([
    'shareable_links:manage',
    'user:org:read',
    'offline_access',
  ] as const)('rejects a grant missing %s', async (missingScope) => {
    const harness = createHarness({
      result: {
        grantedScopes: [
          'shareable_links:manage',
          'user:org:read',
          'offline_access',
        ].filter(
          (scope) => scope !== missingScope,
        ) as AuthorizationCodeResult['grantedScopes'],
      },
    });

    await expect(
      harness.service.login({
        timeoutMs: 5_000,
        async onAuthorizationUrl() {},
      }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
    expect(harness.storedGrant).toEqual(PRIOR_GRANT);
    expect(harness.closeCalls).toBe(1);
  });

  test.each([
    [
      'duplicate grant scope',
      [
        'shareable_links:manage',
        'user:org:read',
        'offline_access',
        'offline_access',
      ],
      ['shareable_links:manage'],
    ],
    [
      'unknown grant scope',
      [
        'shareable_links:manage',
        'user:org:read',
        'offline_access',
        'unknown:scope',
      ],
      ['shareable_links:manage'],
    ],
    [
      'duplicate authorization scope',
      ['shareable_links:manage', 'user:org:read', 'offline_access'],
      ['shareable_links:manage', 'shareable_links:manage'],
    ],
    [
      'unknown authorization scope',
      ['shareable_links:manage', 'user:org:read', 'offline_access'],
      ['shareable_links:manage', 'unknown:scope'],
    ],
  ])('rejects %s', async (_label, grantedScopes, authorizationScopes) => {
    const harness = createHarness({
      result: {
        grantedScopes:
          grantedScopes as AuthorizationCodeResult['grantedScopes'],
        authorizationScopes:
          authorizationScopes as AuthorizationCodeResult['authorizationScopes'],
      },
    });

    await expect(
      harness.service.login({
        timeoutMs: 5_000,
        async onAuthorizationUrl() {},
      }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
    expect(harness.replaceCalls).toBe(0);
  });

  test('rejects sparse scope arrays', async () => {
    const sparseGranted = new Array(3);
    sparseGranted[0] = 'shareable_links:manage';
    sparseGranted[2] = 'offline_access';
    const sparseAuthorization = new Array(
      1,
    ) as AuthorizationCodeResult['authorizationScopes'];

    for (const result of [
      { grantedScopes: sparseGranted },
      { authorizationScopes: sparseAuthorization },
    ]) {
      const harness = createHarness({ result });
      await expect(
        harness.service.login({
          timeoutMs: 5_000,
          async onAuthorizationUrl() {},
        }),
      ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
      expect(harness.replaceCalls).toBe(0);
    }
  });

  test('rejects scope-array accessors without invoking them', async () => {
    let scopeReads = 0;
    const grantedScopes = [
      'shareable_links:manage',
      'user:org:read',
      'offline_access',
    ];
    Object.defineProperty(grantedScopes, '1', {
      configurable: true,
      enumerable: true,
      get() {
        scopeReads += 1;
        return 'user:org:read';
      },
    });
    const harness = createHarness({
      result: {
        grantedScopes:
          grantedScopes as AuthorizationCodeResult['grantedScopes'],
      },
    });

    await expect(
      harness.service.login({
        timeoutMs: 5_000,
        async onAuthorizationUrl() {},
      }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
    expect(scopeReads).toBe(0);
    expect(harness.userInfoCalls).toBe(0);
  });

  test('uses an isolated access-token snapshot for UserInfo', async () => {
    const rawResult = {
      accessToken: 'oat_access-secret',
      refreshToken: 'refresh-secret',
      tokenType: 'bearer',
      expiresAtMs: NOW_MS + 60_000,
      grantedScopes: [
        'shareable_links:manage',
        'user:org:read',
        'offline_access',
      ],
      authorizationScopes: ['shareable_links:manage'],
    };
    const harness = createHarness({
      rawResult,
      beforeUserInfo() {
        rawResult.accessToken = 'oat_changed-secret';
      },
    });

    await expect(
      harness.service.login({
        timeoutMs: 5_000,
        async onAuthorizationUrl() {},
      }),
    ).resolves.toMatchObject({ refreshToken: 'refresh-secret' });
    expect(rawResult.accessToken).toBe('oat_changed-secret');
  });

  test('rejects an explicitly undefined optional expiry', async () => {
    const harness = createHarness({ result: { expiresAtMs: undefined } });

    await expect(
      harness.service.login({
        timeoutMs: 5_000,
        async onAuthorizationUrl() {},
      }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
    expect(harness.userInfoCalls).toBe(0);
  });

  test.each([
    ['extra property', { unexpected: 'secret' }],
    ['null prototype', Object.create(null) as Record<string, unknown>],
  ])(
    'rejects a non-exact authorization result with %s',
    async (_label, extra) => {
      const rawResult = Object.assign(extra, {
        accessToken: 'oat_access-secret',
        refreshToken: 'refresh-secret',
        tokenType: 'bearer',
        expiresAtMs: NOW_MS + 60_000,
        grantedScopes: [
          'shareable_links:manage',
          'user:org:read',
          'offline_access',
        ],
        authorizationScopes: ['shareable_links:manage'],
      });
      const harness = createHarness({ rawResult });

      await expect(
        harness.service.login({
          timeoutMs: 5_000,
          async onAuthorizationUrl() {},
        }),
      ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
      expect(harness.userInfoCalls).toBe(0);
      expect(harness.replaceCalls).toBe(0);
    },
  );

  test('rejects authorization result accessors without invoking them', async () => {
    let accessTokenReads = 0;
    const rawResult = {
      get accessToken() {
        accessTokenReads += 1;
        return 'oat_access-secret';
      },
      refreshToken: 'refresh-secret',
      tokenType: 'bearer',
      expiresAtMs: NOW_MS + 60_000,
      grantedScopes: [
        'shareable_links:manage',
        'user:org:read',
        'offline_access',
      ],
      authorizationScopes: ['shareable_links:manage'],
    };
    const harness = createHarness({ rawResult });

    await expect(
      harness.service.login({
        timeoutMs: 5_000,
        async onAuthorizationUrl() {},
      }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
    expect(accessTokenReads).toBe(0);
    expect(harness.userInfoCalls).toBe(0);
  });

  test('rejects hostile authorization result reflection without leaking', async () => {
    const harness = createHarness({
      rawResult: new Proxy(
        {},
        {
          ownKeys() {
            throw new Error('result-reflection-secret');
          },
        },
      ),
    });

    await expect(
      harness.service.login({
        timeoutMs: 5_000,
        async onAuthorizationUrl() {},
      }),
    ).rejects.toMatchObject({
      code: 'AUTH_LOGIN_FAILED',
      message: 'OAuth login failed.',
    });
  });

  test.each([
    ['initial refresh token', { result: { refreshToken: undefined } }],
    ['access authorization', { result: { authorizationScopes: [] as const } }],
    ['organization', { userInfo: { tenantId: '' } }],
    ['UserInfo subject', { userInfo: { userId: '' } }],
  ] satisfies ReadonlyArray<readonly [string, HarnessOptions]>)(
    'rejects a response missing %s without replacing the prior grant',
    async (_label, options) => {
      const harness = createHarness(options);

      await expect(
        harness.service.login({
          timeoutMs: 5_000,
          async onAuthorizationUrl() {},
        }),
      ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
      expect(harness.storedGrant).toEqual(PRIOR_GRANT);
      expect(harness.closeCalls).toBe(1);
    },
  );

  test('rejects invalid trusted issuer and client configuration before listening', () => {
    const base = createHarness();
    const neverListen = async (): Promise<OAuthCallbackSession> => {
      throw new Error('must not listen');
    };
    const common = {
      oauth: {} as OAuthProtocolClient,
      store: {} as CredentialStore,
      lock: {} as CredentialLock,
      listen: neverListen,
      now: () => NOW_MS,
    };

    expect(() =>
      createLoginService({
        ...common,
        issuer: new URL('https://issuer.example/not-an-origin'),
        clientId: CLIENT_ID,
      }),
    ).toThrow(expect.objectContaining({ code: 'AUTH_CONFIGURATION_INVALID' }));
    expect(() =>
      createLoginService({
        ...common,
        issuer: ISSUER,
        clientId: '   ',
      }),
    ).toThrow(expect.objectContaining({ code: 'AUTH_CONFIGURATION_INVALID' }));
    expect(base.events).toEqual([]);
  });

  test.each([
    ['issuer', { oauthIssuer: 'https://other-issuer.example' }],
    ['client', { oauthClientId: 'other_client' }],
  ] satisfies ReadonlyArray<readonly [string, HarnessOptions]>)(
    'rejects OAuth protocol %s metadata that differs from trusted configuration',
    (_label, options) => {
      expect(() => createHarness(options)).toThrow(
        expect.objectContaining({ code: 'AUTH_CONFIGURATION_INVALID' }),
      );
    },
  );

  test.each(['skip', 'duplicate'] as const)(
    'rejects a lock implementation that invokes the replacement callback %s',
    async (lockMode) => {
      const harness = createHarness({ lockMode });

      await expect(
        harness.service.login({
          timeoutMs: 5_000,
          async onAuthorizationUrl() {},
        }),
      ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
      expect(harness.replaceCalls).toBe(lockMode === 'skip' ? 0 : 1);
      expect(harness.closeCalls).toBe(1);
    },
  );

  test('rejects when the lock returns before its replacement callback settles', async () => {
    let releaseReplace!: () => void;
    const replaceGate = new Promise<void>((resolve) => {
      releaseReplace = resolve;
    });
    const harness = createHarness({ lockMode: 'ignore', replaceGate });

    await expect(
      harness.service.login({
        timeoutMs: 5_000,
        async onAuthorizationUrl() {},
      }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
    expect(harness.replaceCalls).toBe(1);
    expect(harness.storedGrant).toEqual(PRIOR_GRANT);
    releaseReplace();
    await replaceGate;
    await new Promise((resolve) => setImmediate(resolve));
    expect(harness.storedGrant).toMatchObject({
      refreshToken: 'refresh-secret',
    });
  });

  test('rejects when the lock swallows a failed replacement callback', async () => {
    const harness = createHarness({
      lockMode: 'swallow',
      replaceError: new Error('write failed'),
    });

    await expect(
      harness.service.login({
        timeoutMs: 5_000,
        async onAuthorizationUrl() {},
      }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
    expect(harness.replaceCalls).toBe(1);
    expect(harness.storedGrant).toEqual(PRIOR_GRANT);
  });

  test('rewraps credential errors without retaining caller context', async () => {
    const dependencyError = new AuthError({
      code: 'AUTH_CREDENTIAL_STORE_WRITE_FAILED',
      context: { token: 'refresh-secret-must-not-leak' },
    });
    const harness = createHarness({ replaceError: dependencyError });

    const failure = await harness.service
      .login({
        timeoutMs: 5_000,
        async onAuthorizationUrl() {},
      })
      .catch((error: unknown) => error);

    expect(failure).toMatchObject({
      code: 'AUTH_CREDENTIAL_STORE_WRITE_FAILED',
      context: {},
      message: 'The credential store could not be updated.',
    });
    expect(failure).not.toBe(dependencyError);
  });

  test('normalizes hostile dependency configuration without exposing thrown text', () => {
    const input = {
      issuer: ISSUER,
      clientId: CLIENT_ID,
      get oauth(): OAuthProtocolClient {
        throw new Error('constructor-secret-must-not-leak');
      },
      store: {} as CredentialStore,
      lock: {} as CredentialLock,
      listen: async () => {
        throw new Error('must not listen');
      },
      now: () => NOW_MS,
    };

    expect(() => createLoginService(input)).toThrow(
      expect.objectContaining({
        code: 'AUTH_CONFIGURATION_INVALID',
        message: 'Authentication configuration is invalid.',
      }),
    );
  });
});
