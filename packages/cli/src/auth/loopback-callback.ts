import { createServer, type Server } from 'node:http';

import { AuthError } from './errors.js';
import type { SecretRedactor } from './redaction.js';

const MAX_TIMER_DELAY_MS = 2_147_483_647;

export interface OAuthCallbackSession {
  readonly redirectUri: URL;
  waitForCallback(): Promise<URL>;
  close(): Promise<void>;
}

export type ListenForOAuthCallbackInput = {
  readonly callbackPath: '/oauth/callback';
  readonly expiresAtMs: number;
  readonly redactor: SecretRedactor;
  readonly now?: () => number;
};

const loginError = (): AuthError =>
  new AuthError({ code: 'AUTH_LOGIN_FAILED' });
const timedOutError = (): AuthError =>
  new AuthError({ code: 'AUTH_LOGIN_TIMED_OUT' });
const configurationError = (): AuthError =>
  new AuthError({
    code: 'AUTH_CONFIGURATION_INVALID',
    context: { field: 'callbackPath' },
  });

const closeServer = async (server: Server): Promise<void> => {
  if (!server.listening) return;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    // Stop accepting connections first, then drop clients still sending headers.
    server.closeAllConnections();
  });
};

const callbackIsWellFormed = (url: URL): boolean => {
  const codes = url.searchParams.getAll('code');
  const states = url.searchParams.getAll('state');
  const errors = url.searchParams.getAll('error');
  const descriptions = url.searchParams.getAll('error_description');
  const errorUris = url.searchParams.getAll('error_uri');
  return (
    states.length === 1 &&
    states[0] !== '' &&
    descriptions.length <= 1 &&
    errorUris.length <= 1 &&
    ((codes.length === 1 && codes[0] !== '' && errors.length === 0) ||
      (errors.length === 1 && errors[0] !== '' && codes.length === 0))
  );
};

export const listenForOAuthCallback = async (
  input: ListenForOAuthCallbackInput,
): Promise<OAuthCallbackSession> => {
  let callbackPath: '/oauth/callback';
  let expiresAtMs: number;
  let redactor: SecretRedactor;
  let now: () => number;
  try {
    callbackPath = input.callbackPath;
    expiresAtMs = input.expiresAtMs;
    redactor = input.redactor;
    now = input.now ?? Date.now;
    if (
      callbackPath !== '/oauth/callback' ||
      !Number.isSafeInteger(expiresAtMs) ||
      typeof redactor !== 'object' ||
      redactor === null ||
      typeof redactor.register !== 'function' ||
      typeof now !== 'function'
    ) {
      throw new Error('invalid callback configuration');
    }
  } catch {
    throw configurationError();
  }
  try {
    if (expiresAtMs <= now()) throw loginError();
  } catch {
    throw loginError();
  }

  let settled = false;
  let settledUrl: URL | undefined;
  let settledError: AuthError | undefined;
  let cleanup: Promise<void> = Promise.resolve();
  let resolveWaiter: (() => void) | undefined;
  const settledSignal = new Promise<void>((resolve) => {
    resolveWaiter = resolve;
  });
  let timeout: ReturnType<typeof setTimeout> | undefined;

  const clearDeadline = (): void => {
    if (timeout !== undefined) {
      clearTimeout(timeout);
      timeout = undefined;
    }
  };

  const settleWithErrorAndClose = (error: AuthError): void => {
    if (settled) return;
    settled = true;
    settledError = error;
    clearDeadline();
    cleanup = closeServer(server).catch(() => undefined);
    void cleanup.then(() => resolveWaiter?.());
  };
  // Event and write callbacks pass their own argument (null or an Error),
  // so they must not call settleWithErrorAndClose directly.
  const failAndClose = (): void => settleWithErrorAndClose(loginError());

  const server = createServer((request, response) => {
    const address = server.address();
    if (!address || typeof address === 'string') {
      response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('OAuth callback unavailable.');
      return;
    }
    let url: URL;
    try {
      url = new URL(request.url ?? '/', `http://127.0.0.1:${address.port}`);
    } catch {
      response.writeHead(400, {
        connection: 'close',
        'content-type': 'text/plain; charset=utf-8',
      });
      response.end('Invalid OAuth callback.', failAndClose);
      return;
    }
    if (
      request.method !== 'GET' ||
      request.headers.host !== `127.0.0.1:${address.port}` ||
      url.origin !== `http://127.0.0.1:${address.port}` ||
      url.pathname !== callbackPath
    ) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('Not found.');
      return;
    }
    for (const code of url.searchParams.getAll('code')) {
      redactor.register(code);
    }
    if (settled) {
      response.writeHead(409, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('OAuth callback already received.');
      return;
    }
    if (!callbackIsWellFormed(url)) {
      url.search = '';
      response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('Invalid OAuth callback.', failAndClose);
      return;
    }
    settled = true;
    settledUrl = url;
    response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Authorization received. You can close this window.');
    resolveWaiter?.();
    clearDeadline();
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch {
    throw loginError();
  }
  server.on('error', failAndClose);

  const address = server.address();
  if (!address || typeof address === 'string') {
    await closeServer(server).catch(() => undefined);
    throw loginError();
  }
  const redirectUri = new URL(
    `http://127.0.0.1:${address.port}${callbackPath}`,
  );
  try {
    const remainingMs = expiresAtMs - now();
    if (
      !Number.isSafeInteger(remainingMs) ||
      remainingMs < 1 ||
      remainingMs > MAX_TIMER_DELAY_MS
    ) {
      throw new Error('invalid callback deadline');
    }
    timeout = setTimeout(() => {
      settleWithErrorAndClose(timedOutError());
    }, remainingMs);
  } catch {
    clearDeadline();
    settled = true;
    settledError = loginError();
    await closeServer(server).catch(() => undefined);
    throw loginError();
  }

  return {
    redirectUri,
    async waitForCallback() {
      await settledSignal;
      if (settledError !== undefined) throw settledError;
      if (settledUrl === undefined) throw loginError();
      return settledUrl;
    },
    async close() {
      clearDeadline();
      if (!settled) {
        settled = true;
        settledError = loginError();
        resolveWaiter?.();
      }
      try {
        await cleanup;
        await closeServer(server);
      } catch {
        throw loginError();
      } finally {
        if (settledUrl !== undefined) {
          settledUrl.search = '';
          settledUrl.hash = '';
          settledUrl = undefined;
        }
      }
    },
  };
};
