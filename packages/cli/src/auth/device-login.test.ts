import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { createOAuthProtocolClient } from './oauth-client.js';
import { createLoginService } from './login.js';
import { createSecretRedactor } from './redaction.js';
import type { StoredOAuthGrant } from './types.js';

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

async function fixture(
  options: {
    errors?: string[];
    expiresIn?: number;
    deviceEndpoint?: string;
    verificationUri?: string;
    refreshToken?: string | null;
    orgId?: string | null;
    scope?: string;
    interval?: number;
    deviceDelayMs?: number;
  } = {},
) {
  const requests: { path: string; form: URLSearchParams; time: number }[] = [];
  let issuer: URL;
  const errors = [...(options.errors ?? [])];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const path = new URL(req.url ?? '/', issuer).pathname;
    requests.push({
      path,
      form: new URLSearchParams(Buffer.concat(chunks).toString()),
      time: Date.now(),
    });
    res.setHeader('Content-Type', 'application/json');
    if (path === '/.well-known/openid-configuration') {
      res.end(
        JSON.stringify({
          issuer: issuer.href,
          authorization_endpoint: `${issuer.origin}/authorize`,
          token_endpoint: `${issuer.origin}/token`,
          userinfo_endpoint: `${issuer.origin}/userinfo`,
          device_authorization_endpoint:
            options.deviceEndpoint ?? `${issuer.origin}/device`,
          response_types_supported: ['code'],
          token_endpoint_auth_methods_supported: ['none'],
        }),
      );
    } else if (path === '/device') {
      if (options.deviceDelayMs)
        await new Promise((resolve) =>
          setTimeout(resolve, options.deviceDelayMs),
        );
      res.end(
        JSON.stringify({
          device_code: 'private-device-secret',
          user_code: 'ABCD-EFGH',
          verification_uri:
            options.verificationUri ?? 'https://accounts.example/device',
          verification_uri_complete:
            'https://accounts.example/device?user_code=ABCD-EFGH',
          expires_in: options.expiresIn ?? 60,
          interval: options.interval ?? 1,
        }),
      );
    } else if (path === '/token') {
      const error = errors.shift();
      if (error) {
        res.statusCode = 400;
        res.end(
          JSON.stringify({ error, error_description: 'private-device-secret' }),
        );
      } else
        res.end(
          JSON.stringify({
            access_token: 'access-secret',
            refresh_token:
              options.refreshToken === null
                ? undefined
                : options.refreshToken ?? 'refresh-secret',
            token_type: 'Bearer',
            expires_in: 300,
            scope:
              options.scope ??
              'shareable_links:manage user:org:read offline_access',
          }),
        );
    } else if (path === '/userinfo') {
      res.end(
        JSON.stringify({
          sub: 'user_test',
          org_id:
            options.orgId === null ? undefined : options.orgId ?? 'org_test',
        }),
      );
    } else {
      res.statusCode = 404;
      res.end('{}');
    }
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Missing address');
  issuer = new URL(`http://127.0.0.1:${address.port}`);
  const redactor = createSecretRedactor();
  const oauth = await createOAuthProtocolClient({
    issuer,
    clientId: 'client_test',
    operationTimeoutMs: 1000,
    redactor,
    testOnlyAllowInsecureHttp: true,
  });
  let stored: StoredOAuthGrant | undefined;
  const login = createLoginService({
    issuer,
    clientId: 'client_test',
    oauth,
    now: Date.now,
    listen: async () => {
      throw new Error('Device login must not start a callback listener');
    },
    store: {
      read: async () => ({ status: 'absent' }),
      replace: async (grant) => {
        stored = grant;
      },
      delete: async () => 'absent',
    },
    lock: { runExclusive: async (operation) => operation() },
  });
  return { login, requests, redactor, stored: () => stored };
}

