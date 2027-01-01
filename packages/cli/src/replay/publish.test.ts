import { cliUserAgent } from '../cli-version.js';
import { lstat, readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vite-plus/test';
import { resolveRrwebCredential } from './credentials.js';
import {
  PullRequestReplayOperationCleanupError,
  PullRequestReplayUpdateUnconfirmedError,
} from './github.js';
import type { ProcessRunner } from './process.js';
import {
  publishReplayArtifact,
  ReplayRevocationUnconfirmedError,
  revokeReplayArtifact,
} from './publish.js';

const recordingId = '550e8400-e29b-41d4-a716-446655440000';
const token = 'a'.repeat(43);
const shareUrl = `https://api.rrweb.com/shares/${token}`;
const privateApiKey = 'test_secret_key_rr_private-test-value';
const authorization = {
  kind: 'apiKey' as const,
  source: 'environment' as const,
  bearerToken: privateApiKey,
  allowedApiOrigins: ['https://api.rrweb.com'] as [string, ...string[]],
};
const artifact = {
  recordingId,
  url: shareUrl,
  expiresAt: 1_769_990_400,
};

function jsonResponse(value: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set('content-type', 'application/json');
  return new Response(JSON.stringify(value), { ...init, headers });
}

function readyRecordingResponse(): Response {
  return jsonResponse({ status: 'ready' });
}

function locationFailureFetch(input: {
  location?: string;
  bodyUrl?: string;
  revokeStatus?: number;
}): { fetch: typeof globalThis.fetch; requests: Request[] } {
  const requests: Request[] = [];
  const fetch: typeof globalThis.fetch = async (requestInput, init) => {
    const request = new Request(requestInput, init);
    requests.push(request.clone());
    if (request.method === 'GET') {
      return readyRecordingResponse();
    }
    if (request.method === 'POST') {
      const headers = new Headers();
      if (input.location !== undefined) {
        headers.set('location', input.location);
      }
      return jsonResponse(
        { ...artifact, url: input.bodyUrl ?? artifact.url },
        { status: 201, headers },
      );
    }
    if (request.method === 'DELETE') {
      return new Response(null, { status: input.revokeStatus ?? 204 });
    }
    throw new Error('unexpected replay API request');
  };
  return { fetch, requests };
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    recordingId,
    apiBaseUrl: 'https://api.rrweb.com',
    expiresInSeconds: 2_592_000,
    timeoutMs: 30_000,
    publicRepositoryApproved: false,
    ...overrides,
  };
}

function githubRunner(
  options: {
    visibility?: 'PRIVATE' | 'INTERNAL' | 'PUBLIC';
    body?: string;
    number?: number;
    url?: string;
    editError?: Error;
    readBack?: 'attached' | 'error';
    order?: string[];
    onEdit?: (bodyFile: string) => Promise<void>;
  } = {},
): {
  calls: Array<{ command: string; args: readonly string[] }>;
  runner: ProcessRunner;
} {
  const calls: Array<{ command: string; args: readonly string[] }> = [];
  let edited = false;
  const runner: ProcessRunner = async (command, args) => {
    calls.push({ command, args: [...args] });
    if (edited && args[0] === 'pr' && args[1] === 'view') {
      if (options.readBack === 'error') throw new Error('gh unavailable');
      if (options.readBack === 'attached') {
        return {
          stdout: JSON.stringify({ body: `# Summary\n${shareUrl}\n` }),
          stderr: '',
        };
      }
    }
    if (args[0] === 'repo') {
      options.order?.push('visibility');
      const repositoryUrl =
        options.url?.split('/pull/')[0] ??
        (args[2]?.startsWith('github.com/') === true
          ? `https://${args[2]}`
          : 'https://github.com/rrweb-cloud/backend');
      return {
        stdout: JSON.stringify({
          visibility: options.visibility ?? 'PRIVATE',
          url: repositoryUrl,
        }),
        stderr: '',
      };
    }
    if (args[0] === 'pr' && args[1] === 'view') {
      options.order?.push('pr-view');
      return {
        stdout: JSON.stringify({
          body: options.body ?? '# Summary\n',
          number: options.number ?? 186,
          url: options.url ?? 'https://github.com/rrweb-cloud/backend/pull/186',
        }),
        stderr: '',
      };
    }
    if (args[0] === 'pr' && args[1] === 'edit') {
      options.order?.push('pr-edit');
      edited = true;
      const bodyFile = args[args.indexOf('--body-file') + 1];
      if (bodyFile === undefined) {
        throw new Error('missing test body file');
      }
      await options.onEdit?.(bodyFile);
      if (options.editError) {
        throw options.editError;
      }
      return { stdout: '', stderr: '' };
    }
    throw new Error('unexpected gh command');
  };
  return { calls, runner };
}

