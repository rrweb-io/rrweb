import {
  createReplayShare,
  revokeReplayArtifact,
  ReplayRevocationUnconfirmedError,
  type RevokeReplayArtifactInput,
} from './share.js';
export {
  revokeReplayArtifact,
  ReplayRevocationUnconfirmedError,
  type RevokeReplayArtifactInput,
} from './share.js';
import { validateReplayCaption } from './pr-body.js';
import type { ResolvedAuthorization } from '../auth/types.js';
import type { ProcessDeadline, ProcessRunner } from './process.js';
import {
  resolveReplayApiOrigin,
  type CreateReplayArtifactInput,
  type ReplayArtifact,
} from './replay-api.js';
import {
  PullRequestReplayCleanupError,
  PullRequestReplayOperationCleanupError,
  PullRequestReplayUpdateUnconfirmedError,
  preflightPullRequestReplay,
  updatePullRequestReplayArtifact,
  type UpdatePullRequestReplayDependencies,
} from './github.js';

const DEFAULT_REVOCATION_TIMEOUT_MS = 5_000;

export type PublishReplayArtifactInput = {
  recordingId: string;
  caption?: string;
  pr?: string;
  publicRepositoryApproved: boolean;
  apiBaseUrl: string;
  expiresInSeconds: number;
  timeoutMs: number;
};

export type PublishReplayArtifactDependencies = {
  runner?: ProcessRunner;
  resolveAuthorization: (apiOrigin: string) => Promise<ResolvedAuthorization>;
  createArtifact?: (
    input: CreateReplayArtifactInput,
  ) => Promise<ReplayArtifact>;
  revokeArtifact?: (input: RevokeReplayArtifactInput) => Promise<void>;
  fetch?: typeof globalThis.fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  now?: () => number;
  removeTemporaryDirectory?: (path: string) => Promise<void>;
  revocationTimeoutMs?: number;
  onShareCreated?: (artifact: ReplayArtifact) => void | Promise<void>;
};

function createWorkflowDeadline(
  timeoutMs: number,
  now: () => number,
): ProcessDeadline {
  const startedAtMs = now();
  const expiresAtMs = startedAtMs + timeoutMs;
  if (
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0 ||
    !Number.isFinite(startedAtMs) ||
    !Number.isFinite(expiresAtMs)
  ) {
    throw new Error('readiness: workflow deadline was invalid');
  }
  return Object.freeze({ expiresAtMs, now });
}

function remainingWorkflowMs(deadline: ProcessDeadline): number {
  const remaining = deadline.expiresAtMs - deadline.now();
  if (!Number.isFinite(remaining) || remaining <= 0) {
    throw new Error('readiness: timed out at the workflow deadline');
  }
  return remaining;
}

export async function publishReplayArtifact(
  input: PublishReplayArtifactInput,
  dependencies: PublishReplayArtifactDependencies,
): Promise<void> {
  validateReplayCaption(input.caption);
  const fetch = dependencies.fetch ?? globalThis.fetch;
  const now = dependencies.now ?? Date.now;
  const sleep =
    dependencies.sleep ??
    ((milliseconds: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  const deadline = createWorkflowDeadline(input.timeoutMs, now);
  const preflight = await preflightPullRequestReplay(
    {
      pr: input.pr,
      publicRepositoryApproved: input.publicRepositoryApproved,
    },
    { runner: dependencies.runner, deadline },
  );
  const authorization = await dependencies.resolveAuthorization(
    input.apiBaseUrl,
  );
  resolveReplayApiOrigin({
    apiBaseUrl: input.apiBaseUrl,
    authorization,
  });
  let issuedArtifact: ReplayArtifact | undefined;
  try {
    const artifact = await createReplayShare(
      {
        recordingId: input.recordingId,
        apiBaseUrl: input.apiBaseUrl,
        expiresInSeconds: input.expiresInSeconds,
        deadlineMs: remainingWorkflowMs(deadline),
        authorization,
        fetch,
        sleep,
        now,
        onShareCreated: dependencies.onShareCreated,
      },
      dependencies,
    );
    issuedArtifact = artifact;

    const updaterDependencies: UpdatePullRequestReplayDependencies = {
      runner: dependencies.runner,
      deadline,
      removeTemporaryDirectory: dependencies.removeTemporaryDirectory,
    };
    await updatePullRequestReplayArtifact(
      { artifact, preflight, caption: input.caption },
      updaterDependencies,
    );
  } catch (publicationError) {
    if (
      publicationError instanceof PullRequestReplayCleanupError ||
      publicationError instanceof PullRequestReplayUpdateUnconfirmedError
    ) {
      throw publicationError;
    }
    if (issuedArtifact === undefined) {
      throw publicationError;
    }
    const temporaryPullRequestBodyCleanupUnconfirmed =
      publicationError instanceof PullRequestReplayOperationCleanupError;
    try {
      await (dependencies.revokeArtifact ?? revokeReplayArtifact)({
        artifact: issuedArtifact,
        apiBaseUrl: input.apiBaseUrl,
        authorization,
        timeoutMs:
          dependencies.revocationTimeoutMs ?? DEFAULT_REVOCATION_TIMEOUT_MS,
        fetch,
      });
    } catch {
      throw new ReplayRevocationUnconfirmedError(
        temporaryPullRequestBodyCleanupUnconfirmed,
      );
    }
    throw publicationError;
  }
}
