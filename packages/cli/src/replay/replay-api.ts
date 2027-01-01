import {
  eventsResponseSchema,
  parseCanonicalArtifact,
  recordingShareabilityResponseSchema,
  replayShareDescriptorSchema,
  type ParsedCanonicalShareUrl,
  type ReplayArtifact,
} from './api-contracts.js';
import { createHash } from 'node:crypto';
import { cliUserAgent } from '../cli-version.js';
import type { ResolvedAuthorization } from '../auth/types.js';

export type { ReplayArtifact } from './api-contracts.js';

export type CreateReplayArtifactInput = {
  recordingId: string;
  apiBaseUrl: string;
  expiresInSeconds: number;
  deadlineMs: number;
  authorization: ResolvedAuthorization;
  fetch: typeof globalThis.fetch;
  sleep: (milliseconds: number) => Promise<void>;
  now: () => number;
  onShareCreated?: (artifact: ReplayArtifact) => void | Promise<void>;
};

export type ReplayApiTargetInput = Pick<
  CreateReplayArtifactInput,
  'apiBaseUrl' | 'authorization'
>;

type ValidationInput = Pick<
  CreateReplayArtifactInput,
  'fetch' | 'now' | 'deadlineMs'
> & { eventLimits?: { maxBytes: number; maxCount: number } };

type Stage = 'readiness' | 'sharing' | 'validation';

type ParseResult<T> = { ok: true; value: T } | { ok: false };

type Readiness = 'ready' | 'not-ready' | 'malformed';

type InlineDescriptor = {
  recordingId: string;
  expiresAt: number;
  playerUrl: string;
  eventsUrl: string;
};

const FULL_SNAPSHOT_EVENT_TYPE = 2;
const POLL_INTERVAL_MS = 1_000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;

class WorkflowDeadlineError extends Error {}

function stageError(stage: Stage, message: string, status?: number): Error {
  const statusText = status === undefined ? '' : ` (${status})`;
  return new Error(`${stage}: ${message}${statusText}`);
}

function deadlineError(stage: Stage): WorkflowDeadlineError {
  return new WorkflowDeadlineError(
    `${stage}: timed out at the workflow deadline`,
  );
}

function remainingDeadlineMs(
  input: ValidationInput,
  deadline: number,
  stage: Stage,
): number {
  const remaining = deadline - input.now();
  if (remaining <= 0) {
    throw deadlineError(stage);
  }
  return remaining;
}

