import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { gzipSync } from 'node:zlib';

import { ResponseBodyError } from 'openid-client';
import { afterEach, describe, expect, test } from 'vite-plus/test';

import { isTrustedInvalidGrantFailure } from './internal/refresh-failure';
import { createSecretRedactor } from './redaction';
import { createCredentialProvider } from './credential-provider';
import {
  createOAuthProtocolClient,
  type OAuthProtocolClient,
} from './oauth-client';

type FixtureOptions = {
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  tokenEndpointPath?: string;
  userInfoEndpoint?: string;
  userInfoEndpointPath?: string;
  discoveryDelayMs?: number;
  tokenDelayMs?: number;
  userInfoDelayMs?: number;
  discoveryBodyMode?: BodyMode;
  tokenBodyMode?: BodyMode;
  userInfoBodyMode?: BodyMode;
  tokenResponse?: unknown;
  refreshResponse?: unknown;
  refreshStatus?: number;
  userInfoResponse?: unknown;
};

type BodyMode = 'compressed-oversized' | 'exact-limit' | 'oversized' | 'slow';

type Fixture = {
  issuer: URL;
  requests: Array<{
    body: string;
    method: string;
    url: URL;
    userAgent: string | undefined;
  }>;
  close(): Promise<void>;
};

const servers: Server[] = [];
const EXPECTED_RESPONSE_BODY_LIMIT_BYTES = 64 * 1024;

const closeServer = async (server: Server): Promise<void> => {
  if (!server.listening) return;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
};

afterEach(async () => {
  await Promise.all(servers.splice(0).map(closeServer));
});

const startFixture = async (options: FixtureOptions = {}): Promise<Fixture> => {
  const requests: Fixture['requests'] = [];
  let issuer!: URL;
  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', issuer);
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({
        body,
        method: request.method ?? 'GET',
        url,
        userAgent: request.headers['user-agent'],
      });

      const json = async (
        status: number,
        value: unknown,
        mode?: BodyMode,
      ): Promise<void> => {
        response.writeHead(status, {
          ...(mode === 'compressed-oversized'
            ? { 'content-encoding': 'gzip' }
            : {}),
          'content-type': 'application/json',
        });
        const body = Buffer.from(JSON.stringify(value));
        if (mode === 'compressed-oversized') {
          response.end(
            gzipSync(
              Buffer.concat([
                body,
                Buffer.alloc(
                  EXPECTED_RESPONSE_BODY_LIMIT_BYTES + 1 - body.byteLength,
                  ' ',
                ),
              ]),
            ),
          );
          return;
        }
        if (mode === 'slow') {
          response.write(body.subarray(0, 1));
          await new Promise((resolve) => setTimeout(resolve, 750));
          response.end(body.subarray(1));
          return;
        }
        const targetLength =
          mode === 'exact-limit'
            ? EXPECTED_RESPONSE_BODY_LIMIT_BYTES
            : mode === 'oversized'
            ? EXPECTED_RESPONSE_BODY_LIMIT_BYTES + 1
            : body.byteLength;
        response.write(body);
        let remaining = targetLength - body.byteLength;
        while (remaining > 0) {
          const chunkLength = Math.min(1_024, remaining);
          response.write(Buffer.alloc(chunkLength, ' '));
          remaining -= chunkLength;
        }
        response.end();
      };

      if (url.pathname === '/.well-known/openid-configuration') {
        if (options.discoveryDelayMs) {
          await new Promise((resolve) =>
            setTimeout(resolve, options.discoveryDelayMs),
          );
        }
        await json(
          200,
          {
            issuer: issuer.href,
            authorization_endpoint:
              options.authorizationEndpoint ??
              new URL('/authorize', issuer).href,
            token_endpoint:
              options.tokenEndpoint ??
              new URL(options.tokenEndpointPath ?? '/token', issuer).href,
            userinfo_endpoint:
              options.userInfoEndpoint ??
              new URL(options.userInfoEndpointPath ?? '/userinfo', issuer).href,
            response_types_supported: ['code'],
            code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['none'],
          },
          options.discoveryBodyMode,
        );
        return;
      }

      if (url.pathname === '/token-redirect') {
        response.writeHead(302, { location: new URL('/token', issuer).href });
        response.end();
        return;
      }

      if (url.pathname === '/token') {
        if (options.tokenDelayMs) {
          await new Promise((resolve) =>
            setTimeout(resolve, options.tokenDelayMs),
          );
        }
        const form = new URLSearchParams(body);
        if (form.get('grant_type') === 'refresh_token') {
          await json(
            options.refreshStatus ?? 200,
            options.refreshResponse ?? {
              access_token: 'oat_refreshed-secret',
              token_type: 'Bearer',
              scope: 'shareable_links:manage',
            },
            options.tokenBodyMode,
          );
          return;
        }
        await json(
          200,
          Object.hasOwn(options, 'tokenResponse')
            ? options.tokenResponse
            : {
                access_token: 'oat_access-secret',
                refresh_token: 'refresh-secret',
                token_type: 'Bearer',
                expires_in: 300,
                scope:
                  'shareable_links:manage user:org:read offline_access unknown:scope',
              },
          options.tokenBodyMode,
        );
        return;
      }

      if (url.pathname === '/userinfo-redirect') {
        response.writeHead(302, {
          location: new URL('/userinfo', issuer).href,
        });
        response.end();
        return;
      }

      if (url.pathname === '/userinfo') {
        if (options.userInfoDelayMs) {
          await new Promise((resolve) =>
            setTimeout(resolve, options.userInfoDelayMs),
          );
        }
        await json(
          200,
          options.userInfoResponse ?? { sub: 'user_123', org_id: 'org_123' },
          options.userInfoBodyMode,
        );
        return;
      }

      await json(404, { error: 'not_found' });
    })().catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fixture bind');
  issuer = new URL(`http://127.0.0.1:${address.port}`);
  return { issuer, requests, close: () => closeServer(server) };
};

