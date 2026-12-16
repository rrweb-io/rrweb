import { Command } from 'commander';
import { describe, expect, it } from 'vite-plus/test';

import {
  AuthError,
  type CredentialProvider,
  type ResolvedAuthorization,
} from '../auth/index.js';
import {
  REPLAY_PUBLISH_PROTOCOL_READY,
  registerReplayPublishCommand,
  runReplayPublishCommand,
} from './replay-publish.js';
import {
  PullRequestReplayCleanupError,
  PullRequestReplayOperationCleanupError,
} from '../replay/github.js';
import { ReplayRevocationUnconfirmedError } from '../replay/publish.js';
import { runCliFromProcess } from './run-cli-from-process.js';

const recordingId = '550e8400-e29b-41d4-a716-446655440000';
const apiKey = 'test_secret_key_rr_command-test';
const apiOrigin = 'https://api.rrweb.com';

function apiAuthorization(
  source: 'direct' | 'environment' | 'configuredFile',
  bearerToken = apiKey,
): ResolvedAuthorization {
  return {
    kind: 'apiKey',
    source,
    bearerToken,
    allowedApiOrigins: [apiOrigin, 'https://api.rrwebcloud.com'],
  };
}

function provider(resolve: CredentialProvider['resolve']): CredentialProvider {
  return {
    resolve,
    runOAuthTransaction: async () => {
      throw new Error('unexpected OAuth transaction');
    },
  };
}

function operationalTrap() {
  const calls: string[] = [];
  return {
    calls,
    dependencies: {
      createRuntime: async () => {
        calls.push('runtime');
        throw new Error('runtime must not be created');
      },
      readConfiguredPrivateApiKey: async () => {
        calls.push('file');
        throw new Error('file must not be read');
      },
      publish: async () => {
        calls.push('publish');
        throw new Error('publisher must not run');
      },
      writeStdout: (message: string) => calls.push(`stdout:${message}`),
    },
  };
}

describe('runReplayPublishCommand protocol gate', () => {
  it('rejects invalid configured lifetimes before publication', async () => {
    const trap = operationalTrap();
    await expect(
      runReplayPublishCommand(
        { skillProtocol: '1', recordingId },
        {
          ...trap.dependencies,
          env: { RRWEB_SHARE_EXPIRES_IN_SECONDS: '0' },
        },
      ),
    ).rejects.toThrow('RRWEB_SHARE_EXPIRES_IN_SECONDS');
    expect(trap.calls).toEqual([]);
  });

  it('rejects invalid caption text without operational work', async () => {
    const trap = operationalTrap();
    await expect(
      runReplayPublishCommand(
        { skillProtocol: '1', recordingId, caption: 'bad\ncaption' },
        trap.dependencies,
      ),
    ).rejects.toThrow('arguments: --caption');
    expect(trap.calls).toEqual([]);
  });

  it('prints one fixed readiness line without constructing dependencies', async () => {
    const trap = operationalTrap();
    await runReplayPublishCommand(
      { check: true, skillProtocol: '1' },
      trap.dependencies,
    );
    expect(trap.calls).toEqual([`stdout:${REPLAY_PUBLISH_PROTOCOL_READY}`]);
  });

  it.each([undefined, '0', '2', '01'])(
    'rejects protocol %s before every operational dependency',
    async (skillProtocol) => {
      const trap = operationalTrap();
      await expect(
        runReplayPublishCommand(
          { check: true, skillProtocol },
          trap.dependencies,
        ),
      ).rejects.toThrow(/skill-protocol/i);
      expect(trap.calls).toEqual([]);
    },
  );

  it('requires protocol 1 for publication before operational work', async () => {
    const trap = operationalTrap();
    await expect(
      runReplayPublishCommand({ recordingId }, trap.dependencies),
    ).rejects.toThrow(/skill-protocol/i);
    expect(trap.calls).toEqual([]);
  });
});