async function raceWithDeadline<T>(
  operation: Promise<T>,
  input: ValidationInput,
  deadline: number,
  stage: Stage,
  onTimeout?: () => void,
): Promise<T> {
  const remaining = remainingDeadlineMs(input, deadline, stage);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(deadlineError(stage));
      onTimeout?.();
    }, Math.min(remaining, MAX_TIMER_DELAY_MS));
  });

  try {
    const result = await Promise.race([operation, timeout]);
    remainingDeadlineMs(input, deadline, stage);
    return result;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

// Body reads happen after fetch resolves, so the request's abort controller is
// kept with its response to cancel a stalled body at the deadline.
const responseAborters = new WeakMap<Response, AbortController>();

function abortResponse(response: Response): void {
  responseAborters.get(response)?.abort();
}

async function readBodyWithDeadline<T>(
  response: Response,
  operation: Promise<T>,
  input: ValidationInput,
  deadline: number,
  stage: Stage,
): Promise<T> {
  return raceWithDeadline(operation, input, deadline, stage, () =>
    abortResponse(response),
  );
}

async function fetchWithDeadline(
  input: ValidationInput,
  deadline: number,
  stage: Stage,
  url: string | URL,
  init: RequestInit = {},
): Promise<ParseResult<Response>> {
  const abortController = new AbortController();
  const headers = new Headers(init.headers);
  headers.set('user-agent', cliUserAgent);
  try {
    const response = await raceWithDeadline(
      input.fetch(url, {
        ...init,
        headers,
        redirect: 'manual',
        signal: abortController.signal,
      }),
      input,
      deadline,
      stage,
      () => abortController.abort(),
    );
    responseAborters.set(response, abortController);
    return { ok: true, value: response };
  } catch (error) {
    if (error instanceof WorkflowDeadlineError) {
      throw error;
    }
    return { ok: false };
  }
}

async function parseJson(
  response: Response,
  input: ValidationInput,
  deadline: number,
  stage: Stage,
): Promise<ParseResult<unknown>> {
  try {
    return {
      ok: true,
      value: await readBodyWithDeadline(
        response,
        response.json(),
        input,
        deadline,
        stage,
      ),
    };
  } catch (error) {
    if (error instanceof WorkflowDeadlineError) {
      throw error;
    }
    return { ok: false };
  }
}

function hasReplayableEvents(
  value: unknown,
): value is VerifiedShareData['events'] {
  const parsed = eventsResponseSchema.safeParse(value);
  return (
    parsed.success &&
    parsed.data.length > 0 &&
    parsed.data.every((event) => Number.isFinite(event.timestamp)) &&
    parsed.data.some((event) => event.type === FULL_SNAPSHOT_EVENT_TYPE)
  );
}

function parseReadiness(value: unknown, recordingId: string): Readiness {
  void recordingId;
  const parsed = recordingShareabilityResponseSchema.safeParse(value);
  if (!parsed.success) return 'malformed';
  return parsed.data.status === 'ready' ? 'ready' : 'not-ready';
}

function isTransientStatus(status: number): boolean {
  return status === 404 || status === 429 || status >= 500;
}

async function waitForNextPoll(
  input: CreateReplayArtifactInput,
  deadline: number,
): Promise<void> {
  const remaining = remainingDeadlineMs(input, deadline, 'readiness');

  await raceWithDeadline(
    input.sleep(Math.min(POLL_INTERVAL_MS, remaining)),
    input,
    deadline,
    'readiness',
  );
  remainingDeadlineMs(input, deadline, 'readiness');
}

async function waitUntilReplayable(
  input: CreateReplayArtifactInput,
  apiOrigin: string,
  deadline: number,
): Promise<void> {
  const readinessUrl = new URL(
    `/recordings/${encodeURIComponent(input.recordingId)}/shareability`,
    apiOrigin,
  );

  while (input.now() < deadline) {
    const fetched = await fetchWithDeadline(
      input,
      deadline,
      'readiness',
      readinessUrl,
      {
        headers: {
          authorization: `Bearer ${input.authorization.bearerToken}`,
        },
      },
    );
    if (!fetched.ok) {
      await waitForNextPoll(input, deadline);
      continue;
    }
    const response = fetched.value;

    if (isTransientStatus(response.status)) {
      abortResponse(response);
      await waitForNextPoll(input, deadline);
      continue;
    }

    if (response.status !== 200) {
      abortResponse(response);
      throw stageError(
        'readiness',
        'recording request failed',
        response.status,
      );
    }

    const payload = await parseJson(response, input, deadline, 'readiness');
    if (!payload.ok) {
      throw stageError('readiness', 'recording response was malformed');
    }

    const readiness = parseReadiness(payload.value, input.recordingId);
    if (readiness === 'ready') {
      return;
    }
    if (readiness === 'malformed') {
      throw stageError('readiness', 'recording response was malformed');
    }

    await waitForNextPoll(input, deadline);
  }

  throw deadlineError('readiness');
}

async function createShare(
  input: CreateReplayArtifactInput,
  apiOrigin: string,
  deadline: number,
): Promise<ReplayArtifact> {
  const fetched = await fetchWithDeadline(
    input,
    deadline,
    'sharing',
    new URL(
      `/recordings/${encodeURIComponent(input.recordingId)}/shares`,
      apiOrigin,
    ),
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${input.authorization.bearerToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ expiresInSeconds: input.expiresInSeconds }),
    },
  );
  if (!fetched.ok) {
    throw stageError('sharing', 'share creation request failed');
  }
  const response = fetched.value;

  if (response.status !== 201) {
    abortResponse(response);
    throw stageError(
      'sharing',
      'share creation request failed',
      response.status,
    );
  }

  const payload = await parseJson(response, input, deadline, 'sharing');
  if (!payload.ok) {
    throw stageError('sharing', 'share creation response was malformed');
  }

  const artifact = parseCanonicalArtifact(payload.value, apiOrigin)?.artifact;
  if (!artifact || artifact.recordingId !== input.recordingId) {
    throw stageError('sharing', 'share creation response was malformed');
  }

  try {
    await raceWithDeadline(
      Promise.resolve().then(() => input.onShareCreated?.(artifact)),
      input,
      deadline,
      'sharing',
    );
  } catch (error) {
    if (error instanceof WorkflowDeadlineError) {
      throw error;
    }
    throw stageError('sharing', 'share creation hook failed');
  }

  if (response.headers.get('location') !== artifact.url) {
    throw stageError('sharing', 'share creation response was malformed');
  }

  return artifact;
}

