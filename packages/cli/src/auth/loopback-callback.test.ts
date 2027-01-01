import { once } from 'node:events';
import { createConnection } from 'node:net';

import { describe, expect, test } from 'vite-plus/test';

import { createSecretRedactor } from './redaction';
import { listenForOAuthCallback } from './loopback-callback';

const getActiveHandles = (): object[] =>
  (
    process as typeof process & {
      _getActiveHandles(): object[];
    }
  )._getActiveHandles();

describe('OAuth loopback callback', () => {
  test('ignores callbacks with a forged Host header', async () => {
    const session = await listenForOAuthCallback({
      callbackPath: '/oauth/callback',
      expiresAtMs: Date.now() + 1_000,
      redactor: createSecretRedactor(),
    });
    const port = Number(session.redirectUri.port);
    const response = new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const socket = createConnection({ host: '127.0.0.1', port });
      socket.on('connect', () => {
        socket.write(
          'GET /oauth/callback?code=forged&state=forged HTTP/1.1\r\nHost: attacker.invalid\r\nConnection: close\r\n\r\n',
        );
      });
      socket.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      socket.on('error', reject);
    });

    await expect(response).resolves.toContain('404 Not Found');
    const callback = new URL(session.redirectUri);
    callback.search = '?code=valid&state=valid';
    await fetch(callback);
    await expect(session.waitForCallback()).resolves.toEqual(callback);
    await session.close();
  });

  test('rejects a malformed absolute-form request target without leaking or leaving the listener open', async () => {
    const session = await listenForOAuthCallback({
      callbackPath: '/oauth/callback',
      expiresAtMs: Date.now() + 1_000,
      redactor: createSecretRedactor(),
    });
    const response = new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const socket = createConnection({
        host: '127.0.0.1',
        port: Number(session.redirectUri.port),
      });
      socket.on('connect', () => {
        socket.write(
          'GET http://[ HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n',
        );
      });
      socket.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      socket.on('error', reject);
    });
    const callback = session.waitForCallback();
    void callback.catch(() => undefined);

    await expect(response).resolves.toContain('400 Bad Request');
    await expect(callback).rejects.toMatchObject({
      code: 'AUTH_LOGIN_FAILED',
      message: 'OAuth login failed.',
    });
    await expect(fetch(session.redirectUri)).rejects.toThrow();
  });

  test('binds to 127.0.0.1 on an operating-system-selected port and accepts one callback', async () => {
    const session = await listenForOAuthCallback({
      callbackPath: '/oauth/callback',
      expiresAtMs: Date.now() + 1_000,
      redactor: createSecretRedactor(),
    });
    expect(session.redirectUri.href).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/,
    );
    expect(session.redirectUri.port).not.toBe('0');

    const callback = new URL(session.redirectUri);
    callback.searchParams.set('code', 'authorization-code-secret');
    callback.searchParams.set('state', 'state-secret');
    const firstResponse = await fetch(callback);
    const received = await session.waitForCallback();
    const duplicateResponse = await fetch(callback);

    expect(firstResponse.status).toBe(200);
    expect(received.href).toBe(callback.href);
    expect(duplicateResponse.status).toBe(409);
    await session.close();
  });

  test.each([
    '?code=one&code=two&state=state',
    '?code=code',
    '?state=state',
    '?code=code&error=access_denied&state=state',
    '?error=access_denied&error=other&state=state',
  ])('rejects malformed callback %s and closes the listener', async (query) => {
    const session = await listenForOAuthCallback({
      callbackPath: '/oauth/callback',
      expiresAtMs: Date.now() + 1_000,
      redactor: createSecretRedactor(),
    });
    const callback = new URL(query, session.redirectUri);
    const response = await fetch(callback);

    expect(response.status).toBe(400);
    await expect(session.waitForCallback()).rejects.toMatchObject({
      code: 'AUTH_LOGIN_FAILED',
    });
    await expect(fetch(session.redirectUri)).rejects.toThrow();
  });

  test('returns OAuth consent denial for protocol validation', async () => {
    const session = await listenForOAuthCallback({
      callbackPath: '/oauth/callback',
      expiresAtMs: Date.now() + 1_000,
      redactor: createSecretRedactor(),
    });
    const callback = new URL(session.redirectUri);
    callback.searchParams.set('error', 'access_denied');
    callback.searchParams.set('state', 'state-secret');
    const response = await fetch(callback);

    expect(response.status).toBe(200);
    await expect(session.waitForCallback()).resolves.toEqual(callback);
    await session.close();
  });

  test('times out even when a client leaves its request headers incomplete', async () => {
    const session = await listenForOAuthCallback({
      callbackPath: '/oauth/callback',
      expiresAtMs: Date.now() + 250,
      redactor: createSecretRedactor(),
    });
    const socket = createConnection(
      Number(session.redirectUri.port),
      '127.0.0.1',
    );
    try {
      await once(socket, 'connect');
      socket.write('GET /oauth/callback HTTP/1.1\r\nHost: ');
      // Release a stuck listener on regression so the test can clean up.
      let clientTimedOut = false;
      socket.setTimeout(1500, () => {
        clientTimedOut = true;
        socket.destroy();
      });
      await expect(session.waitForCallback()).rejects.toMatchObject({
        code: 'AUTH_LOGIN_TIMED_OUT',
      });
      expect(clientTimedOut).toBe(false);
    } finally {
      socket.destroy();
      await session.close();
    }
  });

  test('times out, closes the listener and clears its timer', async () => {
    const session = await listenForOAuthCallback({
      callbackPath: '/oauth/callback',
      expiresAtMs: Date.now() + 20,
      redactor: createSecretRedactor(),
    });
    await expect(session.waitForCallback()).rejects.toMatchObject({
      code: 'AUTH_LOGIN_TIMED_OUT',
    });
    await expect(fetch(session.redirectUri)).rejects.toThrow();
  });

  test('normalizes a post-bind clock failure and closes the active listener', async () => {
    let calls = 0;
    const baselineHandles = new Set(getActiveHandles());
    let boundServer: { listening: boolean } | undefined;

    await expect(
      listenForOAuthCallback({
        callbackPath: '/oauth/callback',
        expiresAtMs: Date.now() + 1_000,
        redactor: createSecretRedactor(),
        now: () => {
          calls += 1;
          if (calls === 2) {
            boundServer = getActiveHandles()
              .filter(
                (handle) =>
                  !baselineHandles.has(handle) &&
                  handle.constructor.name === 'Server',
              )
              .at(-1) as { listening: boolean } | undefined;
            throw new Error('clock-secret-must-not-leak');
          }
          return Date.now();
        },
      }),
    ).rejects.toMatchObject({
      code: 'AUTH_LOGIN_FAILED',
      message: 'OAuth login failed.',
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(boundServer).toBeDefined();
    expect(boundServer?.listening).toBe(false);
  });

  test('rejects a deadline whose timer delay cannot be safely represented', async () => {
    await expect(
      listenForOAuthCallback({
        callbackPath: '/oauth/callback',
        expiresAtMs: Number.MAX_SAFE_INTEGER,
        redactor: createSecretRedactor(),
        now: () => 1,
      }),
    ).rejects.toMatchObject({
      code: 'AUTH_LOGIN_FAILED',
      message: 'OAuth login failed.',
    });
  });

  test('rejects non-loopback callback paths before listening', async () => {
    await expect(
      listenForOAuthCallback({
        callbackPath: '//attacker.test/callback' as '/oauth/callback',
        expiresAtMs: Date.now() + 1_000,
        redactor: createSecretRedactor(),
      }),
    ).rejects.toMatchObject({ code: 'AUTH_CONFIGURATION_INVALID' });
  });
});
