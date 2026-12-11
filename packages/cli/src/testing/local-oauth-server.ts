import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

export interface OAuthCallbackSession {
  callbackUri: string;
  close(): Promise<void>;
  waitForCallback(deadlineMs: number): Promise<URL>;
}

export interface OAuthCallbackListener {
  start(): Promise<OAuthCallbackSession>;
}

const CALLBACK_PATH = '/oauth/callback';

export interface LocalOAuthFixtureOptions {
  clientId: string;
  redirectUri: string;
  scopes: readonly string[];
}

export interface LocalOAuthAuthorizationRequest {
  clientId: string | null;
  codeChallenge: string | null;
  codeChallengeMethod: string | null;
  redirectUri: string | null;
  scopes: string[];
  state: string | null;
}

export interface LocalOAuthTokenRequest {
  clientId: string | null;
  grantType: string | null;
  redirectUri: string | null;
  refreshToken: string | null;
}

export interface LocalOAuthFixtureServer {
  issuer: URL;
  authorizationRequests: LocalOAuthAuthorizationRequest[];
  redirectTargetRequests: Array<{ authorization: string | undefined }>;
  tokenRequests: LocalOAuthTokenRequest[];
  userInfoRequests: Array<{ authorization: string | undefined }>;
  authorize(authorizationUrl: URL): Promise<URL>;
  failNextTokenRequest(error: {
    error: string;
    error_description?: string;
  }): void;
  close(): Promise<void>;
}

export interface ValidatedOAuthUserInfoOptions<T> {
  accessToken: string;
  endpoint: URL;
  issuer: URL;
  schema: { parse(value: unknown): T };
}

export const fetchValidatedOAuthUserInfo = async <T>(
  options: ValidatedOAuthUserInfoOptions<T>,
): Promise<T> => {
  if (options.endpoint.origin !== options.issuer.origin) {
    throw new Error('UserInfo endpoint must share the issuer origin');
  }

  const response = await fetch(options.endpoint, {
    headers: { authorization: `Bearer ${options.accessToken}` },
    redirect: 'manual',
  });
  if (response.status >= 300 && response.status < 400) {
    throw new Error('UserInfo endpoint redirected');
  }
  if (!response.ok) {
    throw new Error(`UserInfo request failed with status ${response.status}`);
  }

  return options.schema.parse(await response.json());
};

const closeServer = async (server: Server): Promise<void> => {
  if (!server.listening) {
    return;
  }

  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
};

export const createLocalOAuthCallbackListener = (): OAuthCallbackListener => ({
  async start() {
    let resolveCallback: ((url: URL) => void) | undefined;
    let rejectCallback: ((error: Error) => void) | undefined;
    let callbackSettled = false;
    let callbackWaitStarted = false;
    const callback = new Promise<URL>((resolve, reject) => {
      resolveCallback = resolve;
      rejectCallback = reject;
    });

    const server = createServer((request, response) => {
      const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (request.method !== 'GET' || requestUrl.pathname !== CALLBACK_PATH) {
        response.writeHead(404, {
          'content-type': 'text/plain; charset=utf-8',
        });
        response.end('Not found');
        return;
      }

      const address = server.address();
      if (!address || typeof address === 'string') {
        response.writeHead(500, {
          'content-type': 'text/plain; charset=utf-8',
        });
        response.end('OAuth callback unavailable');
        return;
      }

      const callbackUrl = new URL(
        request.url ?? CALLBACK_PATH,
        `http://127.0.0.1:${address.port}`,
      );
      response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('Authorization received. You can close this window.');
      if (!callbackSettled) {
        callbackSettled = true;
        resolveCallback?.(callbackUrl);
      }
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });

    const address = server.address();
    if (!address || typeof address === 'string') {
      await closeServer(server);
      throw new Error('Loopback listener did not bind a TCP port');
    }

    return {
      callbackUri: `http://127.0.0.1:${address.port}${CALLBACK_PATH}`,
      async close() {
        if (!callbackSettled && callbackWaitStarted) {
          callbackSettled = true;
          rejectCallback?.(new Error('OAuth callback listener closed'));
        }
        await closeServer(server);
      },
      async waitForCallback(deadlineMs) {
        callbackWaitStarted = true;
        const remainingMs = Math.max(0, deadlineMs - Date.now());
        const timeout = setTimeout(() => {
          if (!callbackSettled) {
            callbackSettled = true;
            rejectCallback?.(new Error('OAuth callback timed out'));
          }
        }, remainingMs);
        try {
          return await callback;
        } finally {
          clearTimeout(timeout);
        }
      },
    };
  },
});

const readRequestBody = async (request: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
};

const writeJson = (
  response: ServerResponse,
  status: number,
  body: unknown,
): void => {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
};

const codeChallenge = (verifier: string): string =>
  createHash('sha256').update(verifier).digest('base64url');