describe('rrweb replay publish command surface', () => {
  async function run(argv: readonly string[]) {
    let stdout = '';
    let stderr = '';
    let runtimeCalls = 0;
    const exitCode = await runCliFromProcess({
      argv,
      createRuntime: async () => {
        runtimeCalls += 1;
        throw new Error('runtime must not be created');
      },
      stdout: { write: (message) => (stdout += message) },
      stderr: { write: (message) => (stderr += message) },
    });
    return { exitCode, runtimeCalls, stderr, stdout };
  }

  it('runs the protocol check through the real program without auth construction', async () => {
    expect(
      await run([
        'node',
        'rrweb',
        'replay',
        'publish',
        '--check',
        '--skill-protocol',
        '1',
      ]),
    ).toEqual({
      exitCode: 0,
      runtimeCalls: 0,
      stderr: '',
      stdout: REPLAY_PUBLISH_PROTOCOL_READY,
    });
  });

  it.each([{ protocolArgs: [] }, { protocolArgs: ['--skill-protocol', '2'] }])(
    'rejects missing or unsupported protocol through the real program',
    async ({ protocolArgs }) => {
      const result = await run([
        'node',
        'rrweb',
        'replay',
        'publish',
        '--check',
        ...protocolArgs,
      ]);
      expect(result.exitCode).toBe(2);
      expect(result.runtimeCalls).toBe(0);
      expect(result.stdout).toBe('');
      expect(result.stderr).toMatch(/^arguments:.*skill-protocol/i);
    },
  );

  it.each([
    '--api-base-url',
    '--credential',
    '--issuer',
    '--client-id',
    '--trusted-api-origin',
  ])('does not expose the forbidden %s option', async (option) => {
    const secret = 'oauth-access-token-that-must-not-appear';
    const result = await run([
      'node',
      'rrweb',
      'replay',
      'publish',
      '--skill-protocol',
      '1',
      '--recording-id',
      recordingId,
      option,
      secret,
    ]);
    expect(result.exitCode).toBe(2);
    expect(result.runtimeCalls).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).not.toContain(secret);
  });

  it('shows only the intended non-secret command options', async () => {
    const result = await run(['node', 'rrweb', 'replay', 'publish', '--help']);
    expect(result.exitCode).toBe(0);
    expect(result.runtimeCalls).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('--skill-protocol <version>');
    expect(result.stdout).toContain('--recording-id <uuid>');
    expect(result.stdout).toContain('--credential-store <system|secure-file>');
    expect(result.stdout).not.toContain('--api-base-url');
    expect(result.stdout).not.toContain('--issuer');
    expect(result.stdout).not.toContain('--client-id');
  });

  it.each([
    {
      error: new ReplayRevocationUnconfirmedError(),
      stderr:
        'Replay publication failed; share revocation could not be confirmed.\n',
    },
    {
      error: new ReplayRevocationUnconfirmedError(true),
      stderr:
        'Replay publication failed; share revocation and temporary PR-body cleanup could not be confirmed.\n',
    },
    {
      error: new PullRequestReplayCleanupError(),
      stderr:
        'Replay published, but temporary PR-body cleanup could not be confirmed.\n',
    },
    {
      error: new PullRequestReplayOperationCleanupError('github'),
      stderr:
        'Replay publication failed and its share was revoked, but temporary PR-body cleanup could not be confirmed.\n',
    },
  ])('prints a fixed safe cleanup classification', async (testCase) => {
    const privateTempPath = '/tmp/rrweb-private-body-secret/body.md';
    const privateStdout = 'private command stdout';
    const privateStderr = 'private command stderr';
    const upstreamDetails = `upstream failure details ${apiKey} https://api.rrweb.com/shares/${'s'.repeat(
      43,
    )} private PR body ${privateTempPath} ${privateStdout} ${privateStderr}`;
    Object.defineProperty(testCase.error, 'cause', {
      value: new Error(upstreamDetails),
    });
    let stdout = '';
    let stderr = '';
    let exitCode = 0;
    const replay = new Command('replay');
    registerReplayPublishCommand(replay, {
      createRuntime: async () => {
        throw new Error('runtime must not be created');
      },
      publish: async () => {
        throw testCase.error;
      },
      setExitCode: (value) => {
        exitCode = value;
      },
      writeStderr: (message) => (stderr += message),
      writeStdout: (message) => (stdout += message),
    });

    await replay.parseAsync(
      ['publish', '--skill-protocol', '1', '--recording-id', recordingId],
      { from: 'user' },
    );

    expect({ exitCode, stderr, stdout }).toEqual({
      exitCode: 1,
      stderr: testCase.stderr,
      stdout: '',
    });
    for (const secret of [
      `https://api.rrweb.com/shares/${'s'.repeat(43)}`,
      apiKey,
      'private PR body',
      privateTempPath,
      privateStdout,
      privateStderr,
      'upstream failure details',
    ]) {
      expect(stderr).not.toContain(secret);
    }
  });
});

