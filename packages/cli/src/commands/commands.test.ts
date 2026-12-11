import { describe, expect, it } from 'vite-plus/test';

import type {
  AuthStatus,
  LoginService,
  LogoutResult,
  LogoutService,
  StatusService,
  StoredOAuthGrant,
} from '../auth/index.js';
import {
  AuthError,
  createOAuthProtocolClient,
  createSecretRedactor,
} from '../auth/index.js';
import { createTrustedCliOAuthConfig } from '../config/rrweb.js';
import { createRrwebCliRuntimeInternal } from './internal/runtime-config.js';
import { runCliFromProcess } from './run-cli-from-process.js';
import type { CliDependencies, CliRuntimeFactory } from './runtime-config.js';
import { createRrwebCliRuntime } from './runtime-config.js';
import {
  resolveStoreSelection,
  StoreSelectionError,
} from './store-selection.js';

const grant: StoredOAuthGrant = {
  version: 1,
  issuer: 'https://issuer.example',
  clientId: 'oauth-client',
  refreshToken: 'refresh-secret',
  tenantId: 'org_123',
  userId: 'user_123',
  grantedScopes: ['shareable_links:manage', 'user:org:read', 'offline_access'],
  updatedAt: '2026-09-04T00:00:00.000Z',
};

function service<TInput extends object, TResult>(
  method: string,
  implementation: (input: TInput) => Promise<TResult>,
): Record<string, unknown> {
  return { [method]: implementation };
}

function runtime(
  input: {
    login?: LoginService['login'];
    status?: StatusService['status'];
    logout?: LogoutService['logout'];
  } = {},
): CliDependencies {
  return Object.freeze({
    redactor: createSecretRedactor(),
    login: service(
      'login',
      input.login ?? (async () => grant),
    ) as unknown as LoginService,
    status: service(
      'status',
      input.status ?? (async () => ({ kind: 'loggedOut' } as AuthStatus)),
    ) as unknown as StatusService,
    logout: service(
      'logout',
      input.logout ??
        (async () => ({ kind: 'alreadyLoggedOut' } as LogoutResult)),
    ) as unknown as LogoutService,
  });
}

async function run(input: {
  argv: readonly string[];
  createRuntime?: CliRuntimeFactory;
  openBrowser?: (url: string) => Promise<unknown>;
}) {
  let stdout = '';
  let stderr = '';
  const exitCode = await runCliFromProcess({
    argv: input.argv,
    createRuntime: input.createRuntime,
    openBrowser: input.openBrowser,
    stdout: { write: (value) => (stdout += value) },
    stderr: { write: (value) => (stderr += value) },
  });
  return { exitCode, stdout, stderr };
}

