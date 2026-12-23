import { spawn } from 'node:child_process';
import {
  chmod,
  lstat,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vite-plus/test';
import { runProcess, type ProcessRunner } from './process.js';
import {
  PullRequestReplayOperationCleanupError,
  preflightPullRequestReplay,
  updatePullRequestReplay,
  updatePullRequestReplayArtifact,
} from './github.js';

const cliPath = fileURLToPath(new URL('./github.ts', import.meta.url));
const token = 'a'.repeat(43);
const artifact = {
  recordingId: '550e8400-e29b-41d4-a716-446655440000',
  url: `https://api.rrweb.com/shares/${token}`,
  expiresAt: 1_769_990_400,
};

type ProcessCall = {
  command: string;
  args: readonly string[];
};

async function createArtifactFile(
  directory: string,
  value: unknown = artifact,
): Promise<string> {
  const path = join(directory, 'artifact.json');
  await writeFile(path, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  await chmod(path, 0o600);
  return path;
}

function successfulRunner(options: {
  visibility: 'PRIVATE' | 'INTERNAL' | 'PUBLIC';
  repoUrl?: string;
  refreshVisibility?: 'PRIVATE' | 'INTERNAL' | 'PUBLIC';
  refreshRepoUrl?: string;
  body?: string;
  prNumber?: number;
  prUrl?: string;
  inspectEdit?: (path: string) => Promise<void>;
}): { calls: ProcessCall[]; runner: ProcessRunner } {
  const calls: ProcessCall[] = [];
  let repoViews = 0;
  const runner: ProcessRunner = async (command, args) => {
    calls.push({ command, args: [...args] });

    if (args[0] === 'repo') {
      const isRefresh = repoViews > 0;
      repoViews += 1;
      const requestedRepository =
        args[2]?.startsWith('github.com/') === true
          ? `https://${args[2]}`
          : 'https://github.com/rrweb-cloud/backend';
      return {
        stdout: JSON.stringify({
          visibility: isRefresh
            ? options.refreshVisibility ?? options.visibility
            : options.visibility,
          url: isRefresh
            ? options.refreshRepoUrl ?? options.repoUrl ?? requestedRepository
            : options.repoUrl ?? requestedRepository,
        }),
        stderr: '',
      };
    }
    if (args[0] === 'pr' && args[1] === 'view') {
      return {
        stdout: JSON.stringify({
          body: options.body ?? '# Summary\n',
          number: options.prNumber ?? 186,
          url:
            options.prUrl ?? 'https://github.com/rrweb-cloud/backend/pull/186',
        }),
        stderr: '',
      };
    }
    if (args[0] === 'pr' && args[1] === 'edit') {
      const bodyFileIndex = args.indexOf('--body-file');
      const bodyFile = args[bodyFileIndex + 1];
      if (bodyFileIndex === -1 || bodyFile === undefined) {
        throw new Error('test runner received no body file');
      }
      await options.inspectEdit?.(bodyFile);
      return { stdout: '', stderr: '' };
    }

    throw new Error('test runner received an unexpected command');
  };

  return { calls, runner };
}

async function runCli(args: string[]): Promise<{
  code: number | null;
  stdout: string;
  stderr: string;
}> {
  const child = spawn('bun', [cliPath, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });

  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  return { code, stdout, stderr };
}

describe('updatePullRequestReplay', () => {
  it('freezes the preflight selector so its checked target cannot be changed', async () => {
    const pr = 'https://github.com/acme/widgets/pull/42';
    const { runner } = successfulRunner({ visibility: 'PRIVATE' });
    const preflight = await preflightPullRequestReplay(
      { pr, publicRepositoryApproved: false },
      { runner },
    );
    const selector = preflight.selector as {
      value?: string;
      hostQualifiedRepository?: string;
    };

    expect(() => {
      selector.value = 'https://github.com/other/repository/pull/99';
    }).toThrow(TypeError);
    expect(() => {
      selector.hostQualifiedRepository = 'github.com/other/repository';
    }).toThrow(TypeError);
  });

  it('binds an in-memory update to the runner that performed preflight', async () => {
    const { calls, runner } = successfulRunner({ visibility: 'PRIVATE' });
    const preflight = await preflightPullRequestReplay(
      { pr: '186', publicRepositoryApproved: false },
      { runner },
    );
    let alternateCalls = 0;

    await updatePullRequestReplayArtifact(
      { artifact, preflight },
      {
        runner: async () => {
          alternateCalls += 1;
          throw new Error('alternate runner must not be used');
        },
      },
    );

    expect(alternateCalls).toBe(0);
    expect(calls.map(({ args }) => args.slice(0, 2))).toEqual([
      ['repo', 'view'],
      ['pr', 'view'],
      ['repo', 'view'],
      ['pr', 'edit'],
    ]);
  });

  it.each([
    { name: 'current selector', pr: undefined },
    { name: 'numeric selector', pr: '186' },
  ])('rejects a $name PR returned from another repository', async ({ pr }) => {
    const { calls, runner } = successfulRunner({
      visibility: 'PRIVATE',
      repoUrl: 'https://github.com/rrweb-cloud/backend',
      prUrl: 'https://github.com/other/repository/pull/186',
    });
    const preflight = await preflightPullRequestReplay(
      { pr, publicRepositoryApproved: false },
      { runner },
    );

    const promise = updatePullRequestReplayArtifact({ artifact, preflight });

    await expect(promise).rejects.toThrow(/^github:/i);
    expect(calls).toHaveLength(2);
    expect(calls.some(({ args }) => args[1] === 'edit')).toBe(false);
  });

  it('rejects a URL selector when repository lookup returns another identity', async () => {
    const pr = 'https://github.com/acme/widgets/pull/42';
    const { calls, runner } = successfulRunner({
      visibility: 'PRIVATE',
      repoUrl: 'https://github.com/other/repository',
      prNumber: 42,
      prUrl: pr,
    });

    const promise = preflightPullRequestReplay(
      { pr, publicRepositoryApproved: false },
      { runner },
    );

    await expect(promise).rejects.toThrow(/^github:/i);
    await expect(promise).rejects.not.toThrow(pr);
    expect(calls).toHaveLength(1);
  });

  it('refuses a PRIVATE to PUBLIC transition before body write or edit', async () => {
    let edits = 0;
    const { calls, runner } = successfulRunner({
      visibility: 'PRIVATE',
      refreshVisibility: 'PUBLIC',
      inspectEdit: async () => {
        edits += 1;
      },
    });
    const preflight = await preflightPullRequestReplay(
      { publicRepositoryApproved: false },
      { runner },
    );

    const promise = updatePullRequestReplayArtifact({ artifact, preflight });

    await expect(promise).rejects.toThrow(/public repository/i);
    await expect(promise).rejects.not.toThrow(artifact.url);
    expect(edits).toBe(0);
    expect(calls.map(({ args }) => args.slice(0, 2))).toEqual([
      ['repo', 'view'],
      ['pr', 'view'],
      ['repo', 'view'],
    ]);
  });

  it('rejects a repository identity switch during refreshed authorization', async () => {
    const { calls, runner } = successfulRunner({
      visibility: 'PRIVATE',
      repoUrl: 'https://github.com/rrweb-cloud/backend',
      refreshRepoUrl: 'https://github.com/other/repository',
    });
    const preflight = await preflightPullRequestReplay(
      { publicRepositoryApproved: false },
      { runner },
    );

    const promise = updatePullRequestReplayArtifact({ artifact, preflight });

    await expect(promise).rejects.toThrow(/^github:/i);
    expect(calls).toHaveLength(3);
    expect(calls.some(({ args }) => args[1] === 'edit')).toBe(false);
  });

  it.each(['PRIVATE', 'INTERNAL'] as const)(
    'updates a %s repository once through a 0600 body file',
    async (visibility) => {
      const directory = await mkdtemp(join(tmpdir(), 'rrweb-pr-update-test-'));
      const artifactFile = await createArtifactFile(directory);
      let bodyFile = '';
      let editedBody = '';
      let bodyMode = 0;
      const { calls, runner } = successfulRunner({
        visibility,
        inspectEdit: async (path) => {
          bodyFile = path;
          editedBody = await readFile(path, 'utf8');
          bodyMode = (await lstat(path)).mode & 0o777;
        },
      });

      try {
        await updatePullRequestReplay(
          {
            artifactFile,
            pr: visibility === 'PRIVATE' ? '186' : undefined,
            publicRepositoryApproved: false,
          },
          { runner },
        );

        expect(calls.map(({ command }) => command)).toEqual([
          'gh',
          'gh',
          'gh',
          'gh',
        ]);
        expect(calls[0]?.args).toEqual([
          'repo',
          'view',
          '--json',
          'visibility,url',
        ]);
        expect(calls[1]?.args).toEqual(
          visibility === 'PRIVATE'
            ? ['pr', 'view', '186', '--json', 'body,number,url']
            : ['pr', 'view', '--json', 'body,number,url'],
        );
        expect(calls[2]?.args).toEqual([
          'repo',
          'view',
          'github.com/rrweb-cloud/backend',
          '--json',
          'visibility,url',
        ]);
        expect(calls[3]?.args.slice(0, 4)).toEqual([
          'pr',
          'edit',
          'https://github.com/rrweb-cloud/backend/pull/186',
          '--body-file',
        ]);
        expect(editedBody).toContain(
          `[Watch the rrweb replay](${artifact.url})`,
        );
        expect(editedBody.match(/<!-- rrweb-replay:start -->/g)).toHaveLength(
          1,
        );
        expect(bodyMode).toBe(0o600);
        await expect(lstat(bodyFile)).rejects.toThrow();
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  it('refuses a public repository before reading the artifact or viewing the pull request', async () => {
    const secretPath = join(
      tmpdir(),
      'missing-artifact-with-secret-token-value.json',
    );
    const { calls, runner } = successfulRunner({ visibility: 'PUBLIC' });

    const promise = updatePullRequestReplay(
      {
        artifactFile: secretPath,
        publicRepositoryApproved: false,
      },
      { runner },
    );

    await expect(promise).rejects.toThrow(/public repository/i);
    await expect(promise).rejects.not.toThrow(secretPath);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual([
      'repo',
      'view',
      '--json',
      'visibility,url',
    ]);
  });

  it('updates a public repository only with explicit approval', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'rrweb-pr-update-test-'));
    const artifactFile = await createArtifactFile(directory);
    const { calls, runner } = successfulRunner({ visibility: 'PUBLIC' });

    try {
      await updatePullRequestReplay(
        {
          artifactFile,
          publicRepositoryApproved: true,
        },
        { runner },
      );

      expect(
        calls.filter(({ args }) => args[0] === 'pr' && args[1] === 'edit'),
      ).toHaveLength(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('uses a matching canonical URL for cross-repository view and edit', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'rrweb-pr-update-test-'));
    const artifactFile = await createArtifactFile(directory);
    const prUrl = 'https://github.com/acme/widgets/pull/42';
    const { calls, runner } = successfulRunner({
      visibility: 'PRIVATE',
      prNumber: 42,
      prUrl,
    });

    try {
      await updatePullRequestReplay(
        {
          artifactFile,
          pr: prUrl,
          publicRepositoryApproved: false,
        },
        { runner },
      );

      expect(calls[0]?.args).toEqual([
        'repo',
        'view',
        'github.com/acme/widgets',
        '--json',
        'visibility,url',
      ]);
      expect(calls[1]?.args).toEqual([
        'pr',
        'view',
        prUrl,
        '--json',
        'body,number,url',
      ]);
      expect(calls[2]?.args).toEqual([
        'repo',
        'view',
        'github.com/acme/widgets',
        '--json',
        'visibility,url',
      ]);
      expect(calls[3]?.args.slice(0, 4)).toEqual([
        'pr',
        'edit',
        prUrl,
        '--body-file',
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('refuses a public cross-repository URL before pull request or artifact work', async () => {
    const artifactFile = join(
      tmpdir(),
      'missing-cross-repository-secret-artifact.json',
    );
    const prUrl = 'https://github.com/acme/widgets/pull/42';
    const { calls, runner } = successfulRunner({ visibility: 'PUBLIC' });

    const promise = updatePullRequestReplay(
      {
        artifactFile,
        pr: prUrl,
        publicRepositoryApproved: false,
      },
      { runner },
    );

    await expect(promise).rejects.toThrow(/public repository/i);
    await expect(promise).rejects.not.toThrow(artifactFile);
    await expect(promise).rejects.not.toThrow(prUrl);
    expect(calls).toEqual([
      {
        command: 'gh',
        args: [
          'repo',
          'view',
          'github.com/acme/widgets',
          '--json',
          'visibility,url',
        ],
      },
    ]);
  });

  it('updates a public cross-repository URL with explicit approval', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'rrweb-pr-update-test-'));
    const artifactFile = await createArtifactFile(directory);
    const prUrl = 'https://github.com/acme/widgets/pull/42';
    const { calls, runner } = successfulRunner({
      visibility: 'PUBLIC',
      prNumber: 42,
      prUrl,
    });

    try {
      await updatePullRequestReplay(
        {
          artifactFile,
          pr: prUrl,
          publicRepositoryApproved: true,
        },
        { runner },
      );

      expect(calls[0]?.args).toEqual([
        'repo',
        'view',
        'github.com/acme/widgets',
        '--json',
        'visibility,url',
      ]);
      expect(calls[1]?.args[2]).toBe(prUrl);
      expect(calls[2]?.args).toEqual([
        'repo',
        'view',
        'github.com/acme/widgets',
        '--json',
        'visibility,url',
      ]);
      expect(calls[3]?.args[2]).toBe(prUrl);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects a returned pull request URL whose number does not match', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'rrweb-pr-update-test-'));
    const artifactFile = await createArtifactFile(directory);
    const { calls, runner } = successfulRunner({
      visibility: 'PRIVATE',
      prNumber: 186,
      prUrl: 'https://github.com/rrweb-cloud/backend/pull/187',
    });

    try {
      const promise = updatePullRequestReplay(
        {
          artifactFile,
          pr: '186',
          publicRepositoryApproved: false,
        },
        { runner },
      );

      await expect(promise).rejects.toThrow(/^github:/i);
      expect(calls).toHaveLength(2);
      expect(
        calls.filter(({ args }) => args[0] === 'pr' && args[1] === 'edit'),
      ).toHaveLength(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects a returned URL that does not exactly match the requested target', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'rrweb-pr-update-test-'));
    const artifactFile = await createArtifactFile(directory);
    const requestedUrl = 'https://github.com/acme/widgets/pull/42';
    const returnedUrl = `${requestedUrl}?private=secret`;
    const { calls, runner } = successfulRunner({
      visibility: 'PRIVATE',
      prNumber: 42,
      prUrl: returnedUrl,
    });

    try {
      const promise = updatePullRequestReplay(
        {
          artifactFile,
          pr: requestedUrl,
          publicRepositoryApproved: false,
        },
        { runner },
      );

      await expect(promise).rejects.toThrow(/^github:/i);
      await expect(promise).rejects.not.toThrow(returnedUrl);
      expect(calls).toHaveLength(2);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each([
    'feature/replay',
    'https://github.com/acme/widgets/pull/42?notification=secret',
    'https://user@github.com/acme/widgets/pull/42',
    'https://github.com/acme/widgets/pull/42/player',
    ' https://github.com/acme/widgets/pull/42',
  ])(
    'rejects malformed pull request selector %s before gh runs',
    async (pr) => {
      const { calls, runner } = successfulRunner({ visibility: 'PRIVATE' });

      const promise = updatePullRequestReplay(
        {
          artifactFile: join(tmpdir(), 'unused-artifact.json'),
          pr,
          publicRepositoryApproved: false,
        },
        { runner },
      );

      await expect(promise).rejects.toThrow(/^arguments:.*--pr/i);
      await expect(promise).rejects.not.toThrow(pr);
      expect(calls).toHaveLength(0);
    },
  );

  it('rejects malformed markers without editing the pull request', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'rrweb-pr-update-test-'));
    const artifactFile = await createArtifactFile(directory);
    const { calls, runner } = successfulRunner({
      visibility: 'PRIVATE',
      body: '<!-- rrweb-replay:start -->\nbroken',
    });

    try {
      const promise = updatePullRequestReplay(
        { artifactFile, publicRepositoryApproved: false },
        { runner },
      );

      await expect(promise).rejects.toThrow(/marker/i);
      await expect(promise).rejects.not.toThrow(artifact.url);
      expect(
        calls.filter(({ args }) => args[0] === 'pr' && args[1] === 'edit'),
      ).toHaveLength(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects a symlink artifact file', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'rrweb-pr-update-test-'));
    const target = await createArtifactFile(directory);
    const artifactFile = join(directory, 'artifact-link.json');
    await symlink(target, artifactFile);
    const { calls, runner } = successfulRunner({ visibility: 'PRIVATE' });

    try {
      const promise = updatePullRequestReplay(
        { artifactFile, publicRepositoryApproved: false },
        { runner },
      );

      await expect(promise).rejects.toThrow(/^artifact:/i);
      await expect(promise).rejects.not.toThrow(artifactFile);
      await expect(promise).rejects.not.toThrow(artifact.url);
      expect(calls).toHaveLength(2);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects an artifact file that is not mode 0600', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'rrweb-pr-update-test-'));
    const artifactFile = await createArtifactFile(directory);
    await chmod(artifactFile, 0o640);
    const { calls, runner } = successfulRunner({ visibility: 'INTERNAL' });

    try {
      const promise = updatePullRequestReplay(
        { artifactFile, publicRepositoryApproved: false },
        { runner },
      );

      await expect(promise).rejects.toThrow(/^artifact:/i);
      await expect(promise).rejects.not.toThrow(artifactFile);
      await expect(promise).rejects.not.toThrow(artifact.url);
      expect(calls).toHaveLength(2);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each([
    ['https://s.rrweb.com', true],
    ['https://example.invalid', false],
    ['https://api.rrweb.com', false],
  ])('accepts a root-path share link on %s: %s', async (origin, accepted) => {
    const directory = await mkdtemp(join(tmpdir(), 'rrweb-pr-update-test-'));
    const artifactFile = join(directory, 'artifact.json');
    const url = `${origin}/7kP9xM2vQ4nR8wL1tB5cHj`;
    await writeFile(artifactFile, JSON.stringify({ ...artifact, url }), {
      mode: 0o600,
    });
    await chmod(artifactFile, 0o600);
    const { runner } = successfulRunner({ visibility: 'PRIVATE' });

    try {
      const promise = updatePullRequestReplay(
        { artifactFile, publicRepositoryApproved: false },
        { runner },
      );
      if (accepted) await expect(promise).resolves.not.toThrow();
      else await expect(promise).rejects.toThrow(/^artifact:/i);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects malformed artifact content without exposing it', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'rrweb-pr-update-test-'));
    const artifactFile = join(directory, 'artifact.json');
    const malformed = `not-json ${artifact.url}`;
    await writeFile(artifactFile, malformed, { mode: 0o600 });
    await chmod(artifactFile, 0o600);
    const { calls, runner } = successfulRunner({ visibility: 'PRIVATE' });

    try {
      const promise = updatePullRequestReplay(
        { artifactFile, publicRepositoryApproved: false },
        { runner },
      );

      await expect(promise).rejects.toThrow(/^artifact:/i);
      await expect(promise).rejects.not.toThrow(malformed);
      await expect(promise).rejects.not.toThrow(artifact.url);
      expect(calls).toHaveLength(2);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('removes the temporary body file and redacts content when gh edit fails', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'rrweb-pr-update-test-'));
    const artifactFile = await createArtifactFile(directory);
    let bodyFile = '';
    const { calls, runner: baseRunner } = successfulRunner({
      visibility: 'PRIVATE',
      body: '# Summary\n\nprivate pull request details',
    });
    const runner: ProcessRunner = async (command, args) => {
      if (args[0] === 'pr' && args[1] === 'edit') {
        const bodyFileIndex = args.indexOf('--body-file');
        bodyFile = args[bodyFileIndex + 1] ?? '';
        expect(await readFile(bodyFile, 'utf8')).toContain(artifact.url);
        throw new Error(
          `gh failed ${artifact.url} private pull request details ${token}`,
        );
      }
      return baseRunner(command, args);
    };

    try {
      const promise = updatePullRequestReplay(
        { artifactFile, publicRepositoryApproved: false },
        { runner },
      );

      await expect(promise).rejects.toThrow(/^github:/i);
      await expect(promise).rejects.not.toThrow(artifact.url);
      await expect(promise).rejects.not.toThrow(token);
      await expect(promise).rejects.not.toThrow('private pull request details');
      await expect(lstat(bodyFile)).rejects.toThrow();
      expect(
        calls.filter(({ args }) => args[0] === 'pr' && args[1] === 'edit'),
      ).toHaveLength(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('reports both edit and cleanup failures without leaking private data', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'rrweb-pr-update-test-'));
    const artifactFile = await createArtifactFile(directory);
    const privateBody = 'private pull request details';
    let bodyFile = '';
    let cleanupDirectory = '';
    const { runner: baseRunner } = successfulRunner({
      visibility: 'PRIVATE',
      body: privateBody,
    });
    const runner: ProcessRunner = async (command, args) => {
      if (args[0] === 'pr' && args[1] === 'edit') {
        const bodyFileIndex = args.indexOf('--body-file');
        bodyFile = args[bodyFileIndex + 1] ?? '';
        throw new Error(`gh failed ${artifact.url} ${privateBody}`);
      }
      return baseRunner(command, args);
    };

    try {
      const promise = updatePullRequestReplay(
        { artifactFile, publicRepositoryApproved: false },
        {
          runner,
          removeTemporaryDirectory: async (path) => {
            cleanupDirectory = path;
            throw new Error(
              `cleanup failed ${path} ${artifact.url} ${privateBody}`,
            );
          },
        },
      );

      await expect(promise).rejects.toThrow(
        /^github: command failed; temporary body: cleanup failed$/i,
      );
      await expect(promise).rejects.toBeInstanceOf(
        PullRequestReplayOperationCleanupError,
      );
      await expect(promise).rejects.toMatchObject({
        name: 'PullRequestReplayOperationCleanupError',
        operationState: 'github',
      });
      await expect(promise).rejects.not.toThrow(artifact.url);
      await expect(promise).rejects.not.toThrow(token);
      await expect(promise).rejects.not.toThrow(privateBody);
      await expect(promise).rejects.not.toThrow(bodyFile);
      expect(cleanupDirectory).toBe(dirname(bodyFile));
    } finally {
      if (cleanupDirectory !== '') {
        await rm(cleanupDirectory, { recursive: true, force: true });
      }
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('redacts malformed gh responses', async () => {
    const secret = `private response ${artifact.url}`;
    const runner: ProcessRunner = async (_command, args) => ({
      stdout:
        args[0] === 'repo' ? JSON.stringify({ visibility: 'PRIVATE' }) : secret,
      stderr: '',
    });

    const promise = updatePullRequestReplay(
      {
        artifactFile: join(tmpdir(), 'unused-artifact.json'),
        publicRepositoryApproved: false,
      },
      { runner },
    );

    await expect(promise).rejects.toThrow(/^github:/i);
    await expect(promise).rejects.not.toThrow(secret);
    await expect(promise).rejects.not.toThrow(artifact.url);
  });
});

describe('runProcess', () => {
  it('passes arguments without shell evaluation', async () => {
    const argument = 'literal; printf shell-was-used';
    const result = await runProcess(process.execPath, [
      '-e',
      'process.stdout.write(process.argv[1])',
      argument,
    ]);

    expect(result.stdout).toBe(argument);
    expect(result.stderr).toBe('');
  });

  it('terminates a real child when its execution signal is aborted', async () => {
    const temporaryDirectory = await mkdtemp(
      join(tmpdir(), 'rrweb-process-abort-'),
    );
    const pidFile = join(temporaryDirectory, 'pid');
    let childPid: number | undefined;
    try {
      const controller = new AbortController();
      const execution = runProcess(
        process.execPath,
        [
          '-e',
          "require('node:fs').writeFileSync(process.argv[1], String(process.pid)); process.stdout.write('private stdout'); process.stderr.write('private stderr'); setInterval(() => {}, 1_000)",
          pidFile,
        ],
        { signal: controller.signal },
      );
      execution.catch(() => undefined);

      for (let attempt = 0; attempt < 100; attempt += 1) {
        const pid = Number(await readFile(pidFile, 'utf8').catch(() => ''));
        // The file is empty until the child writes to it, and killing PID 0
        // would kill this test run's own process group.
        if (pid > 0) {
          childPid = pid;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(childPid).toBeTypeOf('number');
      controller.abort();

      const settled = await Promise.race([
        execution.then(
          () => true,
          () => true,
        ),
        new Promise<boolean>((resolve) =>
          setTimeout(() => resolve(false), 250),
        ),
      ]);
      expect(settled).toBe(true);
      await expect(execution).rejects.toThrow(/^process: command failed$/);
      await expect(execution).rejects.not.toThrow(
        /private stdout|private stderr/,
      );

      let childIsRunning = true;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        try {
          process.kill(childPid as number, 0);
          await new Promise((resolve) => setTimeout(resolve, 10));
        } catch {
          childIsRunning = false;
          break;
        }
      }
      expect(childIsRunning).toBe(false);
    } finally {
      if (childPid !== undefined) {
        try {
          process.kill(childPid, 'SIGKILL');
        } catch {
          // The expected path already terminated the child.
        }
      }
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  });
});

describe('update-pr-replay CLI', () => {
  it('prints help without running gh', async () => {
    const result = await runCli(['--help']);

    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('--artifact-file <path>');
    expect(result.stdout).toContain('--pr <number-or-url>');
    expect(result.stdout).toContain('--public-repository-approved');
    expect(result.stdout).toContain('--help');
    expect(result.stdout).not.toContain('--url');
    expect(result.stdout).not.toContain('api-key');
  });

  it('does not echo an accidental positional artifact URL', async () => {
    const result = await runCli([artifact.url]);

    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/^arguments:/i);
    expect(result.stderr).not.toContain(artifact.url);
    expect(result.stdout).toBe('');
  });

  it('does not echo unknown option content', async () => {
    const secret = `secret-${token}`;
    const result = await runCli([`--api-key=${secret}`]);

    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/^arguments:/i);
    expect(result.stderr).not.toContain(secret);
    expect(result.stdout).toBe('');
  });

  it('rejects a pull request selector that could become a gh option', async () => {
    const result = await runCli([
      '--artifact-file',
      '/unused/artifact.json',
      '--pr=--repo',
    ]);

    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/^arguments:.*--pr/i);
    expect(result.stderr).not.toContain('/unused/artifact.json');
    expect(result.stdout).toBe('');
  });

  it('rejects a branch selector before running gh', async () => {
    const result = await runCli([
      '--artifact-file',
      '/unused/artifact.json',
      '--pr',
      'feature/replay',
    ]);

    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/^arguments:.*--pr/i);
    expect(result.stderr).not.toContain('/unused/artifact.json');
    expect(result.stdout).toBe('');
  });
});