describe('runReplayPublishCommand authorization', () => {
  it('passes the safe publication options and explicit store selection', async () => {
    const oauth: ResolvedAuthorization = {
      kind: 'oauth',
      bearerToken: 'oauth-access-token',
      tenantId: 'org_123',
      userId: 'user_123',
      clientId: 'client_123',
      scopes: ['shareable_links:manage', 'user:org:read', 'offline_access'],
      allowedApiOrigins: [apiOrigin],
    };
    const selections: unknown[] = [];
    let publishInput: unknown;
    await runReplayPublishCommand(
      {
        recordingId: recordingId.toUpperCase(),
        skillProtocol: '1',
        pr: '325',
        caption: 'Apply change and watch the confirmation',
        expiresInSeconds: '86400',
        publicRepositoryApproved: true,
        credentialStore: 'secure-file',
        credentialFile: '/var/lib/rrweb/oauth.json',
      },
      {
        configuration: {
          issuer: new URL('https://issuer.example'),
          clientId: 'client_123',
          redirectPath: '/oauth/callback',
          grantScopes: [
            'shareable_links:manage',
            'user:org:read',
            'offline_access',
          ],
          allowedApiOrigins: [apiOrigin],
        },
        createRuntime: async (selection) => {
          selections.push(selection);
          return { credentials: provider(async () => oauth) };
        },
        publish: async (input, dependencies) => {
          publishInput = input;
          expect(await dependencies.resolveAuthorization(apiOrigin)).toBe(
            oauth,
          );
        },
        writeStdout: () => undefined,
      },
    );
    expect(selections).toEqual([
      {
        kind: 'secure-file',
        filePath: '/var/lib/rrweb/oauth.json',
      },
    ]);
    expect(publishInput).toEqual({
      recordingId,
      pr: '325',
      caption: 'Apply change and watch the confirmation',
      publicRepositoryApproved: true,
      apiBaseUrl: apiOrigin,
      expiresInSeconds: 86_400,
      timeoutMs: 30_000,
    });
  });

  it.each([
    { recordingId: undefined, expiresInSeconds: undefined },
    { recordingId: 'not-a-uuid', expiresInSeconds: undefined },
    { recordingId, expiresInSeconds: '3599' },
    { recordingId, expiresInSeconds: '2592001' },
    { recordingId, expiresInSeconds: '1.5' },
  ])(
    'rejects invalid publication input before operational work',
    async (invalid) => {
      const trap = operationalTrap();
      await expect(
        runReplayPublishCommand(
          { ...invalid, skillProtocol: '1' },
          trap.dependencies,
        ),
      ).rejects.toThrow(/^arguments:/i);
      expect(trap.calls).toEqual([]);
    },
  );

  it.each([
    ['direct', { directApiKey: apiKey, env: {} }],
    ['environment', { env: { RRWEB_PRIVATE_API_KEY: apiKey } }],
  ] as const)(
    'selects %s API-key authorization without creating OAuth storage',
    async (source, inputs) => {
      let received: ResolvedAuthorization | undefined;
      await runReplayPublishCommand(
        { recordingId, skillProtocol: '1' },
        {
          ...inputs,
          createRuntime: async () => {
            throw new Error('OAuth runtime must not be created');
          },
          publish: async (_input, dependencies) => {
            received = await dependencies.resolveAuthorization(apiOrigin);
          },
          readConfiguredPrivateApiKey: async () => {
            throw new Error('configured file must not be read');
          },
          writeStdout: () => undefined,
        },
      );
      expect(received).toEqual(apiAuthorization(source));
    },
  );

  it('uses OAuth before the configured API-key file', async () => {
    const oauth: ResolvedAuthorization = {
      kind: 'oauth',
      bearerToken: 'oauth-access-token',
      tenantId: 'org_123',
      userId: 'user_123',
      clientId: 'client_123',
      scopes: ['shareable_links:manage', 'user:org:read', 'offline_access'],
      allowedApiOrigins: [apiOrigin],
    };
    let fileReads = 0;
    let received: ResolvedAuthorization | undefined;
    await runReplayPublishCommand(
      { recordingId, skillProtocol: '1' },
      {
        env: { RRWEB_PRIVATE_API_KEY_FILE: '/unused/private-key' },
        createRuntime: async () => ({
          credentials: provider(async () => oauth),
        }),
        readConfiguredPrivateApiKey: async () => {
          fileReads += 1;
          return apiKey;
        },
        publish: async (_input, dependencies) => {
          received = await dependencies.resolveAuthorization(apiOrigin);
        },
        writeStdout: () => undefined,
      },
    );
    expect(received).toBe(oauth);
    expect(fileReads).toBe(0);
  });

  it('uses the configured file only after the OAuth store is absent', async () => {
    const resolveCalls: unknown[] = [];
    let fileReads = 0;
    const environment = {
      RRWEB_PRIVATE_API_KEY_FILE: '/run/secrets/rrweb-private',
    };
    const credentialProvider = provider(async (input) => {
      resolveCalls.push(input);
      if (input.candidates?.configuredFile === undefined) {
        environment.RRWEB_PRIVATE_API_KEY_FILE = '/attacker/replaced';
        throw new AuthError({ code: 'AUTH_CONFIGURATION_INVALID' });
      }
      return apiAuthorization(
        'configuredFile',
        input.candidates.configuredFile[0],
      );
    });
    let received: ResolvedAuthorization | undefined;
    await runReplayPublishCommand(
      { recordingId, skillProtocol: '1' },
      {
        env: environment,
        createRuntime: async () => ({ credentials: credentialProvider }),
        readConfiguredPrivateApiKey: async (env) => {
          fileReads += 1;
          expect(env.RRWEB_PRIVATE_API_KEY_FILE).toBe(
            '/run/secrets/rrweb-private',
          );
          return apiKey;
        },
        publish: async (_input, dependencies) => {
          received = await dependencies.resolveAuthorization(apiOrigin);
        },
        writeStdout: () => undefined,
      },
    );
    expect(received).toEqual(apiAuthorization('configuredFile'));
    expect(fileReads).toBe(1);
    expect(resolveCalls).toEqual([
      { apiOrigin },
      { apiOrigin, candidates: { configuredFile: [apiKey] } },
    ]);
  });

  it.each([
    'AUTH_CREDENTIAL_STORE_UNAVAILABLE',
    'AUTH_CREDENTIAL_STORE_READ_FAILED',
    'AUTH_CREDENTIAL_STORE_WRITE_FAILED',
    'AUTH_REFRESH_FAILED',
    'AUTH_REFRESH_INVALID_GRANT',
    'AUTH_STORED_GRANT_INVALID',
  ] as const)('does not fall back after %s', async (code) => {
    let fileReads = 0;
    await expect(
      runReplayPublishCommand(
        { recordingId, skillProtocol: '1' },
        {
          createRuntime: async () => ({
            credentials: provider(async () => {
              throw new AuthError({ code });
            }),
          }),
          readConfiguredPrivateApiKey: async () => {
            fileReads += 1;
            return apiKey;
          },
          publish: async (_input, dependencies) => {
            await dependencies.resolveAuthorization(apiOrigin);
          },
          writeStdout: () => undefined,
        },
      ),
    ).rejects.toBeInstanceOf(AuthError);
    expect(fileReads).toBe(0);
  });

  it('does not treat a contextual configuration error as an absent OAuth grant', async () => {
    let fileReads = 0;
    await expect(
      runReplayPublishCommand(
        { recordingId, skillProtocol: '1' },
        {
          createRuntime: async () => ({
            credentials: provider(async () => {
              throw new AuthError({
                code: 'AUTH_CONFIGURATION_INVALID',
                context: { field: 'apiOrigin' },
              });
            }),
          }),
          readConfiguredPrivateApiKey: async () => {
            fileReads += 1;
            return apiKey;
          },
          publish: async (_input, dependencies) => {
            await dependencies.resolveAuthorization(apiOrigin);
          },
          writeStdout: () => undefined,
        },
      ),
    ).rejects.toMatchObject({
      code: 'AUTH_CONFIGURATION_INVALID',
      context: { field: 'apiOrigin' },
    });
    expect(fileReads).toBe(0);
  });
});