describe('rrweb auth commands', () => {
  it('prints device instructions without opening a browser and reports successful login', async () => {
    let browserOpened = false;
    const result = await run({
      argv: ['node', 'rrweb', 'auth', 'login', '--device'],
      createRuntime: async () =>
        runtime({
          login: async (input) => {
            if (input.mode !== 'device')
              throw new Error('Expected device login');
            expect(input.timeoutMs).toBe(600_000);
            await input.onVerification({
              verificationUri: 'https://accounts.example/device',
              userCode: 'ABCD-EFGH',
            });
            return grant;
          },
        }),
      openBrowser: async () => {
        browserOpened = true;
      },
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('https://accounts.example/device');
    expect(result.stdout).toContain('Enter code: ABCD-EFGH');
    expect(result.stdout).toContain('Signed in to rrweb Cloud.\n');
    expect(result.stdout).not.toContain('user_123');
    expect(result.stdout).not.toContain('org_123');
    expect(result.stdout).not.toContain('refresh-secret');
    expect(browserOpened).toBe(false);
    expect(result.stderr).toBe('');
  });

  it('tells the user to retry when device approval times out', async () => {
    const result = await run({
      argv: ['node', 'rrweb', 'auth', 'login', '--device'],
      createRuntime: async () =>
        runtime({
          login: async () => {
            throw new AuthError({ code: 'AUTH_LOGIN_TIMED_OUT' });
          },
        }),
    });
    expect(result).toEqual({
      exitCode: 1,
      stdout: '',
      stderr:
        'Sign-in was not approved in time. Run the command again for a new code.\n{"state":"timedOut"}\n',
    });
  });

  it('does not expose provider errors when device authorization fails', async () => {
    const result = await run({
      argv: ['node', 'rrweb', 'auth', 'login', '--device'],
      createRuntime: async () =>
        runtime({
          login: async () => {
            throw new Error('private-device-secret');
          },
        }),
    });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).not.toContain('authenticated');
    expect(result.stderr).not.toContain('private-device-secret');
    expect(result.stderr).toContain('"state":"error"');
  });

  it('derives stable absolute credential and lock locations only after selection', () => {
    expect(
      resolveStoreSelection({
        selection: {
          kind: 'secure-file',
          filePath: '/var/lib/rrweb/credentials/oauth-grant.json',
        },
        paths: { data: '/var/lib/rrweb/data' },
      }),
    ).toEqual({
      storeSelection: {
        secureFile: '/var/lib/rrweb/credentials/oauth-grant.json',
      },
      stateDirectory: '/var/lib/rrweb/data/auth',
    });
  });

  it('rejects unsafe path-provider results before creating storage', () => {
    for (const paths of [
      { data: 'relative' },
      { data: '/var/lib/rrweb/data\0evil' },
    ]) {
      expect(() =>
        resolveStoreSelection({
          selection: {
            kind: 'secure-file',
            filePath: '/var/lib/rrweb/credentials/oauth-grant.json',
          },
          paths,
        }),
      ).toThrow(StoreSelectionError);
    }
  });

  it('lists login, status, whoami, and logout under auth help', async () => {
    const result = await run({ argv: ['node', 'rrweb', 'auth', '--help'] });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('login');
    expect(result.stdout).toContain('status');
    expect(result.stdout).toContain('whoami');
    expect(result.stdout).toContain('logout');
  });

  it('defaults every auth command to system storage', async () => {
    const selections: unknown[] = [];
    // whoami exits 1 because the default test runtime is signed out.
    for (const [command, exitCode] of [
      ['login', 0],
      ['status', 0],
      ['whoami', 1],
      ['logout', 0],
    ] as const) {
      const result = await run({
        argv: ['node', 'rrweb', 'auth', command],
        createRuntime: async (selection) => {
          selections.push(selection);
          return runtime();
        },
      });
      expect(result.exitCode).toBe(exitCode);
    }
    expect(selections).toEqual([
      { kind: 'system' },
      { kind: 'system' },
      { kind: 'system' },
      { kind: 'system' },
    ]);
  });

  it('does not fall back to secure-file storage after a system failure', async () => {
    const selections: unknown[] = [];
    const result = await run({
      argv: ['node', 'rrweb', 'auth', 'status'],
      createRuntime: async (selection) => {
        selections.push(selection);
        throw new Error('system keychain unavailable');
      },
    });

    expect(result).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: '{"state":"error"}\n',
    });
    expect(selections).toEqual([{ kind: 'system' }]);
  });

  it('rejects credential files unless secure-file storage is explicit', async () => {
    const invalid = await run({
      argv: [
        'node',
        'rrweb',
        'auth',
        'status',
        '--credential-file',
        '/tmp/credential.json',
      ],
      createRuntime: async () => runtime(),
    });
    expect(invalid.exitCode).toBe(2);
    expect(invalid.stderr).toBe(
      'The --credential-file option is only valid with --credential-store secure-file.\n',
    );
  });

  it('requires an absolute explicit secure-file path', async () => {
    const missing = await run({
      argv: [
        'node',
        'rrweb',
        'auth',
        'status',
        '--credential-store',
        'secure-file',
      ],
      createRuntime: async () => runtime(),
    });
    expect(missing.exitCode).toBe(2);
    expect(missing.stderr).toBe(
      'The --credential-file option is required with --credential-store secure-file.\n',
    );

    const result = await run({
      argv: [
        'node',
        'rrweb',
        'auth',
        'status',
        '--credential-store',
        'secure-file',
        '--credential-file',
        'relative.json',
      ],
      createRuntime: async () => runtime(),
    });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toBe(
      'The --credential-file option must be an absolute path.\n',
    );
  });

  it('passes explicit system and secure-file choices to the runtime', async () => {
    const selections: unknown[] = [];
    const createRuntime: CliRuntimeFactory = async (selection) => {
      selections.push(selection);
      return runtime();
    };

    expect(
      (
        await run({
          argv: [
            'node',
            'rrweb',
            'auth',
            'status',
            '--credential-store',
            'system',
          ],
          createRuntime,
        })
      ).exitCode,
    ).toBe(0);
    expect(
      (
        await run({
          argv: [
            'node',
            'rrweb',
            'auth',
            'status',
            '--credential-store',
            'secure-file',
            '--credential-file',
            '/tmp/credential.json',
          ],
          createRuntime,
        })
      ).exitCode,
    ).toBe(0);
    expect(selections).toEqual([
      { kind: 'system' },
      { kind: 'secure-file', filePath: '/tmp/credential.json' },
    ]);
  });

  it('prints the login URL before browser launch and continues after browser failure', async () => {
    const events: string[] = [];
    const result = await run({
      argv: ['node', 'rrweb', 'auth', 'login', '--credential-store', 'system'],
      createRuntime: async () =>
        runtime({
          login: async (input) => {
            if (input.mode === 'device')
              throw new Error('Expected browser login');
            await input.onAuthorizationUrl(
              new URL('https://issuer.example/authorize?state=state-value'),
            );
            events.push('continued');
            return grant;
          },
        }),
      openBrowser: async () => {
        events.push('browser');
        throw new Error('browser token oat_super-secret');
      },
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout.split('\n')[0]).toBe(
      'Authorize rrweb: https://issuer.example/authorize?state=state-value',
    );
    expect(result.stdout).toContain('Signed in to rrweb Cloud.\n');
    expect(result.stdout).not.toContain('user_123');
    expect(result.stdout).not.toContain('org_123');
    expect(result.stderr).toBe(
      'The browser could not be opened; continue with the URL above.\n',
    );
    expect(events).toEqual(['browser', 'continued']);
    expect(`${result.stdout}${result.stderr}`).not.toContain(
      'oat_super-secret',
    );
    expect(`${result.stdout}${result.stderr}`).not.toContain('refresh-secret');
  });

  it('prints the signed-in user and organization IDs with whoami', async () => {
    const result = await run({
      argv: ['node', 'rrweb', 'auth', 'whoami', '--credential-store', 'system'],
      createRuntime: async () =>
        runtime({
          status: async () => ({
            kind: 'authenticated',
            userId: 'user_123',
            tenantId: 'org_123',
            clientId: 'oauth-client',
            scopes: ['user:org:read'],
          }),
        }),
    });

    expect(result).toEqual({
      exitCode: 0,
      stdout: '{"userId":"user_123","organizationId":"org_123"}\n',
      stderr: '',
    });
  });

  it('exits nonzero from whoami when signed out', async () => {
    const result = await run({
      argv: ['node', 'rrweb', 'auth', 'whoami', '--credential-store', 'system'],
      createRuntime: async () => runtime(),
    });

    expect(result).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: '{"state":"loggedOut"}\n',
    });
  });

  it('emits only the exact authenticated status fields', async () => {
    const result = await run({
      argv: ['node', 'rrweb', 'auth', 'status', '--credential-store', 'system'],
      createRuntime: async () =>
        runtime({
          status: async () => ({
            kind: 'authenticated',
            userId: 'user_123',
            tenantId: 'org_123',
            clientId: 'oauth-client',
            scopes: [
              'shareable_links:manage',
              'user:org:read',
              'offline_access',
            ],
            expiresAtMs: Date.parse('2026-09-04T12:00:00.000Z'),
          }),
        }),
    });

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      state: 'authenticated',
      clientId: 'oauth-client',
      grantedScopes: [
        'shareable_links:manage',
        'user:org:read',
        'offline_access',
      ],
      expiresAt: '2026-09-04T12:00:00.000Z',
    });
    expect(result.stderr).toBe('');
  });

  it('uses nonzero status and logout exits without exposing service messages', async () => {
    const indeterminate = await run({
      argv: ['node', 'rrweb', 'auth', 'status', '--credential-store', 'system'],
      createRuntime: async () =>
        runtime({
          status: async () => ({
            kind: 'indeterminate',
            message: 'network oat_secret refresh-secret',
          }),
        }),
    });
    expect(indeterminate).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: '{"state":"indeterminate"}\n',
    });

    const incomplete = await run({
      argv: ['node', 'rrweb', 'auth', 'logout', '--credential-store', 'system'],
      createRuntime: async () =>
        runtime({
          logout: async () => ({
            kind: 'incomplete',
            message: 'delete failed oat_secret refresh-secret',
          }),
        }),
    });
    expect(incomplete).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: '{"state":"incomplete"}\n',
    });
  });

  it('maps real OAuth discovery transport failure to indeterminate status', async () => {
    const configuration = createTrustedCliOAuthConfig({
      issuer: 'https://issuer.example',
      clientId: 'client',
      allowedApiOrigins: ['https://api.rrweb.com'],
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error('network failed with oat_super-secret');
    }) as typeof globalThis.fetch;
    try {
      const result = await run({
        argv: [
          'node',
          'rrweb',
          'auth',
          'status',
          '--credential-store',
          'secure-file',
          '--credential-file',
          '/tmp/rrweb-oauth.json',
        ],
        createRuntime: async () =>
          createRrwebCliRuntime({
            configuration,
            storeSelection: { secureFile: '/tmp/rrweb-oauth.json' },
            stateDirectory: '/tmp/rrweb-auth',
          }),
      });

      expect(result).toEqual({
        exitCode: 1,
        stdout: '',
        stderr: '{"state":"indeterminate"}\n',
      });
      expect(result.stderr).not.toContain('oat_super-secret');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('maps real OAuth discovery transport failure to indeterminate logout', async () => {
    const configuration = createTrustedCliOAuthConfig({
      issuer: 'https://issuer.example',
      clientId: 'client',
      allowedApiOrigins: ['https://api.rrweb.com'],
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error('network failed with oat_super-secret');
    }) as typeof globalThis.fetch;
    try {
      const result = await run({
        argv: ['node', 'rrweb', 'auth', 'logout'],
        createRuntime: async () =>
          createRrwebCliRuntime({
            configuration,
            storeSelection: 'system',
            stateDirectory: '/tmp/rrweb-auth',
          }),
      });

      expect(result).toEqual({
        exitCode: 1,
        stdout: '',
        stderr: '{"state":"indeterminate"}\n',
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('rejects forged and wrapped discovery failures as generic errors', async () => {
    const forged = new AuthError({
      code: 'AUTH_CONFIGURATION_INVALID',
      context: { stage: 'discovery' },
    });
    for (const error of [forged, new Error('wrapped', { cause: forged })]) {
      const result = await run({
        argv: ['node', 'rrweb', 'auth', 'status'],
        createRuntime: async () => {
          throw error;
        },
      });
      expect(result).toEqual({
        exitCode: 1,
        stdout: '',
        stderr: '{"state":"error"}\n',
      });
    }
  });

  it('does not accept wrapped or replayed runtime discovery failures', async () => {
    const configuration = createTrustedCliOAuthConfig({
      issuer: 'https://issuer.example',
      clientId: 'client',
      allowedApiOrigins: ['https://api.rrweb.com'],
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error('network unavailable');
    }) as typeof globalThis.fetch;
    let failure: unknown;
    try {
      await createRrwebCliRuntime({
        configuration,
        storeSelection: 'system',
        stateDirectory: '/tmp/rrweb-auth',
      });
    } catch (error) {
      failure = error;
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(failure).toBeInstanceOf(TypeError);

    const wrapped = await run({
      argv: ['node', 'rrweb', 'auth', 'status'],
      createRuntime: async () => {
        throw new Error('wrapped', { cause: failure });
      },
    });
    const first = await run({
      argv: ['node', 'rrweb', 'auth', 'status'],
      createRuntime: async () => {
        throw failure;
      },
    });
    const replay = await run({
      argv: ['node', 'rrweb', 'auth', 'status'],
      createRuntime: async () => {
        throw failure;
      },
    });
    expect(wrapped.stderr).toBe('{"state":"error"}\n');
    expect(first.stderr).toBe('{"state":"indeterminate"}\n');
    expect(replay.stderr).toBe('{"state":"error"}\n');
  });

  it('consumes a runtime discovery failure even when login reports it generically', async () => {
    const configuration = createTrustedCliOAuthConfig({
      issuer: 'https://issuer.example',
      clientId: 'client',
      allowedApiOrigins: ['https://api.rrweb.com'],
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error('network unavailable');
    }) as typeof globalThis.fetch;
    let failure: unknown;
    try {
      await createRrwebCliRuntime({
        configuration,
        storeSelection: 'system',
        stateDirectory: '/tmp/rrweb-auth',
      });
    } catch (error) {
      failure = error;
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(failure).toBeInstanceOf(TypeError);

    const login = await run({
      argv: ['node', 'rrweb', 'auth', 'login'],
      createRuntime: async () => {
        throw failure;
      },
    });
    const replay = await run({
      argv: ['node', 'rrweb', 'auth', 'status'],
      createRuntime: async () => {
        throw failure;
      },
    });
    expect(login.stderr).toBe('{"state":"error"}\n');
    expect(replay.stderr).toBe('{"state":"error"}\n');
  });

  it('rejects a package-created discovery failure for another client', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error('network unavailable');
    }) as typeof globalThis.fetch;
    let otherClientFailure: unknown;
    try {
      await createOAuthProtocolClient({
        issuer: new URL('https://issuer.example'),
        clientId: 'other-client',
        operationTimeoutMs: 1_000,
        redactor: createSecretRedactor(),
      });
    } catch (error) {
      otherClientFailure = error;
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(otherClientFailure).toBeInstanceOf(AuthError);

    const configuration = createTrustedCliOAuthConfig({
      issuer: 'https://issuer.example',
      clientId: 'client',
      allowedApiOrigins: ['https://api.rrweb.com'],
    });
    const result = await run({
      argv: ['node', 'rrweb', 'auth', 'status'],
      createRuntime: async () =>
        createRrwebCliRuntimeInternal(
          {
            configuration,
            storeSelection: 'system',
            stateDirectory: '/tmp/rrweb-auth',
          },
          {
            createOAuthProtocolClient: async () => {
              throw otherClientFailure;
            },
          },
        ),
    });

    expect(result).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: '{"state":"error"}\n',
    });
  });

  it('rejects a replayed OAuth discovery failure from another construction', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error('network unavailable');
    }) as typeof globalThis.fetch;
    let replayedFailure: unknown;
    try {
      await createOAuthProtocolClient({
        issuer: new URL('https://issuer.example'),
        clientId: 'client',
        operationTimeoutMs: 1_000,
        redactor: createSecretRedactor(),
      });
    } catch (error) {
      replayedFailure = error;
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(replayedFailure).toBeInstanceOf(AuthError);

    const configuration = createTrustedCliOAuthConfig({
      issuer: 'https://issuer.example',
      clientId: 'client',
      allowedApiOrigins: ['https://api.rrweb.com'],
    });
    const result = await run({
      argv: ['node', 'rrweb', 'auth', 'status'],
      createRuntime: async () =>
        createRrwebCliRuntimeInternal(
          {
            configuration,
            storeSelection: 'system',
            stateDirectory: '/tmp/rrweb-auth',
          },
          {
            createOAuthProtocolClient: async () => {
              throw replayedFailure;
            },
          },
        ),
    });

    expect(result).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: '{"state":"error"}\n',
    });
  });

  it('keeps trusted runtime configuration failures generic and fail closed', async () => {
    const configuration = createTrustedCliOAuthConfig({
      issuer: 'https://issuer.example',
      clientId: 'client',
      allowedApiOrigins: ['https://api.rrweb.com'],
    });
    configuration.issuer.pathname = '/mutated';

    const result = await run({
      argv: [
        'node',
        'rrweb',
        'auth',
        'status',
        '--credential-store',
        'secure-file',
        '--credential-file',
        '/tmp/rrweb-oauth.json',
      ],
      createRuntime: async () =>
        createRrwebCliRuntime({
          configuration,
          storeSelection: { secureFile: '/tmp/rrweb-oauth.json' },
          stateDirectory: '/tmp/rrweb-auth',
        }),
    });

    expect(result).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: '{"state":"error"}\n',
    });
  });

  it('does not expose thrown values on any command exit', async () => {
    for (const command of ['login', 'status', 'whoami', 'logout']) {
      const result = await run({
        argv: [
          'node',
          'rrweb',
          'auth',
          command,
          '--credential-store',
          'system',
        ],
        createRuntime: async () => {
          throw new Error('Bearer oat_super-secret refresh-secret');
        },
      });
      expect(result.exitCode).toBe(1);
      expect(result.stdout).not.toContain('oat_super-secret');
      expect(result.stderr).not.toContain('oat_super-secret');
      expect(result.stderr).toBe('{"state":"error"}\n');
    }
  });

  it('does not accept api authority overrides from the command line', async () => {
    const result = await run({
      argv: [
        'node',
        'rrweb',
        'auth',
        'status',
        '--credential-store',
        'system',
        '--api-base-url',
        'https://attacker.example',
      ],
      createRuntime: async () => runtime(),
    });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('unknown option');
  });

  it('redacts credential-shaped values from Commander usage failures', async () => {
    const result = await run({
      argv: [
        'node',
        'rrweb',
        'auth',
        'status',
        '--credential-store',
        'system',
        '--oat_super-secret',
      ],
      createRuntime: async () => runtime(),
    });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('[REDACTED]');
    expect(result.stderr).not.toContain('oat_super-secret');
  });
});