describe('publishReplayArtifact', () => {
  it('passes the caption through publication and removes the temporary body', async () => {
    let bodyPath = '';
    const github = githubRunner({
      body: 'Before\n<!-- rrweb-replay:start -->old<!-- rrweb-replay:end -->\nAfter',
      onEdit: async (path) => {
        bodyPath = path;
        const body = await readFile(path, 'utf8');
        expect(body).toContain(
          '## Replay\n\nApply change and watch the confirmation\n\n',
        );
        expect(body.startsWith('Before\n')).toBe(true);
        expect(body.endsWith('\nAfter')).toBe(true);
      },
    });
    await publishReplayArtifact(
      input({ caption: 'Apply change and watch the confirmation' }),
      {
        runner: github.runner,
        resolveAuthorization: async () => authorization,
        createArtifact: async () => artifact,
      },
    );
    expect(bodyPath).not.toBe('');
    await expect(lstat(bodyPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects an invalid caption before GitHub, credentials, or share creation', async () => {
    const github = githubRunner();
    const resolveAuthorization = vi.fn();
    const createArtifact = vi.fn();
    await expect(
      publishReplayArtifact(input({ caption: 'bad\ncaption' }), {
        runner: github.runner,
        resolveAuthorization,
        createArtifact,
      }),
    ).rejects.toThrow('arguments: --caption');
    expect(github.calls).toEqual([]);
    expect(resolveAuthorization).not.toHaveBeenCalled();
    expect(createArtifact).not.toHaveBeenCalled();
  });

  it('revokes immediately when the share-created hook fails before validation or PR lookup', async () => {
    const github = githubRunner();
    const requests: Request[] = [];
    const fetch: typeof globalThis.fetch = async (requestInput, init) => {
      const request = new Request(requestInput, init);
      requests.push(request.clone());
      if (request.method === 'GET') return readyRecordingResponse();
      if (request.method === 'POST') {
        return jsonResponse(artifact, {
          status: 201,
          headers: { location: shareUrl },
        });
      }
      if (request.method === 'DELETE') {
        return new Response(null, { status: 204 });
      }
      throw new Error('unexpected request');
    };

    const promise = publishReplayArtifact(input(), {
      runner: github.runner,
      resolveAuthorization: async () => authorization,
      fetch,
      sleep: async () => undefined,
      now: () => 1,
      onShareCreated: async () => {
        throw new Error(`checkpoint failed ${shareUrl} ${privateApiKey}`);
      },
    });

    await expect(promise).rejects.toThrow(
      /^sharing: share creation hook failed$/,
    );
    await expect(promise).rejects.not.toThrow(shareUrl);
    await expect(promise).rejects.not.toThrow(privateApiKey);
    expect(requests.map((request) => request.method)).toEqual([
      'GET',
      'POST',
      'DELETE',
    ]);
    expect(github.calls).toEqual([
      {
        command: 'gh',
        args: ['repo', 'view', '--json', 'visibility,url'],
      },
    ]);
  });

  it('revokes when the share-created hook does not settle before the workflow deadline', async () => {
    vi.useFakeTimers();
    try {
      const github = githubRunner();
      const requests: Request[] = [];
      let hookStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        hookStarted = resolve;
      });
      const fetch: typeof globalThis.fetch = async (requestInput, init) => {
        const request = new Request(requestInput, init);
        requests.push(request.clone());
        if (request.method === 'GET') return readyRecordingResponse();
        if (request.method === 'POST') {
          return jsonResponse(artifact, {
            status: 201,
            headers: { location: shareUrl },
          });
        }
        if (request.method === 'DELETE') {
          return new Response(null, { status: 204 });
        }
        throw new Error('unexpected request');
      };

      const promise = publishReplayArtifact(input({ timeoutMs: 100 }), {
        runner: github.runner,
        resolveAuthorization: async () => authorization,
        fetch,
        sleep: async () => undefined,
        now: Date.now,
        onShareCreated: async () => {
          hookStarted();
          await new Promise<never>(() => undefined);
        },
      });
      const rejection = expect(promise).rejects.toThrow(
        /^sharing: timed out at the workflow deadline$/,
      );

      await started;
      await vi.advanceTimersByTimeAsync(100);
      await rejection;
      expect(requests.map((request) => request.method)).toEqual([
        'GET',
        'POST',
        'DELETE',
      ]);
      expect(github.calls).toEqual([
        {
          command: 'gh',
          args: ['repo', 'view', '--json', 'visibility,url'],
        },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['gh pr view', 'pr-view'],
    ['refreshed gh repo view', 'repo-refresh'],
    ['gh pr edit', 'pr-edit'],
  ] as const)(
    'revokes when %s does not settle before the workflow deadline',
    async (_name, stage) => {
      vi.useFakeTimers();
      try {
        let hangStarted!: () => void;
        const started = new Promise<void>((resolve) => {
          hangStarted = resolve;
        });
        let hungSignal: AbortSignal | undefined;
        const calls: string[][] = [];
        const runner: ProcessRunner = async (_command, args, options) => {
          calls.push([...args]);
          const operation =
            args[0] === 'pr' && args[1] === 'view'
              ? 'pr-view'
              : args[0] === 'pr' && args[1] === 'edit'
              ? 'pr-edit'
              : args[0] === 'repo' && args[2]?.startsWith('github.com/')
              ? 'repo-refresh'
              : 'repo-preflight';
          if (operation === stage) {
            hungSignal = options?.signal;
            hangStarted();
            return new Promise<never>(() => undefined);
          }
          if (operation === 'pr-view') {
            return {
              stdout: JSON.stringify({
                body: '# Summary\n',
                number: 186,
                url: 'https://github.com/rrweb-cloud/backend/pull/186',
              }),
              stderr: '',
            };
          }
          if (operation === 'repo-preflight' || operation === 'repo-refresh') {
            return {
              stdout: JSON.stringify({
                visibility: 'PRIVATE',
                url: 'https://github.com/rrweb-cloud/backend',
              }),
              stderr: '',
            };
          }
          return { stdout: '', stderr: '' };
        };
        let revokes = 0;
        const promise = publishReplayArtifact(input({ timeoutMs: 100 }), {
          runner,
          resolveAuthorization: async () => authorization,
          createArtifact: async (createInput) => {
            await createInput.onShareCreated?.(artifact);
            return artifact;
          },
          revokeArtifact: async () => {
            revokes += 1;
          },
          now: Date.now,
        });
        const rejection = expect(promise).rejects.toThrow(
          /^github: command failed$/,
        );

        await started;
        await vi.advanceTimersByTimeAsync(100);
        await rejection;
        expect(revokes).toBe(1);
        expect(hungSignal?.aborted).toBe(true);
        expect(
          calls.filter((args) => args[0] === 'pr' && args[1] === 'edit'),
        ).toHaveLength(stage === 'pr-edit' ? 1 : 0);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each([
    {
      name: 'current repository',
      pr: undefined,
      repoArgs: ['repo', 'view', '--json', 'visibility,url'],
    },
    {
      name: 'cross-repository URL',
      pr: 'https://github.com/acme/widgets/pull/42',
      repoArgs: [
        'repo',
        'view',
        'github.com/acme/widgets',
        '--json',
        'visibility,url',
      ],
    },
  ])(
    'refuses a public $name before credentials, replay API, or PR access',
    async ({ pr, repoArgs }) => {
      const { calls, runner } = githubRunner({ visibility: 'PUBLIC' });
      let credentials = 0;
      let creates = 0;
      let revokes = 0;

      const promise = publishReplayArtifact(input({ pr }), {
        runner,
        resolveAuthorization: async () => {
          credentials += 1;
          return authorization;
        },
        createArtifact: async () => {
          creates += 1;
          return artifact;
        },
        revokeArtifact: async () => {
          revokes += 1;
        },
      });

      await expect(promise).rejects.toThrow(/public repository/i);
      await expect(promise).rejects.not.toThrow(shareUrl);
      expect(calls).toEqual([{ command: 'gh', args: repoArgs }]);
      expect({ credentials, creates, revokes }).toEqual({
        credentials: 0,
        creates: 0,
        revokes: 0,
      });
    },
  );

  it.each(['PRIVATE', 'INTERNAL'] as const)(
    'publishes an in-memory artifact to an %s repository in strict order',
    async (visibility) => {
      const order: string[] = [];
      let bodyFile = '';
      const { calls, runner } = githubRunner({
        visibility,
        order,
        onEdit: async (path) => {
          bodyFile = path;
          expect(await readFile(path, 'utf8')).toContain(shareUrl);
        },
      });
      let revokes = 0;

      await publishReplayArtifact(input(), {
        runner,
        resolveAuthorization: async () => {
          order.push('credential');
          return authorization;
        },
        createArtifact: async () => {
          order.push('readiness');
          order.push('sharing');
          order.push('validation');
          return artifact;
        },
        revokeArtifact: async () => {
          revokes += 1;
        },
      });

      expect(order).toEqual([
        'visibility',
        'credential',
        'readiness',
        'sharing',
        'validation',
        'pr-view',
        'visibility',
        'pr-edit',
      ]);
      expect(revokes).toBe(0);
      expect(calls.flatMap(({ args }) => args)).not.toContain(shareUrl);
      await expect(lstat(bodyFile)).rejects.toThrow();
    },
  );

  it('does not revoke after the PR edit succeeds when temp cleanup fails', async () => {
    const { calls, runner } = githubRunner();
    let revokes = 0;

    const promise = publishReplayArtifact(input(), {
      runner,
      resolveAuthorization: async () => authorization,
      createArtifact: async () => artifact,
      removeTemporaryDirectory: async () => {
        throw new Error(`cleanup leaked ${shareUrl}`);
      },
      revokeArtifact: async () => {
        revokes += 1;
      },
    });

    await expect(promise).rejects.toThrow(
      /^temporary body: unable to remove private directory$/i,
    );
    await expect(promise).rejects.not.toThrow(shareUrl);
    expect(
      calls.some(({ args }) => args[0] === 'pr' && args[1] === 'edit'),
    ).toBe(true);
    expect(revokes).toBe(0);
  });

  it('keeps the share when the PR shows it despite a failed edit', async () => {
    const { calls, runner } = githubRunner({
      editError: new Error('gh lost the response'),
      readBack: 'attached',
    });
    let revokes = 0;

    await publishReplayArtifact(input(), {
      runner,
      resolveAuthorization: async () => authorization,
      createArtifact: async () => artifact,
      revokeArtifact: async () => {
        revokes += 1;
      },
    });

    expect(revokes).toBe(0);
    expect(calls.at(-1)?.args).toEqual([
      'pr',
      'view',
      'https://github.com/rrweb-cloud/backend/pull/186',
      '--json',
      'body',
    ]);
  });

  it('keeps the share when a failed edit cannot be checked', async () => {
    const { runner } = githubRunner({
      editError: new Error('gh timed out'),
      readBack: 'error',
    });
    let revokes = 0;

    const promise = publishReplayArtifact(input(), {
      runner,
      resolveAuthorization: async () => authorization,
      createArtifact: async () => artifact,
      revokeArtifact: async () => {
        revokes += 1;
      },
    });

    await expect(promise).rejects.toBeInstanceOf(
      PullRequestReplayUpdateUnconfirmedError,
    );
    expect(revokes).toBe(0);
  });

  it('revokes once while preserving combined PR-operation and temp-cleanup state', async () => {
    const { runner } = githubRunner({
      editError: new Error(`gh leaked ${shareUrl} private PR body`),
    });
    let revokes = 0;

    const promise = publishReplayArtifact(input(), {
      runner,
      resolveAuthorization: async () => authorization,
      createArtifact: async () => artifact,
      removeTemporaryDirectory: async (path) => {
        throw new Error(`cleanup leaked ${path} ${shareUrl} ${privateApiKey}`);
      },
      revokeArtifact: async () => {
        revokes += 1;
      },
    });

    await expect(promise).rejects.toBeInstanceOf(
      PullRequestReplayOperationCleanupError,
    );
    await expect(promise).rejects.toMatchObject({ operationState: 'github' });
    await expect(promise).rejects.not.toThrow(shareUrl);
    await expect(promise).rejects.not.toThrow(privateApiKey);
    await expect(promise).rejects.not.toThrow('private PR body');
    expect(revokes).toBe(1);
  });

  it('preserves only a fixed temp-cleanup flag when revocation also fails', async () => {
    const privateBody = 'private PR body';
    const privatePath = '/tmp/private-pr-body/body.md';
    const privateStdout = 'private stdout';
    const privateStderr = 'private stderr';
    const upstreamDetails = `upstream ${shareUrl} ${privateApiKey} ${privateBody} ${privatePath} ${privateStdout} ${privateStderr}`;
    const { runner } = githubRunner({
      editError: new Error(upstreamDetails),
    });

    const failure = await publishReplayArtifact(input(), {
      runner,
      resolveAuthorization: async () => authorization,
      createArtifact: async () => artifact,
      removeTemporaryDirectory: async () => {
        throw new Error(upstreamDetails);
      },
      revokeArtifact: async () => {
        throw new Error(upstreamDetails);
      },
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ReplayRevocationUnconfirmedError);
    expect(failure).toMatchObject({
      temporaryPullRequestBodyCleanupUnconfirmed: true,
    });
    expect(failure).not.toHaveProperty('cause');
    expect(failure).not.toHaveProperty('operationState');
    for (const secret of [
      shareUrl,
      token,
      privateApiKey,
      privateBody,
      privatePath,
      privateStdout,
      privateStderr,
      'upstream',
    ]) {
      expect(String(failure)).not.toContain(secret);
    }
  });

  it.each([
    {
      name: 'malformed markers',
      body: '<!-- rrweb-replay:start -->\nbroken',
      number: 186,
      url: 'https://github.com/rrweb-cloud/backend/pull/186',
      expected: /marker/i,
    },
    {
      name: 'mismatched target',
      body: '# Summary\n',
      number: 186,
      url: 'https://github.com/rrweb-cloud/backend/pull/187',
      expected: /^github:/i,
    },
  ])('revokes after $name without leaking the artifact', async (testCase) => {
    const { runner } = githubRunner(testCase);
    let revoked = 0;

    const promise = publishReplayArtifact(input({ pr: '186' }), {
      runner,
      resolveAuthorization: async () => authorization,
      createArtifact: async () => artifact,
      revokeArtifact: async (value) => {
        revoked += 1;
        expect(value.artifact).toEqual(artifact);
      },
    });

    await expect(promise).rejects.toThrow(testCase.expected);
    await expect(promise).rejects.not.toThrow(shareUrl);
    await expect(promise).rejects.not.toThrow(token);
    expect(revoked).toBe(1);
  });

  it.each([
    'descriptor validation failed',
    'redirect validation failed',
    'player validation failed',
    'inline events validation failed',
    'chunk events validation failed',
    'validation deadline expired',
    'validation request aborted',
  ])('revokes an issued share when %s', async (failure) => {
    const { runner } = githubRunner();
    let revokes = 0;

    const promise = publishReplayArtifact(input(), {
      runner,
      resolveAuthorization: async () => authorization,
      createArtifact: async (createInput) => {
        const hookInput = createInput as typeof createInput & {
          onShareCreated?: (value: typeof artifact) => void;
        };
        hookInput.onShareCreated?.(artifact);
        throw new Error(`validation: ${failure}`);
      },
      revokeArtifact: async () => {
        revokes += 1;
      },
    });

    await expect(promise).rejects.toThrow(`validation: ${failure}`);
    await expect(promise).rejects.not.toThrow(shareUrl);
    expect(revokes).toBe(1);
  });

  it.each([
    { name: 'missing', location: undefined },
    {
      name: 'mismatched',
      location: `https://api.rrweb.com/shares/${'b'.repeat(43)}`,
    },
  ])(
    'revokes once after a canonical share response has a $name Location header',
    async ({ location }) => {
      const { calls, runner } = githubRunner();
      const replay = locationFailureFetch({ location });

      const promise = publishReplayArtifact(input(), {
        runner,
        resolveAuthorization: async () => authorization,
        fetch: replay.fetch,
      });

      await expect(promise).rejects.toThrow(/^sharing:/i);
      await expect(promise).rejects.not.toThrow(shareUrl);
      expect(replay.requests.map((request) => request.method)).toEqual([
        'GET',
        'POST',
        'DELETE',
      ]);
      expect(calls).toHaveLength(1);
    },
  );

  it('reports the fixed combined error when invalid Location cleanup fails', async () => {
    const { runner } = githubRunner();
    const replay = locationFailureFetch({
      location: `https://api.rrweb.com/shares/${'b'.repeat(43)}`,
      revokeStatus: 500,
    });

    const promise = publishReplayArtifact(input(), {
      runner,
      resolveAuthorization: async () => authorization,
      fetch: replay.fetch,
    });

    await expect(promise).rejects.toThrow(
      /^Replay publication failed; cleanup: share revocation failed$/,
    );
    await expect(promise).rejects.not.toThrow(shareUrl);
    expect(replay.requests.map((request) => request.method)).toEqual([
      'GET',
      'POST',
      'DELETE',
    ]);
  });

  it.each(['not-a-url', `https://attacker.example/shares/${token}`])(
    'does not revoke an unsafe body URL %s',
    async (bodyUrl) => {
      const { runner } = githubRunner();
      const replay = locationFailureFetch({ location: bodyUrl, bodyUrl });

      const promise = publishReplayArtifact(input(), {
        runner,
        resolveAuthorization: async () => authorization,
        fetch: replay.fetch,
      });

      await expect(promise).rejects.toThrow(/^sharing:/i);
      await expect(promise).rejects.not.toThrow(bodyUrl);
      expect(replay.requests.map((request) => request.method)).toEqual([
        'GET',
        'POST',
      ]);
    },
  );

  it.each([204])(
    'preserves the sanitized PR error after revoke status %s',
    async (status) => {
      const { runner } = githubRunner({
        editError: new Error(`gh leaked ${shareUrl} ${privateApiKey}`),
      });
      const requests: Request[] = [];

      const promise = publishReplayArtifact(input(), {
        runner,
        resolveAuthorization: async () => authorization,
        createArtifact: async () => artifact,
        fetch: async (requestInput, init) => {
          requests.push(new Request(requestInput, init));
          return new Response(null, { status });
        },
      });

      await expect(promise).rejects.toThrow(/^github: command failed$/i);
      await expect(promise).rejects.not.toThrow(shareUrl);
      await expect(promise).rejects.not.toThrow(privateApiKey);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.method).toBe('DELETE');
      expect(requests[0]?.redirect).toBe('manual');
      expect(requests[0]?.headers.get('authorization')).toBe(
        `Bearer ${privateApiKey}`,
      );
    },
  );

  it('reports a fixed combined error when PR update and revocation fail', async () => {
    const privateBody = 'private PR body';
    const { runner } = githubRunner({
      body: privateBody,
      editError: new Error(`edit ${shareUrl} ${privateApiKey} ${privateBody}`),
    });

    const promise = publishReplayArtifact(input(), {
      runner,
      resolveAuthorization: async () => authorization,
      createArtifact: async () => artifact,
      revokeArtifact: async () => {
        throw new Error(`revoke ${shareUrl} ${privateApiKey} ${privateBody}`);
      },
    });

    await expect(promise).rejects.toThrow(
      /^Replay publication failed; cleanup: share revocation failed$/,
    );
    await expect(promise).rejects.not.toThrow(shareUrl);
    await expect(promise).rejects.not.toThrow(privateApiKey);
    await expect(promise).rejects.not.toThrow(privateBody);
  });

  it('keeps production credentials away from non-production API origins', async () => {
    const { runner } = githubRunner();
    let fetches = 0;

    const promise = publishReplayArtifact(
      input({ apiBaseUrl: 'https://unsafe.example' }),
      {
        runner,
        resolveAuthorization: async () => authorization,
        fetch: async () => {
          fetches += 1;
          throw new Error('must not fetch');
        },
      },
    );

    await expect(promise).rejects.toThrow(/^readiness:.*not permitted/i);
    expect(fetches).toBe(0);
  });

  it('retains prefix-only private credential rejection through the shared resolver', async () => {
    const { calls, runner } = githubRunner();
    let creates = 0;

    const promise = publishReplayArtifact(input(), {
      runner,
      resolveAuthorization: async () => ({
        ...authorization,
        bearerToken: await resolveRrwebCredential('private', {
          env: { RRWEB_PRIVATE_API_KEY: 'secret_key_rr_' },
        }),
      }),
      createArtifact: async () => {
        creates += 1;
        return artifact;
      },
    });

    await expect(promise).rejects.toThrow(/invalid rrweb credential/i);
    expect(creates).toBe(0);
    expect(calls).toHaveLength(1);
  });
});

describe('revokeReplayArtifact', () => {
  it('accepts status 204', async () => {
    let requested: Request | undefined;

    await revokeReplayArtifact({
      artifact,
      apiBaseUrl: 'https://api.rrweb.com',
      authorization,
      timeoutMs: 100,
      fetch: async (requestInput, init) => {
        requested = new Request(requestInput, init);
        return new Response(null, { status: 204 });
      },
    });

    expect(requested?.url).toBe(shareUrl);
    expect(requested?.method).toBe('DELETE');
    expect(requested?.redirect).toBe('manual');
    expect(requested?.signal.aborted).toBe(true);
  });

  it('accepts a 404 only after the link stops resolving anonymously', async () => {
    const requests: Request[] = [];

    await revokeReplayArtifact({
      artifact,
      apiBaseUrl: 'https://api.rrweb.com',
      authorization,
      timeoutMs: 100,
      fetch: async (requestInput, init) => {
        requests.push(new Request(requestInput, init));
        const hangingBody = new ReadableStream({ start: () => undefined });
        return new Response(hangingBody, { status: 404 });
      },
    });

    expect(requests.map((request) => request.method)).toEqual([
      'DELETE',
      'GET',
    ]);
    expect(requests[1]?.url).toBe(shareUrl);
    expect(requests[1]?.headers.get('authorization')).toBeNull();
    expect(requests[1]?.redirect).toBe('manual');
  });

  it('reports a 404 as unconfirmed when the link still resolves', async () => {
    const promise = revokeReplayArtifact({
      artifact,
      apiBaseUrl: 'https://api.rrweb.com',
      authorization,
      timeoutMs: 100,
      fetch: async (_requestInput, init) =>
        new Response(null, { status: init?.method === 'DELETE' ? 404 : 200 }),
    });

    await expect(promise).rejects.toThrow(/^cleanup: share revocation failed$/);
  });

  it.each([301, 401, 500])(
    'rejects status %s with a fixed error',
    async (status) => {
      let requested: Request | undefined;
      const promise = revokeReplayArtifact({
        artifact,
        apiBaseUrl: 'https://api.rrweb.com',
        authorization,
        timeoutMs: 100,
        fetch: async (requestInput, init) => {
          requested = new Request(requestInput, init);
          return new Response(`secret ${shareUrl}`, { status });
        },
      });

      await expect(promise).rejects.toThrow(
        /^cleanup: share revocation failed$/,
      );
      await expect(promise).rejects.not.toThrow(shareUrl);
      await expect(promise).rejects.not.toThrow(privateApiKey);
      expect(requested?.signal.aborted).toBe(true);
    },
  );

  it('sanitizes network failures', async () => {
    const promise = revokeReplayArtifact({
      artifact,
      apiBaseUrl: 'https://api.rrweb.com',
      authorization,
      timeoutMs: 100,
      fetch: async () => {
        throw new Error(`network ${shareUrl} ${privateApiKey}`);
      },
    });

    await expect(promise).rejects.toThrow(/^cleanup: share revocation failed$/);
    await expect(promise).rejects.not.toThrow(shareUrl);
    await expect(promise).rejects.not.toThrow(privateApiKey);
  });

  it('bounds a fetch that ignores abort', async () => {
    const started = Date.now();
    const promise = revokeReplayArtifact({
      artifact,
      apiBaseUrl: 'https://api.rrweb.com',
      authorization,
      timeoutMs: 10,
      fetch: async () => new Promise<Response>(() => undefined),
    });

    await expect(promise).rejects.toThrow(/^cleanup: share revocation failed$/);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('rejects a foreign share URL before fetch', async () => {
    let fetches = 0;
    const promise = revokeReplayArtifact({
      artifact: { ...artifact, url: `https://foreign.example/shares/${token}` },
      apiBaseUrl: 'https://api.rrweb.com',
      authorization,
      timeoutMs: 100,
      fetch: async () => {
        fetches += 1;
        return new Response(null, { status: 204 });
      },
    });

    await expect(promise).rejects.toThrow(/^cleanup: share revocation failed$/);
    expect(fetches).toBe(0);
  });

  it('rejects a production credential on an attacker origin before fetch', async () => {
    let fetches = 0;
    const promise = revokeReplayArtifact({
      artifact: {
        ...artifact,
        url: `https://attacker.example/shares/${token}`,
      },
      apiBaseUrl: 'https://attacker.example',
      authorization,
      timeoutMs: 100,
      fetch: async () => {
        fetches += 1;
        return new Response(null, { status: 204 });
      },
    });

    await expect(promise).rejects.toThrow(/^cleanup: share revocation failed$/);
    expect(fetches).toBe(0);
  });

  it('rejects an invalid authorization before fetch', async () => {
    let fetches = 0;
    const promise = revokeReplayArtifact({
      artifact,
      apiBaseUrl: 'https://api.rrweb.com',
      authorization: { ...authorization, bearerToken: '' },
      timeoutMs: 100,
      fetch: async () => {
        fetches += 1;
        return new Response(null, { status: 204 });
      },
    });

    await expect(promise).rejects.toThrow(/^cleanup: share revocation failed$/);
    expect(fetches).toBe(0);
  });

  it('allows a test credential on a literal loopback origin', async () => {
    let fetches = 0;
    await revokeReplayArtifact({
      artifact: {
        ...artifact,
        url: `https://127.0.0.1:8787/shares/${token}`,
      },
      apiBaseUrl: 'https://127.0.0.1:8787',
      authorization: {
        ...authorization,
        allowedApiOrigins: ['https://127.0.0.1:8787'],
      },
      timeoutMs: 100,
      fetch: async () => {
        fetches += 1;
        return new Response(null, { status: 204 });
      },
    });

    expect(fetches).toBe(1);
  });

  it('revokes a short s.rrweb.com share through DELETE on the API origin', async () => {
    const shortToken = '7kP9xM2vQ4nR8wL1tB5cHj';
    const requested: Array<{
      url: string;
      method: string;
      auth: string | null;
      userAgent: string | null;
    }> = [];
    await revokeReplayArtifact({
      artifact: {
        ...artifact,
        url: `https://s.rrweb.com/${shortToken}`,
      },
      apiBaseUrl: 'https://api.rrweb.com',
      authorization,
      timeoutMs: 100,
      fetch: async (input, init) => {
        const req = new Request(input, init);
        requested.push({
          url: req.url,
          method: req.method,
          auth: req.headers.get('authorization'),
          userAgent: req.headers.get('user-agent'),
        });
        return new Response(null, { status: 204 });
      },
    });

    expect(requested).toEqual([
      {
        url: `https://api.rrweb.com/shares/${shortToken}`,
        method: 'DELETE',
        auth: `Bearer ${authorization.bearerToken}`,
        userAgent: cliUserAgent,
      },
    ]);
  });

  it('confirms a missing short share on its own host without credentials', async () => {
    const shortToken = '7kP9xM2vQ4nR8wL1tB5cHj';
    const requested: Array<[string, string, string | null, string | null]> = [];
    await revokeReplayArtifact({
      artifact: { ...artifact, url: `https://s.rrweb.com/${shortToken}` },
      apiBaseUrl: 'https://api.rrweb.com',
      authorization,
      timeoutMs: 100,
      fetch: async (input, init) => {
        const request = new Request(input, init);
        requested.push([
          request.method,
          request.url,
          request.headers.get('authorization'),
          request.headers.get('user-agent'),
        ]);
        return new Response(null, { status: 404 });
      },
    });

    expect(requested).toEqual([
      [
        'DELETE',
        `https://api.rrweb.com/shares/${shortToken}`,
        `Bearer ${authorization.bearerToken}`,
        cliUserAgent,
      ],
      ['GET', `https://s.rrweb.com/${shortToken}`, null, cliUserAgent],
    ]);
  });
});