function resolveAdvertisedUrl(
  advertisedUrl: string,
  canonical: ParsedCanonicalShareUrl,
  requiredPath: 'player' | 'events',
): URL | undefined {
  let resolved: URL;
  try {
    resolved = new URL(advertisedUrl, canonical.origin);
  } catch {
    return undefined;
  }

  if (
    resolved.origin !== canonical.origin ||
    resolved.username ||
    resolved.password
  ) {
    return undefined;
  }

  const expectedPathname =
    canonical.mode === 'short'
      ? requiredPath === 'player'
        ? `/${canonical.token}`
        : `/${canonical.token}/events`
      : requiredPath === 'player'
      ? `/shares/${canonical.token}/player`
      : `/shares/${canonical.token}/events`;

  return resolved.pathname === expectedPathname &&
    resolved.search === '' &&
    resolved.hash === ''
    ? resolved
    : undefined;
}

function parseDescriptor(
  value: unknown,
  artifact: ReplayArtifact,
  canonical: ParsedCanonicalShareUrl,
): InlineDescriptor | undefined {
  const inline = replayShareDescriptorSchema.safeParse(value);
  if (inline.success) {
    const player = resolveAdvertisedUrl(
      inline.data.playerUrl,
      canonical,
      'player',
    );
    const events = resolveAdvertisedUrl(
      inline.data.events.eventsUrl,
      canonical,
      'events',
    );
    if (
      inline.data.recordingId !== artifact.recordingId ||
      inline.data.expiresAt !== artifact.expiresAt ||
      !player ||
      !events
    ) {
      return undefined;
    }

    return {
      recordingId: inline.data.recordingId,
      expiresAt: inline.data.expiresAt,
      playerUrl: inline.data.playerUrl,
      eventsUrl: inline.data.events.eventsUrl,
    };
  }

  return undefined;
}

async function validationFetch(
  input: ValidationInput,
  deadline: number,
  url: string | URL,
  init?: RequestInit,
): Promise<Response> {
  const fetched = await fetchWithDeadline(
    input,
    deadline,
    'validation',
    url,
    init,
  );
  if (!fetched.ok) {
    throw stageError('validation', 'share validation request failed');
  }
  return fetched.value;
}

export type VerifiedShareData = {
  events: ReturnType<typeof eventsResponseSchema.parse>;
  eventsSha256: string;
  playerUrl: string;
  eventsUrl: string;
};

async function readBoundedText(
  response: Response,
  maxBytes: number,
): Promise<string> {
  if (!response.body) throw new Error('Empty response');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxBytes) throw new Error('Response too large');
      chunks.push(chunk.value);
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

async function validateEventResponse(
  response: Response,
  input: ValidationInput,
  deadline: number,
): Promise<Pick<VerifiedShareData, 'events' | 'eventsSha256'>> {
  if (response.status !== 200) {
    abortResponse(response);
    throw stageError('validation', 'event access failed', response.status);
  }
  try {
    const text = await readBodyWithDeadline(
      response,
      input.eventLimits
        ? readBoundedText(response, input.eventLimits.maxBytes)
        : response.text(),
      input,
      deadline,
      'validation',
    );
    // Inspect the original JSON after validation, including any keys the
    // schema omits when constructing a new object (such as "__proto__").
    const events: unknown = JSON.parse(text);
    if (!hasReplayableEvents(events)) throw new Error();
    if (input.eventLimits && events.length > input.eventLimits.maxCount)
      throw new Error();
    return {
      events,
      eventsSha256: createHash('sha256').update(text).digest('hex'),
    };
  } catch {
    throw stageError('validation', 'event access response was not replayable');
  }
}

