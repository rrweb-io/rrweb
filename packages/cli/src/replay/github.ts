import { constants } from 'node:fs';
import { mkdtemp, open, rm, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { replayShareCreationResponseSchema } from './api-contracts.js';
import { replaceReplayBlock } from './pr-body.js';
import {
  runProcess,
  runProcessBeforeDeadline,
  type ProcessDeadline,
  type ProcessRunner,
} from './process.js';

const HELP_TEXT = `Usage: update-pr-replay [options]

Options:
  --artifact-file <path>
  --pr <number-or-url>
  --public-repository-approved
  --help
`;

const GITHUB_PULL_REQUEST_URL_PATTERN =
  /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\/([A-Za-z0-9._-]+)\/pull\/([1-9]\d*)$/;
const GITHUB_REPOSITORY_URL_PATTERN =
  /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\/([A-Za-z0-9._-]+)$/;

type RepositoryVisibility = 'PRIVATE' | 'INTERNAL' | 'PUBLIC';

export type UpdatePullRequestReplayInput = {
  artifactFile: string;
  pr?: string;
  publicRepositoryApproved: boolean;
};

export type UpdatePullRequestReplayDependencies = {
  runner?: ProcessRunner;
  deadline?: ProcessDeadline;
  removeTemporaryDirectory?: (path: string) => Promise<void>;
};

export class PullRequestReplayCleanupError extends Error {
  readonly pullRequestUpdated = true;

  constructor() {
    super('temporary body: unable to remove private directory');
    this.name = 'PullRequestReplayCleanupError';
  }
}

// The edit failed, and reading the PR back could not show whether GitHub saved
// the new body. The share may already be on the PR, so it must not be revoked.
export class PullRequestReplayUpdateUnconfirmedError extends Error {
  constructor() {
    super('github: pull request update could not be confirmed');
    this.name = 'PullRequestReplayUpdateUnconfirmedError';
  }
}

const READ_BACK_TIMEOUT_MS = 15_000;

async function pullRequestShowsArtifact(
  runner: ProcessRunner,
  pullRequestUrl: string,
  artifactUrl: string,
  now: () => number,
): Promise<boolean | undefined> {
  try {
    const stdout = await runGh(
      runner,
      ['pr', 'view', pullRequestUrl, '--json', 'body'],
      { expiresAtMs: now() + READ_BACK_TIMEOUT_MS, now },
    );
    const value: unknown = JSON.parse(stdout);
    if (!isRecord(value) || typeof value.body !== 'string') return undefined;
    return value.body.includes(artifactUrl);
  } catch {
    return undefined;
  }
}

export type PullRequestReplayFailedOperation =
  | 'github'
  | 'temporaryBody'
  | 'unknown';

const OPERATION_CLEANUP_MESSAGES = {
  github: 'github: command failed; temporary body: cleanup failed',
  temporaryBody:
    'temporary body: operation failed; temporary body: cleanup failed',
  unknown: 'Replay update failed; temporary body: cleanup failed',
} satisfies Record<PullRequestReplayFailedOperation, string>;

export class PullRequestReplayOperationCleanupError extends Error {
  readonly operationState: PullRequestReplayFailedOperation;

  constructor(operationState: PullRequestReplayFailedOperation) {
    super(OPERATION_CLEANUP_MESSAGES[operationState]);
    this.name = 'PullRequestReplayOperationCleanupError';
    this.operationState = operationState;
  }
}

type PullRequestDetails = {
  body: string;
  number: number;
  url: string;
};

const preflightBrand = Symbol('pull-request-replay-preflight');
const preflightRunners = new WeakMap<object, ProcessRunner>();

export type PullRequestReplayPreflight = {
  readonly [preflightBrand]: true;
  readonly selector: PullRequestSelector;
  readonly repository: RepositoryIdentity;
  readonly publicRepositoryApproved: boolean;
};

export type PreflightPullRequestReplayInput = {
  pr?: string;
  publicRepositoryApproved: boolean;
};

export type UpdatePullRequestReplayArtifactInput = {
  artifact: unknown;
  caption?: string;
  preflight: PullRequestReplayPreflight;
};

type PullRequestSelector =
  | { kind: 'current' }
  | { readonly kind: 'number'; readonly value: string; readonly number: number }
  | {
      readonly kind: 'url';
      readonly value: string;
      readonly number: number;
      readonly hostQualifiedRepository: string;
      readonly repositoryUrl: string;
    };

type CanonicalPullRequestUrl = {
  number: number;
  hostQualifiedRepository: string;
  repositoryUrl: string;
};

type RepositoryIdentity = {
  readonly url: string;
  readonly hostQualified: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function failedOperationState(
  error: unknown,
): PullRequestReplayFailedOperation {
  if (error instanceof Error && error.message.startsWith('github:')) {
    return 'github';
  }
  if (error instanceof Error && error.message.startsWith('temporary body:')) {
    return 'temporaryBody';
  }
  return 'unknown';
}

async function runGh(
  runner: ProcessRunner,
  args: readonly string[],
  deadline?: ProcessDeadline,
): Promise<string> {
  try {
    return (
      await (deadline === undefined
        ? runner('gh', args)
        : runProcessBeforeDeadline(runner, 'gh', args, deadline))
    ).stdout;
  } catch {
    throw new Error('github: command failed');
  }
}

function parseRepositoryDetails(
  stdout: string,
  expected?: RepositoryIdentity,
): { visibility: RepositoryVisibility; identity: RepositoryIdentity } {
  try {
    const value: unknown = JSON.parse(stdout);
    if (!isRecord(value)) {
      throw new Error('invalid response');
    }

    const visibility = value.visibility;
    if (
      visibility !== 'PRIVATE' &&
      visibility !== 'INTERNAL' &&
      visibility !== 'PUBLIC'
    ) {
      throw new Error('invalid visibility');
    }

    const repositoryUrl = value.url;
    if (typeof repositoryUrl !== 'string') {
      throw new Error('invalid repository URL');
    }
    const match = GITHUB_REPOSITORY_URL_PATTERN.exec(repositoryUrl);
    if (match?.[1] === undefined || match[2] === undefined) {
      throw new Error('invalid repository URL');
    }
    const identity = Object.freeze({
      url: repositoryUrl,
      hostQualified: `github.com/${match[1]}/${match[2]}`,
    });
    if (
      expected !== undefined &&
      (identity.url !== expected.url ||
        identity.hostQualified !== expected.hostQualified)
    ) {
      throw new Error('repository target mismatch');
    }

    return { visibility, identity };
  } catch {
    throw new Error('github: invalid repository response');
  }
}

function parsePullRequestNumber(value: string): number | undefined {
  if (!/^[1-9]\d*$/.test(value)) {
    return undefined;
  }
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : undefined;
}

function parseCanonicalPullRequestUrl(
  value: string,
): CanonicalPullRequestUrl | undefined {
  const match = GITHUB_PULL_REQUEST_URL_PATTERN.exec(value);
  if (
    match?.[1] === undefined ||
    match[2] === undefined ||
    match[3] === undefined
  ) {
    return undefined;
  }
  const number = parsePullRequestNumber(match[3]);
  return number === undefined
    ? undefined
    : {
        number,
        hostQualifiedRepository: `github.com/${match[1]}/${match[2]}`,
        repositoryUrl: `https://github.com/${match[1]}/${match[2]}`,
      };
}

function parsePullRequestSelector(
  value: string | undefined,
): PullRequestSelector {
  if (value === undefined) {
    return { kind: 'current' };
  }

  const normalized = value.trim();
  if (normalized !== value) {
    throw new Error(
      'arguments: --pr must be a positive number or canonical GitHub pull request URL',
    );
  }
  const number = parsePullRequestNumber(normalized);
  if (number !== undefined) {
    return { kind: 'number', value: normalized, number };
  }

  const url = parseCanonicalPullRequestUrl(normalized);
  if (url !== undefined) {
    return {
      kind: 'url',
      value: normalized,
      number: url.number,
      hostQualifiedRepository: url.hostQualifiedRepository,
      repositoryUrl: url.repositoryUrl,
    };
  }

  throw new Error(
    'arguments: --pr must be a positive number or canonical GitHub pull request URL',
  );
}

function parsePullRequestDetails(
  stdout: string,
  selector: PullRequestSelector,
  repository: RepositoryIdentity,
): PullRequestDetails {
  try {
    const value: unknown = JSON.parse(stdout);
    if (
      !isRecord(value) ||
      typeof value.body !== 'string' ||
      !Number.isSafeInteger(value.number) ||
      (value.number as number) <= 0 ||
      typeof value.url !== 'string' ||
      value.url.length === 0
    ) {
      throw new Error('invalid response');
    }

    const number = value.number as number;
    const url = parseCanonicalPullRequestUrl(value.url);
    if (
      url === undefined ||
      url.number !== number ||
      url.repositoryUrl !== repository.url ||
      url.hostQualifiedRepository !== repository.hostQualified ||
      (selector.kind !== 'current' && selector.number !== number) ||
      (selector.kind === 'url' && selector.value !== value.url)
    ) {
      throw new Error('pull request target mismatch');
    }

    return { body: value.body, number, url: value.url };
  } catch {
    throw new Error('github: invalid pull request response');
  }
}

async function readReplayArtifact(path: string) {
  let handle: FileHandle | undefined;

  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600) {
      throw new Error('invalid artifact file');
    }

    const raw = await handle.readFile({ encoding: 'utf8' });
    const parsed: unknown = JSON.parse(raw);
    const artifact = replayShareCreationResponseSchema.safeParse(parsed);
    if (!artifact.success) {
      throw new Error('invalid artifact content');
    }

    return artifact.data;
  } catch {
    throw new Error('artifact: expected a regular 0600 replay artifact file');
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function validateReplayArtifact(value: unknown) {
  const artifact = replayShareCreationResponseSchema.safeParse(value);
  if (!artifact.success) {
    throw new Error('artifact: replay artifact was invalid');
  }
  return artifact.data;
}

async function writePullRequestBody(path: string, body: string): Promise<void> {
  let handle: FileHandle | undefined;

  try {
    handle = await open(
      path,
      constants.O_CREAT |
        constants.O_EXCL |
        constants.O_WRONLY |
        constants.O_NOFOLLOW,
      0o600,
    );
    await handle.chmod(0o600);
    await handle.writeFile(body, { encoding: 'utf8' });
    await handle.sync();
  } catch {
    throw new Error('temporary body: unable to write pull request body');
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export async function preflightPullRequestReplay(
  input: PreflightPullRequestReplayInput,
  dependencies: Pick<
    UpdatePullRequestReplayDependencies,
    'runner' | 'deadline'
  > = {},
): Promise<PullRequestReplayPreflight> {
  const runner = dependencies.runner ?? runProcess;
  const selector = Object.freeze(parsePullRequestSelector(input.pr));
  const repoViewArgs = ['repo', 'view'];
  if (selector.kind === 'url') {
    repoViewArgs.push(selector.hostQualifiedRepository);
  }
  repoViewArgs.push('--json', 'visibility,url');
  const expectedRepository =
    selector.kind === 'url'
      ? Object.freeze({
          url: selector.repositoryUrl,
          hostQualified: selector.hostQualifiedRepository,
        })
      : undefined;
  const repository = parseRepositoryDetails(
    await runGh(runner, repoViewArgs, dependencies.deadline),
    expectedRepository,
  );

  if (repository.visibility === 'PUBLIC' && !input.publicRepositoryApproved) {
    throw new Error(
      'public repository: pass --public-repository-approved to publish a replay',
    );
  }

  const preflight = Object.freeze({
    [preflightBrand]: true as const,
    selector,
    repository: repository.identity,
    publicRepositoryApproved: input.publicRepositoryApproved,
  });
  preflightRunners.set(preflight, runner);
  return preflight;
}

async function updatePreflightedPullRequestReplay(
  preflight: PullRequestReplayPreflight,
  resolveArtifact: () => Promise<unknown> | unknown,
  dependencies: UpdatePullRequestReplayDependencies,
  caption?: string,
): Promise<void> {
  const runner = preflightRunners.get(preflight);
  if (!runner) {
    throw new Error('github: pull request visibility was not checked');
  }

  const removeTemporaryDirectory =
    dependencies.removeTemporaryDirectory ??
    ((path: string) => rm(path, { recursive: true, force: true }));
  const { repository, selector } = preflight;

  const prViewArgs = ['pr', 'view'];
  if (selector.kind !== 'current') {
    prViewArgs.push(selector.value);
  }
  prViewArgs.push('--json', 'body,number,url');
  const pullRequest = parsePullRequestDetails(
    await runGh(runner, prViewArgs, dependencies.deadline),
    selector,
    repository,
  );
  const artifact = validateReplayArtifact(await resolveArtifact());
  const body = replaceReplayBlock(pullRequest.body, artifact, caption);

  const refreshedRepository = parseRepositoryDetails(
    await runGh(
      runner,
      ['repo', 'view', repository.hostQualified, '--json', 'visibility,url'],
      dependencies.deadline,
    ),
    repository,
  );
  if (
    refreshedRepository.visibility === 'PUBLIC' &&
    !preflight.publicRepositoryApproved
  ) {
    throw new Error(
      'public repository: pass --public-repository-approved to publish a replay',
    );
  }

  let temporaryDirectory: string | undefined;
  let operationFailed = false;
  let operationError: unknown;
  let cleanupError: Error | undefined;
  try {
    try {
      temporaryDirectory = await mkdtemp(
        join(tmpdir(), 'rrweb-pr-replay-body-'),
      );
    } catch {
      throw new Error('temporary body: unable to create private directory');
    }

    const bodyFile = join(temporaryDirectory, 'body.md');
    await writePullRequestBody(bodyFile, body);
    try {
      await runGh(
        runner,
        ['pr', 'edit', pullRequest.url, '--body-file', bodyFile],
        dependencies.deadline,
      );
    } catch (editError) {
      // gh can fail after GitHub saved the body, so check before reporting.
      const attached = await pullRequestShowsArtifact(
        runner,
        pullRequest.url,
        artifact.url,
        dependencies.deadline?.now ?? Date.now,
      );
      if (attached === undefined) {
        throw new PullRequestReplayUpdateUnconfirmedError();
      }
      if (!attached) throw editError;
    }
  } catch (error) {
    operationFailed = true;
    operationError = error;
  } finally {
    if (temporaryDirectory !== undefined) {
      try {
        await removeTemporaryDirectory(temporaryDirectory);
      } catch {
        cleanupError = new Error(
          'temporary body: unable to remove private directory',
        );
      }
    }
  }

  if (
    operationFailed &&
    cleanupError !== undefined &&
    !(operationError instanceof PullRequestReplayUpdateUnconfirmedError)
  ) {
    throw new PullRequestReplayOperationCleanupError(
      failedOperationState(operationError),
    );
  }
  if (operationFailed) {
    throw operationError;
  }
  if (cleanupError !== undefined) {
    throw new PullRequestReplayCleanupError();
  }
}

export async function updatePullRequestReplayArtifact(
  input: UpdatePullRequestReplayArtifactInput,
  dependencies: UpdatePullRequestReplayDependencies = {},
): Promise<void> {
  await updatePreflightedPullRequestReplay(
    input.preflight,
    () => input.artifact,
    dependencies,
    input.caption,
  );
}

export async function updatePullRequestReplay(
  input: UpdatePullRequestReplayInput,
  dependencies: UpdatePullRequestReplayDependencies = {},
): Promise<void> {
  const preflight = await preflightPullRequestReplay(input, dependencies);
  await updatePreflightedPullRequestReplay(
    preflight,
    () => readReplayArtifact(input.artifactFile),
    dependencies,
  );
}

function requiredValue(value: string | undefined): string {
  if (!value?.trim()) {
    throw new Error('arguments: --artifact-file is required');
  }

  const normalized = value.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(normalized)) {
    throw new Error('arguments: --artifact-file must be a file path');
  }
  return normalized;
}

function optionalPullRequest(value: string | undefined): string | undefined {
  const selector = parsePullRequestSelector(value);
  return selector.kind === 'current' ? undefined : selector.value;
}

function parseCommandLine(args: string[]): UpdatePullRequestReplayInput {
  try {
    const values = parseArgs({
      args,
      options: {
        'artifact-file': { type: 'string' },
        pr: { type: 'string' },
        'public-repository-approved': { type: 'boolean' },
        help: { type: 'boolean' },
      },
      strict: true,
      allowPositionals: false,
    }).values;

    return {
      artifactFile: requiredValue(values['artifact-file']),
      pr: optionalPullRequest(values.pr),
      publicRepositoryApproved: values['public-repository-approved'] === true,
    };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('arguments:')) {
      throw error;
    }
    throw new Error('arguments: invalid command line');
  }
}

async function main(args: string[]): Promise<void> {
  if (args.includes('--help')) {
    process.stdout.write(HELP_TEXT);
    return;
  }

  await updatePullRequestReplay(parseCommandLine(args));
  process.stdout.write('Pull request replay updated.\n');
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    const message =
      error instanceof Error ? error.message : 'Replay update failed';
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
