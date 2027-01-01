import { cliUserAgent } from '../cli-version.js';
import type { OAuthProtocolClient } from '../auth/index.js';
import { describe, expect, it } from 'vite-plus/test';

import {
  RRWEB_API_ORIGINS,
  createTrustedCliOAuthConfig,
  getRrwebProductionCliOAuthConfig,
  shareOriginForApiOrigin,
} from './rrweb.js';
import { createRrwebCliRuntimeInternal } from '../commands/internal/runtime-config.js';
import { createRrwebCliRuntime } from '../commands/runtime-config.js';

describe('shareOriginForApiOrigin', () => {
  it('pairs only the trusted API origins with the share host', () => {
    expect(shareOriginForApiOrigin('https://api.rrweb.com')).toBe(
      'https://s.rrweb.com',
    );
    expect(shareOriginForApiOrigin('https://api.rrwebcloud.com')).toBe(
      'https://s.rrweb.com',
    );
    for (const origin of [
      'http://api.rrweb.com',
      'https://api.rrweb.com:8443',
      'https://api.rrweb.com.example.com',
      'https://api.example.com',
    ]) {
      expect(shareOriginForApiOrigin(origin)).toBeUndefined();
    }
  });
});

describe('rrweb trusted CLI OAuth configuration', () => {
  it('pins the canonical production API origins, callback path, and exact scopes', () => {
    expect(RRWEB_API_ORIGINS).toEqual([
      'https://api.rrweb.com',
      'https://api.rrwebcloud.com',
    ]);
    expect(Object.isFrozen(RRWEB_API_ORIGINS)).toBe(true);

    const configuration = createTrustedCliOAuthConfig({
      issuer: 'https://blessed-muskrat-97.clerk.accounts.dev',
      clientId: 'GmgAvRhaC6PUTpaR',
      allowedApiOrigins: ['https://preview.example.test'],
    });

    expect(configuration).toEqual({
      issuer: new URL('https://blessed-muskrat-97.clerk.accounts.dev/'),
      clientId: 'GmgAvRhaC6PUTpaR',
      redirectPath: '/oauth/callback',
      grantScopes: [
        'shareable_links:manage',
        'user:org:read',
        'offline_access',
      ],
      allowedApiOrigins: ['https://preview.example.test'],
    });
    expect(Object.isFrozen(configuration)).toBe(true);
    expect(Object.isFrozen(configuration.grantScopes)).toBe(true);
    expect(Object.isFrozen(configuration.allowedApiOrigins)).toBe(true);
  });

  it('rejects issuer paths, non-HTTPS production authorities, and non-exact API origins', () => {
    for (const input of [
      {
        issuer: 'https://issuer.example/path',
        clientId: 'client',
        allowedApiOrigins: ['https://api.rrweb.com'],
      },
      {
        issuer: 'http://issuer.example',
        clientId: 'client',
        allowedApiOrigins: ['https://api.rrweb.com'],
      },
      {
        issuer: 'https://issuer.example',
        clientId: 'client',
        allowedApiOrigins: ['https://api.rrweb.com/path'],
      },
      {
        issuer: 'https://issuer.example',
        clientId: ' ',
        allowedApiOrigins: ['https://api.rrweb.com'],
      },
    ]) {
      expect(() => createTrustedCliOAuthConfig(input)).toThrow(
        'Trusted CLI OAuth configuration is invalid.',
      );
    }
  });

  it('pins the production issuer and client ID without environment authority', () => {
    const originalIssuer = process.env.RRWEB_CLERK_TEST_ISSUER;
    const originalClient = process.env.RRWEB_CLERK_TEST_OAUTH_CLIENT_ID;
    process.env.RRWEB_CLERK_TEST_ISSUER = 'https://attacker.example';
    process.env.RRWEB_CLERK_TEST_OAUTH_CLIENT_ID = 'attacker-client';
    try {
      const configuration = getRrwebProductionCliOAuthConfig();
      expect(configuration).toEqual({
        issuer: new URL('https://clerk.rrweb.com/'),
        clientId: '564FkLcAAP6HJVC8',
        redirectPath: '/oauth/callback',
        grantScopes: [
          'shareable_links:manage',
          'user:org:read',
          'offline_access',
        ],
        allowedApiOrigins: [
          'https://api.rrweb.com',
          'https://api.rrwebcloud.com',
        ],
      });
      expect(Object.isFrozen(configuration)).toBe(true);

      configuration.issuer.pathname = '/caller-mutation';
      expect(getRrwebProductionCliOAuthConfig().issuer.href).toBe(
        'https://clerk.rrweb.com/',
      );
    } finally {
      if (originalIssuer === undefined) {
        delete process.env.RRWEB_CLERK_TEST_ISSUER;
      } else {
        process.env.RRWEB_CLERK_TEST_ISSUER = originalIssuer;
      }
      if (originalClient === undefined) {
        delete process.env.RRWEB_CLERK_TEST_OAUTH_CLIENT_ID;
      } else {
        process.env.RRWEB_CLERK_TEST_OAUTH_CLIENT_ID = originalClient;
      }
    }
  });

  it('rejects an invalid runtime store boundary before OAuth discovery', async () => {
    const configuration = createTrustedCliOAuthConfig({
      issuer: 'https://issuer.example',
      clientId: 'client',
      allowedApiOrigins: ['https://api.rrweb.com'],
    });
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (() => {
      fetchCalls += 1;
      throw new Error('network should not run');
    }) as typeof globalThis.fetch;
    try {
      await expect(
        createRrwebCliRuntime({
          configuration,
          storeSelection: 'invalid' as 'system',
          stateDirectory: 'relative',
        }),
      ).rejects.toThrow('CLI runtime configuration is invalid.');
      expect(fetchCalls).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('composes a valid exact issuer through actual OAuth discovery and services', async () => {
    const configuration = createTrustedCliOAuthConfig({
      issuer: 'https://issuer.example',
      clientId: 'client',
      allowedApiOrigins: ['https://api.rrweb.com'],
    });
    const originalFetch = globalThis.fetch;
    const requests: string[] = [];
    globalThis.fetch = (async (resource) => {
      const url = resource.toString();
      requests.push(url);
      const response = new Response(
        JSON.stringify({
          issuer: 'https://issuer.example/',
          authorization_endpoint: 'https://issuer.example/authorize',
          token_endpoint: 'https://issuer.example/token',
          userinfo_endpoint: 'https://issuer.example/userinfo',
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
      Object.defineProperty(response, 'url', { value: url });
      return response;
    }) as typeof globalThis.fetch;
    try {
      const runtime = await createRrwebCliRuntime({
        configuration,
        storeSelection: { secureFile: '/tmp/rrweb-oauth.json' },
        stateDirectory: '/tmp/rrweb-auth',
      });

      expect(requests).toEqual([
        'https://issuer.example/.well-known/openid-configuration',
      ]);
      expect(typeof runtime.login.login).toBe('function');
      expect(typeof runtime.status.status).toBe('function');
      expect(typeof runtime.logout.logout).toBe('function');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('rejects mutated issuer authority details before OAuth discovery', async () => {
    const mutate = [
      (issuer: URL) => (issuer.pathname = '/path'),
      (issuer: URL) => (issuer.search = '?query=value'),
      (issuer: URL) => (issuer.hash = '#fragment'),
      (issuer: URL) => (issuer.username = 'user'),
      (issuer: URL) => (issuer.password = 'password'),
    ];

    for (const mutation of mutate) {
      const configuration = createTrustedCliOAuthConfig({
        issuer: 'https://issuer.example',
        clientId: 'client',
        allowedApiOrigins: ['https://api.rrweb.com'],
      });
      mutation(configuration.issuer);
      let factoryCalls = 0;

      await expect(
        createRrwebCliRuntimeInternal(
          {
            configuration,
            storeSelection: { secureFile: '/tmp/rrweb-oauth.json' },
            stateDirectory: '/tmp/rrweb-auth',
          },
          {
            createOAuthProtocolClient: async () => {
              factoryCalls += 1;
              throw new Error('must not reach OAuth discovery');
            },
          },
        ),
      ).rejects.toThrow('CLI runtime configuration is invalid.');
      expect(factoryCalls).toBe(0);
    }
  });

  it('identifies the CLI version to the OAuth issuer and the grant API', async () => {
    const userAgents: Array<string | undefined> = [];
    const unusedOAuthCall = async (): Promise<never> => {
      throw new Error('must not reach the OAuth issuer');
    };
    await createRrwebCliRuntimeInternal(
      {
        configuration: createTrustedCliOAuthConfig({
          issuer: 'https://issuer.example',
          clientId: 'client',
          allowedApiOrigins: ['https://api.rrweb.com'],
        }),
        storeSelection: { secureFile: '/tmp/rrweb-oauth.json' },
        stateDirectory: '/tmp/rrweb-auth',
      },
      {
        createOAuthProtocolClient: async (input) => {
          userAgents.push(input.userAgent);
          return Object.freeze({
            configuration: Object.freeze({
              issuer: input.issuer.origin,
              clientId: input.clientId,
            }),
            createAuthorizationAttempt: unusedOAuthCall,
            disposeAuthorizationAttempt: () => undefined,
            exchangeAuthorizationCode: unusedOAuthCall,
            refresh: unusedOAuthCall,
            fetchUserInfo: unusedOAuthCall,
          } satisfies OAuthProtocolClient);
        },
        createGrantApi: (input) => {
          userAgents.push(input.userAgent);
          return { revokeCurrent: async () => 'revoked' };
        },
      },
    );
    expect(userAgents).toEqual([cliUserAgent, cliUserAgent]);
  });
});