export async function validateShare(
  input: ValidationInput,
  artifact: ReplayArtifact,
  apiOrigin: string,
  deadline: number,
): Promise<VerifiedShareData> {
  const canonical = parseCanonicalArtifact(artifact, apiOrigin)?.canonical;
  if (!canonical) {
    throw stageError('validation', 'canonical share URL was malformed');
  }

  const descriptorResponse = await validationFetch(
    input,
    deadline,
    artifact.url,
    {
      headers: { accept: 'application/json' },
    },
  );
  if (descriptorResponse.status !== 200) {
    abortResponse(descriptorResponse);
    throw stageError(
      'validation',
      'canonical descriptor request failed',
      descriptorResponse.status,
    );
  }
  const descriptorPayload = await parseJson(
    descriptorResponse,
    input,
    deadline,
    'validation',
  );
  const descriptor = descriptorPayload.ok
    ? parseDescriptor(descriptorPayload.value, artifact, canonical)
    : undefined;
  if (!descriptor) {
    throw stageError('validation', 'canonical descriptor was malformed');
  }

  const playerUrl = resolveAdvertisedUrl(
    descriptor.playerUrl,
    canonical,
    'player',
  );
  if (!playerUrl) {
    throw stageError('validation', 'player link was malformed');
  }

  const browserResponse = await validationFetch(input, deadline, artifact.url, {
    headers: { accept: 'text/html' },
  });
  abortResponse(browserResponse);
  let playerResponse: Response;
  if (canonical.mode === 'short') {
    playerResponse = browserResponse;
  } else {
    if (browserResponse.status !== 303) {
      throw stageError(
        'validation',
        'browser representation must return 303',
        browserResponse.status,
      );
    }
    if (browserResponse.headers.get('location') !== descriptor.playerUrl) {
      throw stageError(
        'validation',
        'browser redirect did not match the descriptor',
      );
    }
    playerResponse = await validationFetch(input, deadline, playerUrl);
    abortResponse(playerResponse);
  }
  if (playerResponse.status !== 200) {
    throw stageError(
      'validation',
      'player request failed',
      playerResponse.status,
    );
  }
  if (
    !playerResponse.headers
      .get('content-type')
      ?.toLowerCase()
      .startsWith('text/html')
  ) {
    throw stageError('validation', 'player response was not text/html');
  }

  const eventsUrl = resolveAdvertisedUrl(
    descriptor.eventsUrl,
    canonical,
    'events',
  );
  if (!eventsUrl) {
    throw stageError('validation', 'event link was malformed');
  }
  const eventData = await validateEventResponse(
    await validationFetch(input, deadline, eventsUrl),
    input,
    deadline,
  );
  return { ...eventData, playerUrl: playerUrl.href, eventsUrl: eventsUrl.href };
}

export function resolveReplayApiOrigin(input: ReplayApiTargetInput): string {
  if (
    typeof input.authorization.bearerToken !== 'string' ||
    input.authorization.bearerToken.trim().length === 0 ||
    !Array.isArray(input.authorization.allowedApiOrigins)
  ) {
    throw stageError('readiness', 'authorization was invalid');
  }
  let apiUrl: URL;
  try {
    apiUrl = new URL(input.apiBaseUrl);
  } catch {
    throw stageError('readiness', 'API base URL was malformed');
  }

  if (
    input.apiBaseUrl !== apiUrl.origin ||
    (apiUrl.protocol !== 'https:' &&
      !(
        apiUrl.protocol === 'http:' &&
        (apiUrl.hostname === '127.0.0.1' || apiUrl.hostname === '[::1]')
      )) ||
    apiUrl.username ||
    apiUrl.password ||
    apiUrl.pathname !== '/' ||
    apiUrl.search !== '' ||
    apiUrl.hash !== ''
  ) {
    throw stageError('readiness', 'API base URL was not permitted');
  }

  if (!input.authorization.allowedApiOrigins.includes(apiUrl.origin)) {
    throw stageError('readiness', 'API base URL was not permitted');
  }

  return apiUrl.origin;
}

export async function createReplayArtifact(
  input: CreateReplayArtifactInput,
): Promise<ReplayArtifact> {
  if (!Number.isFinite(input.deadlineMs) || input.deadlineMs <= 0) {
    throw stageError('readiness', 'workflow deadline was invalid');
  }
  const deadline = input.now() + input.deadlineMs;
  if (!Number.isFinite(deadline)) {
    throw stageError('readiness', 'workflow deadline was invalid');
  }

  const apiOrigin = resolveReplayApiOrigin(input);
  await waitUntilReplayable(input, apiOrigin, deadline);
  const artifact = await createShare(input, apiOrigin, deadline);
  await validateShare(input, artifact, apiOrigin, deadline);
  return artifact;
}