export const createLocalOAuthFixtureServer = async (
  options: LocalOAuthFixtureOptions,
): Promise<LocalOAuthFixtureServer> => {
  const authorizationRequests: LocalOAuthAuthorizationRequest[] = [];
  const redirectTargetRequests: Array<{
    authorization: string | undefined;
  }> = [];
  const tokenRequests: LocalOAuthTokenRequest[] = [];
  const userInfoRequests: Array<{ authorization: string | undefined }> = [];
  let nextTokenError: { error: string; error_description?: string } | undefined;
  let issuer: URL;
  let issuedCodeChallenge: string | undefined;

  const server = createServer((request, response) => {
    void (async () => {
      const requestUrl = new URL(request.url ?? '/', issuer);

      if (
        request.method === 'GET' &&
        requestUrl.pathname === '/.well-known/openid-configuration'
      ) {
        writeJson(response, 200, {
          issuer: issuer.href,
          authorization_endpoint: new URL('/authorize', issuer).href,
          token_endpoint: new URL('/token', issuer).href,
          userinfo_endpoint: new URL('/userinfo', issuer).href,
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
        });
        return;
      }

      if (request.method === 'GET' && requestUrl.pathname === '/authorize') {
        const authorizationRequest: LocalOAuthAuthorizationRequest = {
          clientId: requestUrl.searchParams.get('client_id'),
          codeChallenge: requestUrl.searchParams.get('code_challenge'),
          codeChallengeMethod: requestUrl.searchParams.get(
            'code_challenge_method',
          ),
          redirectUri: requestUrl.searchParams.get('redirect_uri'),
          scopes: (requestUrl.searchParams.get('scope') ?? '')
            .split(' ')
            .filter(Boolean),
          state: requestUrl.searchParams.get('state'),
        };
        authorizationRequests.push(authorizationRequest);

        if (
          authorizationRequest.clientId !== options.clientId ||
          authorizationRequest.redirectUri !== options.redirectUri ||
          authorizationRequest.codeChallengeMethod !== 'S256' ||
          authorizationRequest.codeChallenge === null ||
          authorizationRequest.state === null ||
          authorizationRequest.scopes.join(' ') !== options.scopes.join(' ')
        ) {
          writeJson(response, 400, { error: 'invalid_request' });
          return;
        }

        issuedCodeChallenge = authorizationRequest.codeChallenge;
        const callbackUrl = new URL(options.redirectUri);
        callbackUrl.searchParams.set('code', 'authorization-code-1');
        callbackUrl.searchParams.set('state', authorizationRequest.state);
        response.writeHead(302, { location: callbackUrl.href });
        response.end();
        return;
      }

      if (request.method === 'POST' && requestUrl.pathname === '/token') {
        const body = new URLSearchParams(await readRequestBody(request));
        const tokenRequest: LocalOAuthTokenRequest = {
          clientId: body.get('client_id'),
          grantType: body.get('grant_type'),
          redirectUri: body.get('redirect_uri'),
          refreshToken: body.get('refresh_token'),
        };
        tokenRequests.push(tokenRequest);

        if (nextTokenError) {
          const error = nextTokenError;
          nextTokenError = undefined;
          writeJson(response, 400, error);
          return;
        }

        if (tokenRequest.grantType === 'authorization_code') {
          const verifier = body.get('code_verifier');
          if (
            body.get('code') !== 'authorization-code-1' ||
            tokenRequest.clientId !== options.clientId ||
            tokenRequest.redirectUri !== options.redirectUri ||
            verifier === null ||
            codeChallenge(verifier) !== issuedCodeChallenge
          ) {
            writeJson(response, 400, { error: 'invalid_grant' });
            return;
          }
          writeJson(response, 200, {
            access_token: 'access-token-1',
            refresh_token: 'refresh-token-1',
            token_type: 'Bearer',
            scope: options.scopes.join(' '),
          });
          return;
        }

        if (
          tokenRequest.grantType === 'refresh_token' &&
          tokenRequest.clientId === options.clientId &&
          tokenRequest.refreshToken === 'refresh-token-1'
        ) {
          writeJson(response, 200, {
            access_token: 'access-token-2',
            token_type: 'Bearer',
            scope: options.scopes.join(' '),
          });
          return;
        }

        writeJson(response, 400, { error: 'invalid_grant' });
        return;
      }

      if (
        request.method === 'GET' &&
        requestUrl.pathname === '/userinfo-redirect'
      ) {
        response.writeHead(302, {
          location: new URL('/userinfo-redirect-target', issuer).href,
        });
        response.end();
        return;
      }

      if (
        request.method === 'GET' &&
        requestUrl.pathname === '/userinfo-redirect-target'
      ) {
        redirectTargetRequests.push({
          authorization: request.headers.authorization,
        });
        writeJson(response, 200, { sub: 'captured', org_id: 'captured' });
        return;
      }

      if (
        request.method === 'GET' &&
        (requestUrl.pathname === '/userinfo' ||
          requestUrl.pathname === '/userinfo-invalid')
      ) {
        userInfoRequests.push({
          authorization: request.headers.authorization,
        });
        writeJson(
          response,
          200,
          requestUrl.pathname === '/userinfo'
            ? { sub: 'user_123', org_id: 'org_123' }
            : { sub: 123, org_id: null },
        );
        return;
      }

      response.writeHead(404);
      response.end();
    })().catch((error: unknown) => {
      writeJson(response, 500, {
        error: error instanceof Error ? error.message : 'fixture failure',
      });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    await closeServer(server);
    throw new Error('OAuth fixture did not bind a TCP port');
  }
  issuer = new URL(`http://127.0.0.1:${address.port}`);

  return {
    issuer,
    authorizationRequests,
    redirectTargetRequests,
    tokenRequests,
    userInfoRequests,
    async authorize(authorizationUrl) {
      const response = await fetch(authorizationUrl, { redirect: 'manual' });
      if (response.status !== 302) {
        throw new Error(`Authorization request failed with ${response.status}`);
      }
      const location = response.headers.get('location');
      if (!location) {
        throw new Error('Authorization response omitted its redirect location');
      }
      return new URL(location);
    },
    failNextTokenRequest(error) {
      nextTokenError = error;
    },
    close: () => closeServer(server),
  };
};
