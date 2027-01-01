import { parseCanonicalArtifact } from './api-contracts.js';
import type { ResolvedAuthorization } from '../auth/types.js';
import { cliUserAgent } from '../cli-version.js';
import {
  createReplayArtifact,
  resolveReplayApiOrigin,
  type CreateReplayArtifactInput,
  type ReplayArtifact,
} from './replay-api.js';
const DEFAULT_REVOCATION_TIMEOUT_MS = 5_000;

export class ReplayRevocationUnconfirmedError extends Error {
  readonly temporaryPullRequestBodyCleanupUnconfirmed: boolean;

  constructor(temporaryPullRequestBodyCleanupUnconfirmed = false) {
    super('Replay publication failed; cleanup: share revocation failed');
    this.name = 'ReplayRevocationUnconfirmedError';
    this.temporaryPullRequestBodyCleanupUnconfirmed =
      temporaryPullRequestBodyCleanupUnconfirmed;
  }
}

export type RevokeReplayArtifactInput = {
  artifact: ReplayArtifact;
  apiBaseUrl: string;
  authorization: ResolvedAuthorization;
  timeoutMs: number;
  fetch: typeof globalThis.fetch;
};

function fixedRevocationError(): Error {
  return new Error('cleanup: share revocation failed');
}

export async function revokeReplayArtifact(
  input: RevokeReplayArtifactInput,
): Promise<void> {
  let apiOrigin: string;
  try {
    apiOrigin = resolveReplayApiOrigin(input);
  } catch {
    throw fixedRevocationError();
  }
  const parsed = parseCanonicalArtifact(input.artifact, apiOrigin);
  if (!parsed || !Number.isFinite(input.timeoutMs) || input.timeoutMs <= 0) {
    throw fixedRevocationError();
  }
  const { artifact, canonical } = parsed;

  const revocationUrl = new URL(
    `/shares/${encodeURIComponent(canonical.token)}`,
    apiOrigin,
  ).toString();
  const abortController = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      abortController.abort();
      reject(fixedRevocationError());
    }, input.timeoutMs);
    (timer as ReturnType<typeof setTimeout> & { unref?: () => void }).unref?.();
  });

  try {
    const response = await Promise.race([
      input.fetch(revocationUrl, {
        method: 'DELETE',
        headers: {
          authorization: `Bearer ${input.authorization.bearerToken}`,
          'user-agent': cliUserAgent,
        },
        redirect: 'manual',
        signal: abortController.signal,
      }),
      timeout,
    ]);
    void response.body?.cancel().catch(() => undefined);
    if (response.status === 404) {
      // The API also answers 404 for another organization's share, so a 404
      // only counts as revoked once the link itself no longer resolves.
      const check = await Promise.race([
        input.fetch(artifact.url, {
          method: 'GET',
          headers: { 'user-agent': cliUserAgent },
          redirect: 'manual',
          signal: abortController.signal,
        }),
        timeout,
      ]);
      void check.body?.cancel().catch(() => undefined);
      if (check.status !== 404) throw fixedRevocationError();
    } else if (response.status !== 204) {
      throw fixedRevocationError();
    }
  } catch {
    throw fixedRevocationError();
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    abortController.abort();
  }
}

export type CreateReplayShareDependencies = {
  createArtifact?: (
    input: CreateReplayArtifactInput,
  ) => Promise<ReplayArtifact>;
  revokeArtifact?: (input: RevokeReplayArtifactInput) => Promise<void>;
  revocationTimeoutMs?: number;
};

/** Create and validate a share; roll back a known share on any creation failure. */
export async function createReplayShare(
  input: CreateReplayArtifactInput,
  dependencies: CreateReplayShareDependencies = {},
): Promise<ReplayArtifact> {
  const apiOrigin = resolveReplayApiOrigin(input);
  let issuedArtifact: ReplayArtifact | undefined;
  try {
    const value = await (dependencies.createArtifact ?? createReplayArtifact)({
      ...input,
      onShareCreated: async (artifact) => {
        issuedArtifact = artifact;
        await input.onShareCreated?.(artifact);
      },
    });
    const artifact = parseCanonicalArtifact(value, apiOrigin)?.artifact;
    if (!artifact || artifact.recordingId !== input.recordingId) {
      throw new Error('sharing: share creation response was malformed');
    }
    return artifact;
  } catch (error) {
    if (issuedArtifact !== undefined) {
      try {
        await (dependencies.revokeArtifact ?? revokeReplayArtifact)({
          artifact: issuedArtifact,
          apiBaseUrl: apiOrigin,
          authorization: input.authorization,
          timeoutMs:
            dependencies.revocationTimeoutMs ?? DEFAULT_REVOCATION_TIMEOUT_MS,
          fetch: input.fetch,
        });
      } catch {
        throw new ReplayRevocationUnconfirmedError();
      }
    }
    throw error;
  }
}