describe('device login', () => {
  it('authorizes without a callback listener and stores the selected organization', async () => {
    const f = await fixture({ errors: ['authorization_pending'] });
    const prompts: unknown[] = [];
    const grant = await f.login.login({
      mode: 'device',
      timeoutMs: 10_000,
      onVerification: async (prompt) => {
        prompts.push(prompt);
      },
    });
    expect(prompts).toEqual([
      {
        verificationUri: 'https://accounts.example/device',
        userCode: 'ABCD-EFGH',
      },
    ]);
    expect(grant).toMatchObject({
      tenantId: 'org_test',
      userId: 'user_test',
      refreshToken: 'refresh-secret',
    });
    expect(f.stored()).toEqual(grant);
    const device = f.requests.find((request) => request.path === '/device');
    expect(device?.form.get('scope')).toBe(
      'shareable_links:manage user:org:read offline_access',
    );
    const polls = f.requests.filter((request) => request.path === '/token');
    expect(polls).toHaveLength(2);
    expect(polls[1].time - polls[0].time).toBeGreaterThanOrEqual(950);
    expect(polls[0].form.get('grant_type')).toBe(
      'urn:ietf:params:oauth:grant-type:device_code',
    );
    expect(polls[0].form.get('device_code')).toBe('private-device-secret');
    expect(polls[0].form.get('client_secret')).toBeNull();
  });

  it('backs off by five seconds after slow_down', async () => {
    const f = await fixture({ errors: ['slow_down'] });
    await f.login.login({
      mode: 'device',
      timeoutMs: 15_000,
      onVerification: async () => {},
    });
    const polls = f.requests.filter((request) => request.path === '/token');
    expect(polls).toHaveLength(2);
    expect(polls[1].time - polls[0].time).toBeGreaterThanOrEqual(5950);
  }, 20_000);

  it.each([
    ['access_denied', 'AUTH_LOGIN_FAILED'],
    ['expired_token', 'AUTH_LOGIN_TIMED_OUT'],
    ['invalid_client', 'AUTH_LOGIN_FAILED'],
  ])(
    'stops on %s without storing credentials or exposing secrets',
    async (error, code) => {
      const f = await fixture({ errors: [error] });
      await expect(
        f.login.login({
          mode: 'device',
          timeoutMs: 5000,
          onVerification: async () => {},
        }),
      ).rejects.toMatchObject({ code });
      expect(
        f.requests.filter((request) => request.path === '/token'),
      ).toHaveLength(1);
      expect(f.stored()).toBeUndefined();
    },
  );

  it.each([
    { deviceEndpoint: 'https://attacker.example/device' },
    { verificationUri: 'javascript:alert(1)' },
    { expiresIn: 0 },
    { interval: 0 },
    { refreshToken: null },
    { orgId: null },
    { scope: 'user:org:read offline_access' },
  ])('rejects unsafe or incomplete authorization %j', async (options) => {
    const f = await fixture(options);
    await expect(
      f.login.login({
        mode: 'device',
        timeoutMs: 5000,
        onVerification: async () => {},
      }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_FAILED' });
    expect(f.stored()).toBeUndefined();
  });

  it('expires locally before the next permitted poll', async () => {
    const f = await fixture();
    await expect(
      f.login.login({
        mode: 'device',
        timeoutMs: 100,
        onVerification: async () => {},
      }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_TIMED_OUT' });
    expect(
      f.requests.filter((request) => request.path === '/token'),
    ).toHaveLength(0);
    expect(f.stored()).toBeUndefined();
  });

  it('reports a timeout when approval does not arrive before the deadline', async () => {
    const f = await fixture({
      errors: Array.from({ length: 10 }, () => 'authorization_pending'),
    });
    await expect(
      f.login.login({
        mode: 'device',
        timeoutMs: 2500,
        onVerification: async () => {},
      }),
    ).rejects.toMatchObject({ code: 'AUTH_LOGIN_TIMED_OUT' });
    expect(
      f.requests.filter((request) => request.path === '/token').length,
    ).toBeGreaterThan(0);
    expect(f.stored()).toBeUndefined();
  }, 10_000);
});