const createClient = async (
  fixture: Fixture,
  options: { operationTimeoutMs?: number } = {},
): Promise<OAuthProtocolClient> =>
  createOAuthProtocolClient({
    issuer: fixture.issuer,
    clientId: 'client_123',
    operationTimeoutMs: options.operationTimeoutMs ?? 1_000,
    redactor: createSecretRedactor(),
    now: () => 1_000_000,
    testOnlyAllowInsecureHttp: true,
  });

describe('OAuth protocol client', () => {
  test('normalizes hostile public input access without leaking thrown text', async () => {
    await expect(
      createOAuthProtocolClient(undefined as never),
    ).rejects.toMatchObject({
      code: 'AUTH_CONFIGURATION_INVALID',
      message: 'Authentication configuration is invalid.',
    });

    const fixture = await startFixture();
    const client = await createClient(fixture);
    const hostile = Object.defineProperty({}, 'refreshToken', {
      get() {
        throw new Error('refresh-secret-must-not-leak');
      },
    });
    await expect(
      client.refresh(hostile as { refreshToken: string }),
    ).rejects.toMatchObject({
      code: 'AUTH_REFRESH_FAILED',
      message: 'The OAuth grant could not be refreshed.',
    });
  });

  test('sends the supplied user agent on every request', async () => {
    const fixture = await startFixture();
    const client = await createOAuthProtocolClient({
      issuer: fixture.issuer,
      clientId: 'client_123',
      operationTimeoutMs: 5_000,
      redactor: createSecretRedactor(),
      userAgent: 'rrweb-cli/9.9.9',
      testOnlyAllowInsecureHttp: true,
    });
    await client.refresh({ refreshToken: 'refresh-secret' });
    await client.fetchUserInfo({ accessToken: 'oat_access-secret' });

    expect(
      fixture.requests.map(({ url, userAgent }) => [url.pathname, userAgent]),
    ).toEqual([
      [expect.stringContaining('/.well-known/'), 'rrweb-cli/9.9.9'],
      ['/token', 'rrweb-cli/9.9.9'],
      ['/userinfo', 'rrweb-cli/9.9.9'],
    ]);
  });

  test('discovers endpoints, creates cryptographic PKCE S256 and reuses the exact redirect URI', async () => {
    const fixture = await startFixture();
    const client = await createClient(fixture);
    const redirectUri = new URL('http://127.0.0.1:43123/oauth/callback');

    expect(client.configuration).toEqual({
      issuer: fixture.issuer.origin,
      clientId: 'client_123',
    });
    expect(Object.isFrozen(client.configuration)).toBe(true);
    expect(Object.isFrozen(client)).toBe(true);

    const first = await client.createAuthorizationAttempt({
      redirectUri,
      expiresAtMs: 1_010_000,
    });
    const second = await client.createAuthorizationAttempt({
      redirectUri,
      expiresAtMs: 1_010_000,
    });

    expect(first.authorizationUrl.origin).toBe(fixture.issuer.origin);
    expect(first.authorizationUrl.pathname).toBe('/authorize');
    expect(first.authorizationUrl.searchParams.get('redirect_uri')).toBe(
      redirectUri.href,
    );
    expect(first.authorizationUrl.searchParams.get('response_type')).toBe(
      'code',
    );
    expect(first.authorizationUrl.searchParams.get('scope')).toBe(
      'shareable_links:manage user:org:read offline_access',
    );
    expect(first.authorizationUrl.searchParams.has('openid')).toBe(false);
    expect(
      first.authorizationUrl.searchParams.get('code_challenge_method'),
    ).toBe('S256');
    expect(first.authorizationUrl.searchParams.get('state')).not.toBe(
      second.authorizationUrl.searchParams.get('state'),
    );
    expect(first.authorizationUrl.searchParams.get('code_challenge')).not.toBe(
      second.authorizationUrl.searchParams.get('code_challenge'),
    );
    const firstChallenge =
      first.authorizationUrl.searchParams.get('code_challenge');

    const callbackUrl = new URL(redirectUri);
    callbackUrl.searchParams.set('code', 'authorization-code-secret');
    callbackUrl.searchParams.set(
      'state',
      first.authorizationUrl.searchParams.get('state')!,
    );
    const result = await client.exchangeAuthorizationCode({
      callbackUrl,
      attempt: first,
    });
    const tokenRequest = fixture.requests.find(
      (request) => request.url.pathname === '/token',
    );
    expect(tokenRequest?.body).toContain(
      `redirect_uri=${encodeURIComponent(redirectUri.href)}`,
    );
    const form = new URLSearchParams(tokenRequest?.body);
    const verifier = form.get('code_verifier');
    expect(verifier).toBeTruthy();
    expect(createHash('sha256').update(verifier!).digest('base64url')).toBe(
      firstChallenge,
    );
    expect(result).toEqual({
      accessToken: 'oat_access-secret',
      refreshToken: 'refresh-secret',
      tokenType: 'bearer',
      expiresAtMs: 1_300_000,
      grantedScopes: [
        'shareable_links:manage',
        'user:org:read',
        'offline_access',
      ],
      authorizationScopes: ['shareable_links:manage'],
    });
    expect(callbackUrl.search).toBe('');
    expect(first.authorizationUrl.search).toBe('');
  });

  test('disposes an authorization attempt synchronously and idempotently before exchange', async () => {
    const fixture = await startFixture();
    const client = await createClient(fixture);
    const redirectUri = new URL('http://127.0.0.1:43123/oauth/callback');
    const attempt = await client.createAuthorizationAttempt({
      redirectUri,
      expiresAtMs: 1_010_000,
    });
    const callbackUrl = new URL(redirectUri);
    callbackUrl.searchParams.set('code', 'authorization-code-secret');
    callbackUrl.searchParams.set(
      'state',
      attempt.authorizationUrl.searchParams.get('state')!,
    );

    client.disposeAuthorizationAttempt(attempt);
    client.disposeAuthorizationAttempt(attempt);

    expect(attempt.authorizationUrl.search).toBe('');
    await expect(
      client.exchangeAuthorizationCode({ callbackUrl, attempt }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
    expect(
      fixture.requests.filter((request) => request.url.pathname === '/token'),
    ).toHaveLength(0);
  });

  test('returns an initial response without a refresh token as non-persistent', async () => {
    const fixture = await startFixture({
      tokenResponse: {
        access_token: 'oat_access-secret',
        token_type: 'bearer',
        scope: 'shareable_links:manage',
      },
    });
    const client = await createClient(fixture);
    const redirectUri = new URL('http://127.0.0.1:43123/oauth/callback');
    const attempt = await client.createAuthorizationAttempt({
      redirectUri,
      expiresAtMs: 1_010_000,
    });
    const callbackUrl = new URL(redirectUri);
    callbackUrl.searchParams.set('code', 'authorization-code-secret');
    callbackUrl.searchParams.set(
      'state',
      attempt.authorizationUrl.searchParams.get('state')!,
    );

    const result = await client.exchangeAuthorizationCode({
      callbackUrl,
      attempt,
    });

    expect(result.refreshToken).toBeUndefined();
  });

  test('inherits the exact requested scopes when the initial response omits scope', async () => {
    const fixture = await startFixture({
      tokenResponse: {
        access_token: 'oat_access-secret',
        refresh_token: 'refresh-secret',
        token_type: 'Bearer',
      },
    });
    const client = await createClient(fixture);
    const redirectUri = new URL('http://127.0.0.1:43123/oauth/callback');
    const attempt = await client.createAuthorizationAttempt({
      redirectUri,
      expiresAtMs: 1_010_000,
    });
    const callbackUrl = new URL(redirectUri);
    callbackUrl.searchParams.set('code', 'authorization-code-secret');
    callbackUrl.searchParams.set(
      'state',
      attempt.authorizationUrl.searchParams.get('state')!,
    );

    await expect(
      client.exchangeAuthorizationCode({ callbackUrl, attempt }),
    ).resolves.toMatchObject({
      grantedScopes: [
        'shareable_links:manage',
        'user:org:read',
        'offline_access',
      ],
      authorizationScopes: ['shareable_links:manage'],
    });
  });

  test('retains the caller refresh token when the server does not rotate it', async () => {
    const fixture = await startFixture();
    const client = await createClient(fixture);

    const result = await client.refresh({ refreshToken: 'refresh-secret' });

    expect(result).toEqual({
      accessToken: 'oat_refreshed-secret',
      refreshToken: 'refresh-secret',
      tokenType: 'bearer',
      authorizationScopes: ['shareable_links:manage'],
    });
  });

  test('distinguishes a trusted invalid_grant refresh response', async () => {
    const fixture = await startFixture({
      refreshResponse: {
        error: 'invalid_grant',
        error_description: 'revoked-secret',
      },
      refreshStatus: 400,
    });
    const client = await createClient(fixture);

    let failure: unknown;
    try {
      await client.refresh({ refreshToken: 'refresh-secret' });
    } catch (error) {
      failure = error;
    }
    expect(failure).toEqual(
      expect.objectContaining({
        code: 'AUTH_REFRESH_INVALID_GRANT',
        message: 'The OAuth grant is no longer valid.',
        context: {},
      }),
    );
    expect(isTrustedInvalidGrantFailure(failure, client)).toBe(true);
  });

  test('does not replay genuine invalid_grant provenance across OAuth clients or wrappers', async () => {
    const revokedFixture = await startFixture({
      refreshResponse: { error: 'invalid_grant' },
      refreshStatus: 400,
    });
    const revokedClient = await createClient(revokedFixture);
    let capturedFailure: unknown;
    try {
      await revokedClient.refresh({ refreshToken: 'refresh-captured' });
    } catch (error) {
      capturedFailure = error;
    }
    expect(isTrustedInvalidGrantFailure(capturedFailure, revokedClient)).toBe(
      true,
    );

    const createProvider = (oauth: OAuthProtocolClient) =>
      createCredentialProvider({
        issuer: new URL(oauth.configuration.issuer),
        clientId: oauth.configuration.clientId,
        store: {
          async read() {
            return {
              status: 'present' as const,
              grant: {
                version: 1 as const,
                issuer: oauth.configuration.issuer,
                clientId: oauth.configuration.clientId,
                refreshToken: 'refresh-stored',
                tenantId: 'org_123',
                userId: 'user_123',
                grantedScopes: [
                  'shareable_links:manage' as const,
                  'user:org:read' as const,
                  'offline_access' as const,
                ],
                updatedAt: new Date(1_000_000).toISOString(),
              },
            };
          },
          async replace() {},
          async delete() {
            return 'deleted' as const;
          },
        },
        lock: {
          async runExclusive(operation) {
            return operation();
          },
        },
        oauth,
        allowedApiOrigins: ['https://api.rrweb.com'],
        now: () => 1_000_000,
        refreshBeforeExpiryMs: 5_000,
      });

    await expect(
      createProvider(revokedClient).resolve({
        apiOrigin: 'https://api.rrweb.com',
      }),
    ).rejects.toEqual(
      expect.objectContaining({ code: 'AUTH_REFRESH_INVALID_GRANT' }),
    );

    const otherFixture = await startFixture();
    const otherClient = await createClient(otherFixture);
    const replayingWrapper = Object.freeze({
      ...otherClient,
      async refresh() {
        throw capturedFailure;
      },
    });
    expect(isTrustedInvalidGrantFailure(capturedFailure, otherClient)).toBe(
      false,
    );
    await expect(
      createProvider(replayingWrapper).resolve({
        apiOrigin: 'https://api.rrweb.com',
      }),
    ).rejects.toEqual(expect.objectContaining({ code: 'AUTH_REFRESH_FAILED' }));
  });

  test('keeps non-invalid_grant OAuth responses generic', async () => {
    const fixture = await startFixture({
      refreshResponse: {
        error: 'temporarily_unavailable',
        error_description: 'upstream-secret',
      },
      refreshStatus: 400,
    });
    const client = await createClient(fixture);
    const result = client.refresh({ refreshToken: 'refresh-secret' });

    await expect(result).rejects.toEqual(
      expect.objectContaining({ code: 'AUTH_REFRESH_FAILED' }),
    );
    await expect(result).rejects.not.toThrow(/upstream-secret/);
  });

  test('does not mistake caller-thrown invalid_grant lookalikes for protocol errors', async () => {
    const fixture = await startFixture();
    const client = await createClient(fixture);
    const lookalike = Object.defineProperty({}, 'refreshToken', {
      get() {
        throw {
          name: 'ResponseBodyError',
          error: 'invalid_grant',
          message: 'malicious-lookalike-secret',
        };
      },
    });
    const result = client.refresh(lookalike as { refreshToken: string });
    await expect(result).rejects.toEqual(
      expect.objectContaining({ code: 'AUTH_REFRESH_FAILED' }),
    );
    await expect(result).rejects.not.toThrow(/malicious-lookalike-secret/);

    const hostileSecret = 'hostile-proxy-secret';
    const hostileLookalike = Object.defineProperty({}, 'refreshToken', {
      get() {
        throw new Proxy(
          {},
          {
            getPrototypeOf() {
              throw new Error(hostileSecret);
            },
          },
        );
      },
    });
    const hostileResult = client.refresh(
      hostileLookalike as { refreshToken: string },
    );
    await expect(hostileResult).rejects.toEqual(
      expect.objectContaining({ code: 'AUTH_REFRESH_FAILED' }),
    );
    await expect(hostileResult).rejects.not.toThrow(hostileSecret);

    const callerConstructed = new ResponseBodyError('caller-secret', {
      cause: { error: 'invalid_grant' },
      response: new Response(null, { status: 400 }),
    });
    const genuineButCallerThrown = Object.defineProperty({}, 'refreshToken', {
      get() {
        throw callerConstructed;
      },
    });
    await expect(
      client.refresh(genuineButCallerThrown as { refreshToken: string }),
    ).rejects.toEqual(expect.objectContaining({ code: 'AUTH_REFRESH_FAILED' }));
  });

  test('inherits the original fixed scopes when refresh omits scope', async () => {
    const fixture = await startFixture({
      refreshResponse: {
        access_token: 'oat_refreshed-secret',
        token_type: 'Bearer',
      },
    });
    const client = await createClient(fixture);

    await expect(
      client.refresh({ refreshToken: 'refresh-secret' }),
    ).resolves.toMatchObject({
      authorizationScopes: ['shareable_links:manage'],
    });
  });

  test('returns and registers a rotated refresh token', async () => {
    const fixture = await startFixture({
      refreshResponse: {
        access_token: 'oat_refreshed-secret',
        refresh_token: 'rotated-refresh-secret',
        token_type: 'Bearer',
        scope: 'shareable_links:manage',
      },
    });
    const registered: string[] = [];
    const redactor = createSecretRedactor();
    const register = redactor.register.bind(redactor);
    redactor.register = (secret) => {
      registered.push(secret);
      register(secret);
    };
    const client = await createOAuthProtocolClient({
      issuer: fixture.issuer,
      clientId: 'client_123',
      operationTimeoutMs: 1_000,
      redactor,
      testOnlyAllowInsecureHttp: true,
    });

    const result = await client.refresh({ refreshToken: 'refresh-secret' });

    expect(result.refreshToken).toBe('rotated-refresh-secret');
    expect(registered).toEqual(
      expect.arrayContaining([
        'refresh-secret',
        'oat_refreshed-secret',
        'rotated-refresh-secret',
      ]),
    );
  });

  test.each([
    ['authorization', { authorizationEndpoint: 'https://attacker.test/a' }],
    ['token', { tokenEndpoint: 'https://attacker.test/t' }],
    ['userinfo', { userInfoEndpoint: 'https://attacker.test/u' }],
  ])(
    'rejects an untrusted %s endpoint discovered from the issuer',
    async (_name, options) => {
      const fixture = await startFixture(options);
      await expect(createClient(fixture)).rejects.toMatchObject({
        code: 'AUTH_CONFIGURATION_INVALID',
      });
    },
  );

  test('requires HTTPS unless the named local-fixture option is explicit', async () => {
    const fixture = await startFixture();
    await expect(
      createOAuthProtocolClient({
        issuer: fixture.issuer,
        clientId: 'client_123',
        operationTimeoutMs: 1_000,
        redactor: createSecretRedactor(),
      }),
    ).rejects.toMatchObject({ code: 'AUTH_CONFIGURATION_INVALID' });
  });

  test('rejects token redirects and bounds protocol requests', async () => {
    const redirectFixture = await startFixture({
      tokenEndpointPath: '/token-redirect',
    });
    const redirectClient = await createClient(redirectFixture);
    await expect(
      redirectClient.refresh({ refreshToken: 'refresh-secret' }),
    ).rejects.toMatchObject({ code: 'AUTH_REFRESH_FAILED' });

    const timeoutFixture = await startFixture({ tokenDelayMs: 500 });
    const client = await createClient(timeoutFixture, {
      operationTimeoutMs: 100,
    });
    await expect(
      client.refresh({ refreshToken: 'refresh-secret' }),
    ).rejects.toMatchObject({ code: 'AUTH_REFRESH_FAILED' });
  });

  test('bounds discovery and UserInfo requests independently', async () => {
    const discoveryFixture = await startFixture({ discoveryDelayMs: 80 });
    await expect(
      createOAuthProtocolClient({
        issuer: discoveryFixture.issuer,
        clientId: 'client_123',
        operationTimeoutMs: 10,
        redactor: createSecretRedactor(),
        testOnlyAllowInsecureHttp: true,
      }),
    ).rejects.toMatchObject({ code: 'AUTH_CONFIGURATION_INVALID' });

    const userInfoFixture = await startFixture({ userInfoDelayMs: 500 });
    const client = await createClient(userInfoFixture, {
      operationTimeoutMs: 100,
    });
    await expect(
      client.fetchUserInfo({ accessToken: 'oat_access-secret' }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
  });

  test.each([
    undefined,
    null,
    {},
    { access_token: '', token_type: 'Bearer' },
    { access_token: 'oat_secret', token_type: 'DPoP' },
    { access_token: 'oat_secret', token_type: 'Bearer', scope: 123 },
    {
      access_token: 'oat_secret',
      token_type: 'Bearer',
      expires_in: Number.MAX_VALUE,
    },
  ])(
    'rejects malformed token response %# without leaking it',
    async (tokenResponse) => {
      const fixture = await startFixture({ tokenResponse });
      const client = await createClient(fixture);
      const redirectUri = new URL('http://127.0.0.1:43123/oauth/callback');
      const attempt = await client.createAuthorizationAttempt({
        redirectUri,
        expiresAtMs: 1_010_000,
      });
      const callbackUrl = new URL(redirectUri);
      callbackUrl.searchParams.set('code', 'authorization-code-secret');
      callbackUrl.searchParams.set(
        'state',
        attempt.authorizationUrl.searchParams.get('state')!,
      );
      await expect(
        client.exchangeAuthorizationCode({ callbackUrl, attempt }),
      ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
    },
  );

  test('parses known scopes strictly, deduplicates them and ignores unknown scopes', async () => {
    const fixture = await startFixture({
      tokenResponse: {
        access_token: 'oat_access-secret',
        refresh_token: 'refresh-secret',
        token_type: 'Bearer',
        scope:
          'offline_access unknown:scope shareable_links:manage offline_access',
      },
    });
    const client = await createClient(fixture);
    const redirectUri = new URL('http://127.0.0.1:43123/oauth/callback');
    const attempt = await client.createAuthorizationAttempt({
      redirectUri,
      expiresAtMs: 1_010_000,
    });
    const callbackUrl = new URL(redirectUri);
    callbackUrl.searchParams.set('code', 'authorization-code-secret');
    callbackUrl.searchParams.set(
      'state',
      attempt.authorizationUrl.searchParams.get('state')!,
    );

    await expect(
      client.exchangeAuthorizationCode({ callbackUrl, attempt }),
    ).resolves.toMatchObject({
      grantedScopes: ['offline_access', 'shareable_links:manage'],
      authorizationScopes: ['shareable_links:manage'],
    });
  });

  test('rejects non-canonical whitespace in returned scope strings', async () => {
    const fixture = await startFixture({
      tokenResponse: {
        access_token: 'oat_access-secret',
        token_type: 'Bearer',
        scope: 'shareable_links:manage  offline_access',
      },
    });
    const client = await createClient(fixture);
    const redirectUri = new URL('http://127.0.0.1:43123/oauth/callback');
    const attempt = await client.createAuthorizationAttempt({
      redirectUri,
      expiresAtMs: 1_010_000,
    });
    const callbackUrl = new URL(redirectUri);
    callbackUrl.searchParams.set('code', 'authorization-code-secret');
    callbackUrl.searchParams.set(
      'state',
      attempt.authorizationUrl.searchParams.get('state')!,
    );
    await expect(
      client.exchangeAuthorizationCode({ callbackUrl, attempt }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
  });

  test('registers callback and response credentials before rejecting and clears one-shot state', async () => {
    const fixture = await startFixture({
      tokenResponse: {
        access_token: 'oat_access-secret',
        refresh_token: 'refresh-secret',
        token_type: 'DPoP',
        scope: 'shareable_links:manage',
      },
    });
    const registered: string[] = [];
    const redactor = createSecretRedactor();
    const register = redactor.register.bind(redactor);
    redactor.register = (secret) => {
      registered.push(secret);
      register(secret);
    };
    const client = await createOAuthProtocolClient({
      issuer: fixture.issuer,
      clientId: 'client_123',
      operationTimeoutMs: 1_000,
      redactor,
      now: () => 1_000_000,
      testOnlyAllowInsecureHttp: true,
    });
    const redirectUri = new URL('http://127.0.0.1:43123/oauth/callback');
    const attempt = await client.createAuthorizationAttempt({
      redirectUri,
      expiresAtMs: 1_010_000,
    });
    const callbackUrl = new URL(redirectUri);
    callbackUrl.searchParams.set('code', 'authorization-code-secret');
    callbackUrl.searchParams.set(
      'state',
      attempt.authorizationUrl.searchParams.get('state')!,
    );

    const failure = client.exchangeAuthorizationCode({ callbackUrl, attempt });
    await expect(failure).rejects.toMatchObject({
      code: 'AUTH_LOGIN_FAILED',
      message: 'OAuth login failed.',
    });
    expect(registered).toEqual(
      expect.arrayContaining([
        'authorization-code-secret',
        'oat_access-secret',
        'refresh-secret',
      ]),
    );
    expect(callbackUrl.search).toBe('');
    await expect(
      client.exchangeAuthorizationCode({ callbackUrl, attempt }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
  });

  test('rejects consent denial, state mismatch, malformed and duplicate callback parameters', async () => {
    const fixture = await startFixture();
    const client = await createClient(fixture);
    const redirectUri = new URL('http://127.0.0.1:43123/oauth/callback');

    for (const query of [
      '?error=access_denied&state=state',
      '?code=code&state=wrong',
      '?code=one&code=two&state=state',
      '?code=code',
    ]) {
      const attempt = await client.createAuthorizationAttempt({
        redirectUri,
        expiresAtMs: 1_010_000,
      });
      const callbackUrl = new URL(query, redirectUri);
      if (query.includes('state=state')) {
        callbackUrl.searchParams.set(
          'state',
          query.startsWith('?error')
            ? attempt.authorizationUrl.searchParams.get('state')!
            : callbackUrl.searchParams.get('state')!,
        );
      }
      await expect(
        client.exchangeAuthorizationCode({ callbackUrl, attempt }),
      ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
    }
  });

  test('atomically consumes an authorization attempt before concurrent exchange work', async () => {
    const fixture = await startFixture({ tokenDelayMs: 30 });
    const client = await createClient(fixture);
    const redirectUri = new URL('http://127.0.0.1:43123/oauth/callback');
    const attempt = await client.createAuthorizationAttempt({
      redirectUri,
      expiresAtMs: 1_010_000,
    });
    const callback = (): URL => {
      const value = new URL(redirectUri);
      value.searchParams.set('code', 'authorization-code-secret');
      value.searchParams.set(
        'state',
        attempt.authorizationUrl.searchParams.get('state')!,
      );
      return value;
    };

    const results = await Promise.allSettled([
      client.exchangeAuthorizationCode({ callbackUrl: callback(), attempt }),
      client.exchangeAuthorizationCode({ callbackUrl: callback(), attempt }),
    ]);

    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected');
    expect(rejected).toMatchObject({
      status: 'rejected',
      reason: { code: 'AUTH_LOGIN_FAILED', message: 'OAuth login failed.' },
    });
    expect(
      fixture.requests.filter((request) => request.url.pathname === '/token'),
    ).toHaveLength(1);
  });

  test('consumes an authorization attempt even when its first callback is invalid', async () => {
    const fixture = await startFixture();
    const client = await createClient(fixture);
    const redirectUri = new URL('http://127.0.0.1:43123/oauth/callback');
    const attempt = await client.createAuthorizationAttempt({
      redirectUri,
      expiresAtMs: 1_010_000,
    });
    const invalid = new URL(redirectUri);
    invalid.searchParams.set('code', 'invalid-code-secret');
    invalid.searchParams.set('state', 'wrong-state');
    await expect(
      client.exchangeAuthorizationCode({ callbackUrl: invalid, attempt }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });

    const valid = new URL(redirectUri);
    valid.searchParams.set('code', 'authorization-code-secret');
    valid.searchParams.set(
      'state',
      attempt.authorizationUrl.searchParams.get('state')!,
    );
    await expect(
      client.exchangeAuthorizationCode({ callbackUrl: valid, attempt }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
    expect(
      fixture.requests.filter((request) => request.url.pathname === '/token'),
    ).toHaveLength(0);
  });

  test('validates UserInfo and exact expected user and organization', async () => {
    const fixture = await startFixture();
    const client = await createClient(fixture);

    await expect(
      client.fetchUserInfo({
        accessToken: 'oat_access-secret',
        expectedIdentity: { userId: 'user_123', tenantId: 'org_123' },
      }),
    ).resolves.toEqual({ userId: 'user_123', tenantId: 'org_123' });
    await expect(
      client.fetchUserInfo({
        accessToken: 'oat_access-secret',
        expectedIdentity: { userId: 'other', tenantId: 'org_123' },
      }),
    ).rejects.toMatchObject({ code: 'AUTH_REFRESH_FAILED' });
  });

  test.each([
    {},
    { sub: '', org_id: 'org_123' },
    { sub: 'user_123', org_id: '' },
    { sub: 123, org_id: 'org_123' },
  ])('rejects malformed UserInfo %#', async (userInfoResponse) => {
    const fixture = await startFixture({ userInfoResponse });
    const client = await createClient(fixture);
    await expect(
      client.fetchUserInfo({ accessToken: 'oat_access-secret' }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
  });

  test('rejects UserInfo redirects without forwarding the bearer token', async () => {
    const redirected = await startFixture({
      userInfoEndpointPath: '/userinfo-redirect',
    });
    const client = await createClient(redirected);
    await expect(
      client.fetchUserInfo({ accessToken: 'oat_access-secret' }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
    expect(
      redirected.requests.some(
        (request) => request.url.pathname === '/userinfo',
      ),
    ).toBe(false);
  });

  test('rejects chunked limit-plus-one discovery, token and UserInfo bodies', async () => {
    const discoveryFixture = await startFixture({
      discoveryBodyMode: 'oversized',
    });
    await expect(createClient(discoveryFixture)).rejects.toMatchObject({
      code: 'AUTH_CONFIGURATION_INVALID',
    });

    const tokenFixture = await startFixture({ tokenBodyMode: 'oversized' });
    const tokenClient = await createClient(tokenFixture);
    const redirectUri = new URL('http://127.0.0.1:43123/oauth/callback');
    const attempt = await tokenClient.createAuthorizationAttempt({
      redirectUri,
      expiresAtMs: 1_010_000,
    });
    const callbackUrl = new URL(redirectUri);
    callbackUrl.searchParams.set('code', 'authorization-code-secret');
    callbackUrl.searchParams.set(
      'state',
      attempt.authorizationUrl.searchParams.get('state')!,
    );
    await expect(
      tokenClient.exchangeAuthorizationCode({ callbackUrl, attempt }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });

    const userInfoFixture = await startFixture({
      userInfoBodyMode: 'oversized',
    });
    const userInfoClient = await createClient(userInfoFixture);
    await expect(
      userInfoClient.fetchUserInfo({ accessToken: 'oat_access-secret' }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
  });

  test('accepts an exact-limit UserInfo body', async () => {
    const fixture = await startFixture({ userInfoBodyMode: 'exact-limit' });
    const client = await createClient(fixture);
    await expect(
      client.fetchUserInfo({ accessToken: 'oat_access-secret' }),
    ).resolves.toEqual({ userId: 'user_123', tenantId: 'org_123' });
  });

  test('bounds decompressed response bytes and a slow body read', async () => {
    const compressedFixture = await startFixture({
      userInfoBodyMode: 'compressed-oversized',
    });
    const compressedClient = await createClient(compressedFixture);
    await expect(
      compressedClient.fetchUserInfo({ accessToken: 'oat_access-secret' }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });

    const slowFixture = await startFixture({ userInfoBodyMode: 'slow' });
    const slowClient = await createClient(slowFixture, {
      operationTimeoutMs: 250,
    });
    await expect(
      slowClient.fetchUserInfo({ accessToken: 'oat_access-secret' }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
  });

  test('Bun closes infinite response peers before overflow, redirect and timeout failures settle', () => {
    const script = String.raw`
      import { createServer } from 'node:http';
      import { createOAuthProtocolClient } from './src/auth/oauth-client.ts';
      import { createSecretRedactor } from './src/auth/redaction.ts';

      let issuer;
      let mode = 'overflow';
      let peerClosedBeforeSettlement = false;
      let operationSettled = false;
      const intervals = new Set();
      const server = createServer((request, response) => {
        const url = new URL(request.url ?? '/', issuer);
        if (url.pathname === '/.well-known/openid-configuration') {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify({
            issuer: issuer.href,
            authorization_endpoint: new URL('/authorize', issuer).href,
            token_endpoint: new URL('/token', issuer).href,
            userinfo_endpoint: new URL('/userinfo', issuer).href,
            response_types_supported: ['code'],
            code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['none'],
          }));
          return;
        }
        if (url.pathname !== '/userinfo') {
          response.writeHead(404).end();
          return;
        }

        const interval = setInterval(() => {
          response.write(Buffer.alloc(mode === 'timeout' ? 1 : 1024, 0x20));
        }, mode === 'timeout' ? 10 : 1);
        intervals.add(interval);
        response.on('error', () => {});
        request.socket.once('close', () => {
          clearInterval(interval);
          intervals.delete(interval);
          if (!operationSettled) peerClosedBeforeSettlement = true;
        });
        if (mode === 'redirect') {
          response.writeHead(302, { location: new URL('/elsewhere', issuer).href });
        } else {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.write('{"sub":"user_123","org_id":"org_123"}');
        }
      });

      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      issuer = new URL('http://127.0.0.1:' + address.port);
      try {
        for (mode of ['overflow', 'redirect', 'timeout']) {
          operationSettled = false;
          peerClosedBeforeSettlement = false;
          const client = await createOAuthProtocolClient({
            issuer,
            clientId: 'client_123',
            operationTimeoutMs: mode === 'timeout' ? 40 : 1_000,
            redactor: createSecretRedactor(),
            testOnlyAllowInsecureHttp: true,
          });
          try {
            await client.fetchUserInfo({ accessToken: 'oat_access-secret' });
            throw new Error(mode + ' unexpectedly succeeded');
          } catch (error) {
            operationSettled = true;
            if (error?.code !== 'AUTH_LOGIN_FAILED') throw error;
            if (!peerClosedBeforeSettlement) {
              throw new Error(mode + ' settled before the peer connection closed');
            }
          }
        }
      } finally {
        for (const interval of intervals) clearInterval(interval);
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    `;

    const result = spawnSync('bun', ['--eval', script], {
      cwd: import.meta.dirname.replace(/\/src\/auth$/, ''),
      encoding: 'utf8',
      timeout: 10_000,
    });

    expect(
      result.status,
      [result.error?.message, result.signal, result.stdout, result.stderr]
        .filter(Boolean)
        .join('\n'),
    ).toBe(0);
  });
});
