import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vite-plus/test';
import { parseCanonicalArtifact } from './api-contracts.js';
import { createReplayArtifact, validateShare } from './replay-api.js';

const { version: packageVersion } = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version: string };
const recordingId = '550e8400-e29b-41d4-a716-446655440000';
const token = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde';
const otherToken = 'ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210_-abcde';
const apiBaseUrl = 'https://api.rrweb.com';
const shareUrl = `${apiBaseUrl}/shares/${token}`;
const expiresAt = 1_769_990_400;
const artifact = { recordingId, url: shareUrl, expiresAt };
const privateApiKey = 'test_secret_key_rr_test-only-value';
const productionPrivateApiKey = 'secret_key_rr_production-test-value';
const authorization = {
  kind: 'apiKey' as const,
  source: 'environment' as const,
  bearerToken: privateApiKey,
  allowedApiOrigins: [apiBaseUrl] as [string, ...string[]],
};
const advertisedPlayerUrl = `/shares/${token}/player`;
const advertisedInlineEventsUrl = `/shares/${token}/events`;
const responseSecret = 'response-secret-that-must-not-escape';

type FetchResponder = (request: Request) => Response | Promise<Response>;

function jsonResponse(value: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set('content-type', 'application/json');
  return new Response(JSON.stringify(value), { ...init, headers });
}

function recordingResponse(events: unknown): Response {
  if (Array.isArray(events)) {
    return jsonResponse({
      status: events.some((event) =>
        typeof event === 'object' && event !== null && 'type' in event
          ? event.type === 2
          : false,
      )
        ? 'ready'
        : 'pending',
    });
  }
  return jsonResponse({
    recordingId,
    links: {
      self: `/recordings/${recordingId}`,
      events: `/recordings/${recordingId}/events`,
      player: `/recordings/${recordingId}/player`,
      screenshot: `/recordings/${recordingId}/screenshot`,
    },
    metadata: {},
    events,
  });
}

function readyEvents(): unknown[] {
  return [
    { type: 4, timestamp: 100, data: { href: 'https://example.test' } },
    { type: 2, timestamp: 101, data: { node: { type: 0 } } },
  ];
}

function inlineDescriptor(overrides: Record<string, unknown> = {}): unknown {
  return {
    recordingId,
    expiresAt,
    playerUrl: advertisedPlayerUrl,
    events: {
      status: 'inline',
      eventsUrl: advertisedInlineEventsUrl,
    },
    ...overrides,
  };
}

function creationResponse(): Response {
  return jsonResponse(
    { recordingId, url: shareUrl, expiresAt },
    { status: 201, headers: { location: shareUrl } },
  );
}

function inlineValidationResponders(): FetchResponder[] {
  return [
    (request) => {
      expect(request.url).toBe(shareUrl);
      expect(request.headers.get('accept')).toBe('application/json');
      expect(request.headers.has('authorization')).toBe(false);
      return jsonResponse(inlineDescriptor());
    },
    (request) => {
      expect(request.url).toBe(shareUrl);
      expect(request.headers.get('accept')).toContain('text/html');
      expect(request.headers.has('authorization')).toBe(false);
      expect(request.redirect).toBe('manual');
      return new Response(null, {
        status: 303,
        headers: { location: advertisedPlayerUrl },
      });
    },
    (request) => {
      expect(request.url).toBe(`${apiBaseUrl}${advertisedPlayerUrl}`);
      expect(request.headers.has('authorization')).toBe(false);
      return new Response('<!doctype html><title>Replay</title>', {
        headers: { 'content-type': 'text/html; charset=UTF-8' },
      });
    },
    (request) => {
      expect(request.url).toBe(`${apiBaseUrl}${advertisedInlineEventsUrl}`);
      expect(request.headers.has('authorization')).toBe(false);
      return jsonResponse(readyEvents());
    },
  ];
}

function unusableEventAccessCases(): Array<{
  name: string;
  response: () => Response;
}> {
  return [
    {
      name: 'malformed JSON',
      response: () =>
        new Response(
          `{not-json:${responseSecret}:${privateApiKey}:${shareUrl}`,
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    },
    {
      name: 'a non-array JSON value',
      response: () =>
        jsonResponse({
          responseSecret,
          privateApiKey,
          capability: shareUrl,
        }),
    },
    {
      name: 'an empty event array',
      response: () => jsonResponse([]),
    },
    {
      name: 'a FullSnapshot with an invalid timestamp',
      response: () =>
        jsonResponse([
          {
            type: 2,
            timestamp: 'not-a-number',
            data: { responseSecret, privateApiKey, capability: shareUrl },
          },
        ]),
    },
    {
      name: 'an event array without a FullSnapshot',
      response: () =>
        jsonResponse([
          {
            type: 4,
            timestamp: 100,
            data: { responseSecret, privateApiKey, capability: shareUrl },
          },
        ]),
    },
  ];
}

async function errorMessage(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }

  throw new Error('Expected the workflow to fail');
}

function expectSafeStageError(
  message: string,
  stage: 'readiness' | 'sharing' | 'validation',
  status?: number,
): void {
  expect(message).toMatch(new RegExp(`^${stage}:`, 'i'));
  if (status !== undefined) {
    expect(message).toContain(String(status));
  }
  expect(message).not.toContain(privateApiKey);
  expect(message).not.toContain(shareUrl);
  expect(message).not.toContain(token);
  expect(message).not.toContain(otherToken);
  expect(message).not.toContain(advertisedPlayerUrl);
  expect(message).not.toContain(advertisedInlineEventsUrl);
  expect(message).not.toContain(responseSecret);
}

function createScriptedFetch(responders: FetchResponder[]): {
  fetch: typeof globalThis.fetch;
  requests: Request[];
  assertComplete: () => void;
} {
  const requests: Request[] = [];
  let index = 0;

  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request.clone());
    const responder = responders[index];
    index += 1;
    if (!responder) {
      throw new Error(`Unexpected request: ${request.method} ${request.url}`);
    }
    return responder(request);
  };

  return {
    fetch,
    requests,
    assertComplete: () => expect(index).toBe(responders.length),
  };
}

function workflowInput(
  fetch: typeof globalThis.fetch,
  overrides: Partial<{
    deadlineMs: number;
    sleep: (milliseconds: number) => Promise<void>;
    now: () => number;
    onShareCreated: (artifact: {
      recordingId: string;
      url: string;
      expiresAt: number;
    }) => void;
  }> = {},
) {
  return {
    recordingId,
    apiBaseUrl,
    expiresInSeconds: 86_400,
    deadlineMs: overrides.deadlineMs ?? 30_000,
    authorization,
    fetch,
    sleep: overrides.sleep ?? (async () => {}),
    now: overrides.now ?? (() => 0),
    onShareCreated: overrides.onShareCreated,
  };
}

function successfulCreationResponder(request: Request): Promise<Response> {
  expect(request.method).toBe('POST');
  expect(request.url).toBe(`${apiBaseUrl}/recordings/${recordingId}/shares`);
  expect(request.headers.get('authorization')).toBe(`Bearer ${privateApiKey}`);
  expect(request.headers.get('content-type')).toContain('application/json');
  return request.json().then((body) => {
    expect(body).toEqual({ expiresInSeconds: 86_400 });
    return creationResponse();
  });
}

describe('createReplayArtifact readiness', () => {
  it('polls a well-formed not-ready recording until it has a FullSnapshot', async () => {
    const sleepCalls: number[] = [];
    const scripted = createScriptedFetch([
      (request) => {
        expect(request.method).toBe('GET');
        expect(request.url).toBe(
          `${apiBaseUrl}/recordings/${recordingId}/shareability`,
        );
        expect(request.headers.get('authorization')).toBe(
          `Bearer ${privateApiKey}`,
        );
        return recordingResponse([
          { type: 4, timestamp: 100, data: { href: 'https://example.test' } },
        ]);
      },
      () => recordingResponse(readyEvents()),
      successfulCreationResponder,
      ...inlineValidationResponders(),
    ]);

    const artifact = await createReplayArtifact(
      workflowInput(scripted.fetch, {
        sleep: async (milliseconds) => {
          sleepCalls.push(milliseconds);
        },
      }),
    );

    expect(artifact).toEqual({ recordingId, url: shareUrl, expiresAt });
    expect(sleepCalls).toHaveLength(1);
    expect(sleepCalls[0]).toBeGreaterThan(0);
    scripted.assertComplete();
  });

  it('retries network errors, 404, 429, and 5xx responses', async () => {
    const sleepCalls: number[] = [];
    const scripted = createScriptedFetch([
      () => {
        throw new TypeError('socket closed');
      },
      () => new Response(null, { status: 404 }),
      () => new Response(null, { status: 429 }),
      () => new Response(null, { status: 503 }),
      () => recordingResponse(readyEvents()),
      successfulCreationResponder,
      ...inlineValidationResponders(),
    ]);

    await expect(
      createReplayArtifact(
        workflowInput(scripted.fetch, {
          sleep: async (milliseconds) => {
            sleepCalls.push(milliseconds);
          },
        }),
      ),
    ).resolves.toEqual({ recordingId, url: shareUrl, expiresAt });

    expect(sleepCalls).toHaveLength(4);
    expect(sleepCalls.every((milliseconds) => milliseconds > 0)).toBe(true);
    scripted.assertComplete();
  });

  it('stops immediately on a terminal 401 response', async () => {
    const scripted = createScriptedFetch([
      () =>
        jsonResponse(
          {
            error: responseSecret,
            suppliedKey: privateApiKey,
            capability: shareUrl,
          },
          { status: 401 },
        ),
    ]);

    const message = await errorMessage(
      createReplayArtifact(workflowInput(scripted.fetch)),
    );

    expectSafeStageError(message, 'readiness', 401);
    expect(scripted.requests).toHaveLength(1);
  });

  it('rejects a malformed success without including its response body', async () => {
    const scripted = createScriptedFetch([
      () =>
        jsonResponse({
          recordingId,
          links: {},
          metadata: { secret: responseSecret },
          events: [
            {
              type: 2,
              timestamp: 'not-a-number',
              data: { privateApiKey, capability: shareUrl },
            },
          ],
        }),
    ]);

    const message = await errorMessage(
      createReplayArtifact(workflowInput(scripted.fetch)),
    );

    expectSafeStageError(message, 'readiness');
    expect(message).toMatch(/malformed/i);
    expect(scripted.requests).toHaveLength(1);
  });

  it('does not include a transient fetch error message that contains a capability', async () => {
    const fetchErrorText = `socket closed while fetching ${shareUrl} with ${privateApiKey}`;
    let currentTime = 0;
    const message = await errorMessage(
      createReplayArtifact(
        workflowInput(
          async () => {
            throw new Error(fetchErrorText);
          },
          {
            deadlineMs: 500,
            now: () => currentTime,
            sleep: async (milliseconds) => {
              currentTime += milliseconds;
            },
          },
        ),
      ),
    );

    expectSafeStageError(message, 'readiness');
    expect(message).not.toContain(fetchErrorText);
  });

  it('stops at the deadline instead of polling forever', async () => {
    const deadlineMs = 2_500;
    let currentTime = 0;
    const requestTimes: number[] = [];
    const sleepCalls: Array<{ startedAt: number; milliseconds: number }> = [];
    const fetch = async () => {
      requestTimes.push(currentTime);
      return new Response(null, { status: 404 });
    };

    const message = await errorMessage(
      createReplayArtifact(
        workflowInput(fetch, {
          deadlineMs,
          now: () => currentTime,
          sleep: async (milliseconds) => {
            sleepCalls.push({ startedAt: currentTime, milliseconds });
            currentTime += milliseconds;
          },
        }),
      ),
    );

    expectSafeStageError(message, 'readiness');
    expect(message).toMatch(/deadline|timed out/i);
    expect(requestTimes.length).toBeGreaterThan(0);
    expect(requestTimes.length).toBeLessThan(20);
    expect(requestTimes.every((requestedAt) => requestedAt < deadlineMs)).toBe(
      true,
    );
    expect(
      sleepCalls.every(
        ({ startedAt, milliseconds }) =>
          milliseconds > 0 && milliseconds <= deadlineMs - startedAt,
      ),
    ).toBe(true);
    expect(currentTime).toBeLessThanOrEqual(deadlineMs);
  });

  it('times out a readiness fetch that never settles', async () => {
    const message = await errorMessage(
      createReplayArtifact(
        workflowInput(async () => await new Promise<Response>(() => {}), {
          deadlineMs: 20,
          now: Date.now,
        }),
      ),
    );

    expectSafeStageError(message, 'readiness');
    expect(message).toMatch(/deadline|timed out/i);
  }, 500);

  it('times out while reading a readiness response body that never settles', async () => {
    const response = recordingResponse(readyEvents());
    Object.defineProperty(response, 'json', {
      value: async () => await new Promise<unknown>(() => {}),
    });

    const message = await errorMessage(
      createReplayArtifact(
        workflowInput(async () => response, {
          deadlineMs: 20,
          now: Date.now,
        }),
      ),
    );

    expectSafeStageError(message, 'readiness');
    expect(message).toMatch(/deadline|timed out/i);
  }, 500);

  it('aborts the request when its response body stalls past the deadline', async () => {
    let signal: AbortSignal | undefined;
    const response = recordingResponse(readyEvents());
    Object.defineProperty(response, 'json', {
      value: async () => await new Promise<unknown>(() => {}),
    });

    const message = await errorMessage(
      createReplayArtifact(
        workflowInput(
          async (_url, init) => {
            signal = init?.signal ?? undefined;
            return response;
          },
          { deadlineMs: 20, now: Date.now },
        ),
      ),
    );

    expect(message).toMatch(/deadline|timed out/i);
    expect(signal?.aborted).toBe(true);
  }, 500);

  it('times out when an injected polling sleep never settles', async () => {
    const message = await errorMessage(
      createReplayArtifact(
        workflowInput(async () => new Response(null, { status: 404 }), {
          deadlineMs: 20,
          now: Date.now,
          sleep: async () => await new Promise<void>(() => {}),
        }),
      ),
    );

    expectSafeStageError(message, 'readiness');
    expect(message).toMatch(/deadline|timed out/i);
  }, 500);

  it('rejects a private endpoint redirect instead of following it', async () => {
    const scripted = createScriptedFetch([
      () =>
        new Response(null, {
          status: 302,
          headers: { location: '/login' },
        }),
    ]);

    const message = await errorMessage(
      createReplayArtifact(workflowInput(scripted.fetch)),
    );

    expectSafeStageError(message, 'readiness', 302);
    expect(scripted.requests).toHaveLength(1);
    expect(scripted.requests[0]?.redirect).toBe('manual');
  });

  it('keeps the original deadline when readiness advances the clock', async () => {
    let currentTime = 0;
    const readyPayload = await recordingResponse(readyEvents()).json();
    const readinessResponse = jsonResponse(readyPayload);
    Object.defineProperty(readinessResponse, 'json', {
      value: async () => {
        currentTime = 900;
        return readyPayload;
      },
    });
    const scripted = createScriptedFetch([
      () => readinessResponse,
      () => {
        currentTime = 1_000;
        return creationResponse();
      },
    ]);

    const message = await errorMessage(
      createReplayArtifact(
        workflowInput(scripted.fetch, {
          deadlineMs: 1_000,
          now: () => currentTime,
        }),
      ),
    );

    expectSafeStageError(message, 'sharing');
    expect(message).toMatch(/deadline|timed out/i);
    expect(scripted.requests).toHaveLength(2);
  });

  it.each(['pending', 'ready'] as const)(
    'accepts the %s shareability status',
    async (status) => {
      const scripted = createScriptedFetch([
        () => jsonResponse({ status }),
        ...(status === 'pending'
          ? [() => jsonResponse({ status: 'ready' })]
          : []),
        successfulCreationResponder,
        ...inlineValidationResponders(),
      ]);

      await expect(
        createReplayArtifact(workflowInput(scripted.fetch)),
      ).resolves.toEqual({ recordingId, url: shareUrl, expiresAt });
      scripted.assertComplete();
    },
  );

  it('identifies the CLI version on every request', async () => {
    const scripted = createScriptedFetch([
      () => jsonResponse({ status: 'ready' }),
      successfulCreationResponder,
      ...inlineValidationResponders(),
    ]);

    await createReplayArtifact(workflowInput(scripted.fetch));

    scripted.assertComplete();
    expect(
      scripted.requests.map((request) => request.headers.get('user-agent')),
    ).toEqual(scripted.requests.map(() => `rrweb-cli/${packageVersion}`));
  });

  it('ignores response fields it does not know', async () => {
    const [, ...remainingValidationResponders] = inlineValidationResponders();
    const scripted = createScriptedFetch([
      () =>
        jsonResponse({
          status: 'ready',
          retentionExpiresAt: expiresAt,
          existingShares: [
            {
              id: 'a'.repeat(64),
              recordingId,
              source: 'dashboard',
              createdBy: 'user_1',
              createdAt: 1_769_000_000,
              expiresAt,
              lastAccessedAt: null,
              accessCount: 0,
            },
          ],
        }),
      () =>
        jsonResponse(
          { ...artifact, addedLater: true },
          { status: 201, headers: { location: shareUrl } },
        ),
      () =>
        jsonResponse(
          inlineDescriptor({
            addedLater: true,
            events: {
              status: 'inline',
              eventsUrl: advertisedInlineEventsUrl,
              addedLater: true,
            },
          }),
        ),
      ...remainingValidationResponders,
    ]);

    await expect(
      createReplayArtifact(workflowInput(scripted.fetch)),
    ).resolves.toStrictEqual(artifact);
    scripted.assertComplete();
  });

  it.each([{}, { status: 'unknown', existingShares: [] }])(
    'rejects a shareability response without a known status: %j',
    async (body) => {
      const message = await errorMessage(
        createReplayArtifact(workflowInput(async () => jsonResponse(body))),
      );

      expectSafeStageError(message, 'readiness');
      expect(message).toMatch(/malformed/i);
    },
  );
});

describe('createReplayArtifact share creation and validation', () => {
  it.each(['event count', 'response bytes'])(
    'preserves large valid share creation beyond verifier %s limits',
    async (limit) => {
      const largeEvents =
        limit === 'event count'
          ? Array.from({ length: 100_001 }, () => readyEvents()[1])
          : [
              ...readyEvents(),
              {
                type: 5,
                timestamp: 102,
                data: { text: 'a'.repeat(10 * 1024 * 1024) },
              },
            ];
      const validation = inlineValidationResponders();
      validation[validation.length - 1] = () => jsonResponse(largeEvents);
      const scripted = createScriptedFetch([
        () => recordingResponse(readyEvents()),
        successfulCreationResponder,
        ...validation,
      ]);
      await expect(
        createReplayArtifact(workflowInput(scripted.fetch)),
      ).resolves.toEqual(artifact);
      scripted.assertComplete();
    },
  );
  it('keeps plugin metadata available for privacy checks', async () => {
    const responses = inlineValidationResponders();
    const event = {
      type: 3,
      timestamp: 102,
      data: {},
      metadata: { input: 'seeded-secret' },
      ['__proto__']: 'another-secret',
    };
    responses[3] = () => jsonResponse([...readyEvents(), event]);
    const scripted = createScriptedFetch(responses);
    const data = await validateShare(
      workflowInput(scripted.fetch),
      artifact,
      apiBaseUrl,
      30_000,
    );
    expect(data.events[2]).toStrictEqual(event);
  });

  it('parses creation and validates canonical JSON, redirect, player, and events', async () => {
    const scripted = createScriptedFetch([
      () => recordingResponse(readyEvents()),
      successfulCreationResponder,
      ...inlineValidationResponders(),
    ]);

    await expect(
      createReplayArtifact(workflowInput(scripted.fetch)),
    ).resolves.toEqual({ recordingId, url: shareUrl, expiresAt });
    expect(scripted.requests.map((request) => request.url)).toContain(
      `${apiBaseUrl}${advertisedPlayerUrl}`,
    );
    expect(scripted.requests.map((request) => request.url)).toContain(
      `${apiBaseUrl}${advertisedInlineEventsUrl}`,
    );
    expect(
      scripted.requests.every((request) => request.redirect === 'manual'),
    ).toBe(true);
    expect(scripted.requests[3]?.signal.aborted).toBe(true);
    expect(scripted.requests[4]?.signal.aborted).toBe(true);
    scripted.assertComplete();
  });

  it('calls the share-created hook exactly once before validation', async () => {
    const created: unknown[] = [];
    const scripted = createScriptedFetch([
      () => recordingResponse(readyEvents()),
      successfulCreationResponder,
      ...inlineValidationResponders(),
    ]);

    await createReplayArtifact(
      workflowInput(scripted.fetch, {
        onShareCreated: (value) => {
          expect(scripted.requests).toHaveLength(2);
          created.push(value);
        },
      }),
    );

    expect(created).toEqual([artifact]);
  });

  it('calls the share-created hook before rejecting a mismatched Location header', async () => {
    const created: unknown[] = [];
    const scripted = createScriptedFetch([
      () => recordingResponse(readyEvents()),
      () =>
        jsonResponse(
          { recordingId, url: shareUrl, expiresAt },
          {
            status: 201,
            headers: { location: `${apiBaseUrl}/shares/${otherToken}` },
          },
        ),
    ]);

    await expect(
      createReplayArtifact(
        workflowInput(scripted.fetch, {
          onShareCreated: (value) => {
            created.push(value);
          },
        }),
      ),
    ).rejects.toThrow(/^sharing:/i);
    expect(created).toEqual([artifact]);
  });

  it('calls the hook before a validation request times out', async () => {
    const created: unknown[] = [];
    const scripted = createScriptedFetch([
      () => recordingResponse(readyEvents()),
      successfulCreationResponder,
      async () => await new Promise<Response>(() => undefined),
    ]);

    await expect(
      createReplayArtifact(
        workflowInput(scripted.fetch, {
          deadlineMs: 20,
          now: Date.now,
          onShareCreated: (value) => {
            created.push(value);
          },
        }),
      ),
    ).rejects.toThrow(/^validation:.*timed out/i);
    expect(created).toEqual([artifact]);
  }, 500);

  it('rejects a creation response whose Location differs from its canonical URL', async () => {
    const scripted = createScriptedFetch([
      () => recordingResponse(readyEvents()),
      () =>
        jsonResponse(
          { recordingId, url: shareUrl, expiresAt },
          {
            status: 201,
            headers: { location: `${apiBaseUrl}/shares/${otherToken}` },
          },
        ),
    ]);

    const message = await errorMessage(
      createReplayArtifact(workflowInput(scripted.fetch)),
    );

    expectSafeStageError(message, 'sharing');
  });

  it.each([
    {
      name: 'a different recording ID',
      response: () =>
        jsonResponse(
          {
            recordingId: '000e8400-e29b-41d4-a716-446655440000',
            url: shareUrl,
            expiresAt,
          },
          { status: 201, headers: { location: shareUrl } },
        ),
    },
    {
      name: 'an invalid URL',
      response: () =>
        jsonResponse(
          { recordingId, url: 'not-a-url', expiresAt },
          { status: 201, headers: { location: 'not-a-url' } },
        ),
    },
    {
      name: 'a non-HTTPS URL',
      response: () => {
        const url = `http://api.rrweb.com/shares/${token}`;
        return jsonResponse(
          { recordingId, url, expiresAt },
          { status: 201, headers: { location: url } },
        );
      },
    },
    {
      name: 'a foreign HTTPS origin',
      response: () => {
        const url = `https://attacker.example/shares/${token}`;
        return jsonResponse(
          { recordingId, url, expiresAt },
          { status: 201, headers: { location: url } },
        );
      },
    },
    {
      name: 'a wrong share path',
      response: () => {
        const url = `${shareUrl}/player`;
        return jsonResponse(
          { recordingId, url, expiresAt },
          { status: 201, headers: { location: url } },
        );
      },
    },
    {
      name: 'a noncanonical share URL with a query string',
      response: () => {
        const url = `${shareUrl}?source=response`;
        return jsonResponse(
          { recordingId, url, expiresAt },
          { status: 201, headers: { location: url } },
        );
      },
    },
    {
      name: 'a zero expiry',
      response: () =>
        jsonResponse(
          { recordingId, url: shareUrl, expiresAt: 0 },
          { status: 201, headers: { location: shareUrl } },
        ),
    },
    {
      name: 'a fractional expiry',
      response: () =>
        jsonResponse(
          { recordingId, url: shareUrl, expiresAt: 1.5 },
          { status: 201, headers: { location: shareUrl } },
        ),
    },
    {
      name: 'a nonnumeric expiry',
      response: () =>
        jsonResponse(
          { recordingId, url: shareUrl, expiresAt: 'tomorrow' },
          { status: 201, headers: { location: shareUrl } },
        ),
    },
    {
      name: 'no expiry',
      response: () =>
        jsonResponse(
          { recordingId, url: shareUrl },
          { status: 201, headers: { location: shareUrl } },
        ),
    },
    {
      name: 'no Location header',
      response: () =>
        jsonResponse(
          { recordingId, url: shareUrl, expiresAt },
          { status: 201 },
        ),
    },
    {
      name: 'a non-201 success status',
      response: () =>
        jsonResponse(
          { recordingId, url: shareUrl, expiresAt },
          { status: 200, headers: { location: shareUrl } },
        ),
    },
  ])(
    'rejects a POST creation response with $name',
    async ({ name, response }) => {
      const creation = response();
      const created: unknown[] = [];
      const expectedStatus =
        name === 'a non-201 success status' ? creation.status : undefined;
      const scripted = createScriptedFetch([
        () => recordingResponse(readyEvents()),
        () => creation,
      ]);

      const message = await errorMessage(
        createReplayArtifact(
          workflowInput(scripted.fetch, {
            onShareCreated: (value) => {
              created.push(value);
            },
          }),
        ),
      );

      expectSafeStageError(message, 'sharing', expectedStatus);
      expect(scripted.requests).toHaveLength(2);
      expect(created).toEqual(name === 'no Location header' ? [artifact] : []);
    },
  );

  it('does not include a malformed 201 response body in a sharing error', async () => {
    const scripted = createScriptedFetch([
      () => recordingResponse(readyEvents()),
      () =>
        jsonResponse(
          {
            recordingId,
            url: shareUrl,
            expiresAt: 'not-a-number',
            responseSecret,
            privateApiKey,
          },
          { status: 201, headers: { location: shareUrl } },
        ),
    ]);

    const message = await errorMessage(
      createReplayArtifact(workflowInput(scripted.fetch)),
    );

    expectSafeStageError(message, 'sharing');
    expect(message).toMatch(/malformed/i);
  });

  it('tags a share creation authorization failure with the sharing stage', async () => {
    const scripted = createScriptedFetch([
      () => recordingResponse(readyEvents()),
      () =>
        jsonResponse(
          {
            error: responseSecret,
            privateApiKey,
            capability: shareUrl,
          },
          { status: 403 },
        ),
    ]);

    const message = await errorMessage(
      createReplayArtifact(workflowInput(scripted.fetch)),
    );

    expectSafeStageError(message, 'sharing', 403);
  });

  it('rejects a share creation redirect instead of following it', async () => {
    const scripted = createScriptedFetch([
      () => recordingResponse(readyEvents()),
      () =>
        new Response(null, {
          status: 307,
          headers: { location: '/recordings/redirected/shares' },
        }),
    ]);

    const message = await errorMessage(
      createReplayArtifact(workflowInput(scripted.fetch)),
    );

    expectSafeStageError(message, 'sharing', 307);
    expect(scripted.requests[1]?.redirect).toBe('manual');
  });

  it.each([
    {
      name: 'a player URL with another bearer token',
      descriptor: inlineDescriptor({
        playerUrl: `/shares/${otherToken}/player?artifact=foreign-token`,
      }),
    },
    {
      name: 'an inline event URL with another bearer token',
      descriptor: inlineDescriptor({
        events: {
          status: 'inline',
          eventsUrl: `/shares/${otherToken}/events/server-opaque`,
        },
      }),
    },
    {
      name: 'an authenticated recording event URL',
      descriptor: inlineDescriptor({
        events: {
          status: 'inline',
          eventsUrl: `/recordings/${recordingId}/events`,
        },
      }),
    },
    {
      name: 'an absolute event URL on another origin',
      descriptor: inlineDescriptor({
        events: {
          status: 'inline',
          eventsUrl: `https://attacker.example/shares/${token}/events`,
        },
      }),
    },
  ])('rejects a descriptor with $name', async ({ descriptor }) => {
    const scripted = createScriptedFetch([
      () => recordingResponse(readyEvents()),
      successfulCreationResponder,
      () => jsonResponse(descriptor),
    ]);

    const message = await errorMessage(
      createReplayArtifact(workflowInput(scripted.fetch)),
    );

    expectSafeStageError(message, 'validation');
    expect(scripted.requests).toHaveLength(3);
  });

  it('requires the browser representation to redirect manually to the advertised player', async () => {
    const scripted = createScriptedFetch([
      () => recordingResponse(readyEvents()),
      successfulCreationResponder,
      () => jsonResponse(inlineDescriptor()),
      () =>
        new Response(null, {
          status: 302,
          headers: { location: advertisedPlayerUrl },
        }),
    ]);

    const message = await errorMessage(
      createReplayArtifact(workflowInput(scripted.fetch)),
    );

    expectSafeStageError(message, 'validation', 302);
    expect(scripted.requests[3]?.signal.aborted).toBe(true);
    expect(message).toMatch(/303/i);
  });

  it('rejects a 303 Location that is not exactly the advertised player URL', async () => {
    const scripted = createScriptedFetch([
      () => recordingResponse(readyEvents()),
      successfulCreationResponder,
      () => jsonResponse(inlineDescriptor()),
      () =>
        new Response(null, {
          status: 303,
          headers: {
            location: `/shares/${token}/player?artifact=synthesized-value`,
          },
        }),
    ]);

    const message = await errorMessage(
      createReplayArtifact(workflowInput(scripted.fetch)),
    );

    expectSafeStageError(message, 'validation');
    expect(scripted.requests).toHaveLength(4);
  });

  it('requires the advertised player to return HTML without exposing its body', async () => {
    const responders = inlineValidationResponders();
    responders[2] = () =>
      jsonResponse({ responseSecret, privateApiKey, capability: shareUrl });
    const scripted = createScriptedFetch([
      () => recordingResponse(readyEvents()),
      successfulCreationResponder,
      ...responders,
    ]);

    const message = await errorMessage(
      createReplayArtifact(workflowInput(scripted.fetch)),
    );

    expectSafeStageError(message, 'validation');
    expect(message).toMatch(/text\/html/i);
  });

  it('does not include a validation fetch error that contains the bearer URL', async () => {
    const fetchErrorText = `failed to load ${shareUrl} using ${privateApiKey} ${responseSecret}`;
    const responders = inlineValidationResponders();
    responders[2] = () => {
      throw new Error(fetchErrorText);
    };
    const scripted = createScriptedFetch([
      () => recordingResponse(readyEvents()),
      successfulCreationResponder,
      ...responders,
    ]);

    const message = await errorMessage(
      createReplayArtifact(workflowInput(scripted.fetch)),
    );

    expectSafeStageError(message, 'validation');
    expect(message).not.toContain(fetchErrorText);
  });

  it('rejects unsupported chunked descriptors without following their links', async () => {
    const scripted = createScriptedFetch([
      () => jsonResponse({ status: 'ready' }),
      successfulCreationResponder,
      () =>
        jsonResponse({
          recordingId,
          expiresAt,
          playerUrl: advertisedPlayerUrl,
          events: {
            status: 'chunked',
            indexUrl: `/shares/${token}/events/index`,
          },
        }),
    ]);

    const message = await errorMessage(
      createReplayArtifact(workflowInput(scripted.fetch)),
    );
    expectSafeStageError(message, 'validation');
    expect(scripted.requests).toHaveLength(3);
    scripted.assertComplete();
  });

  it.each(unusableEventAccessCases())(
    'rejects inline event access that returns $name',
    async ({ response }) => {
      const responders = inlineValidationResponders();
      responders[3] = response;
      const scripted = createScriptedFetch([
        () => recordingResponse(readyEvents()),
        successfulCreationResponder,
        ...responders,
      ]);

      const message = await errorMessage(
        createReplayArtifact(workflowInput(scripted.fetch)),
      );

      expectSafeStageError(message, 'validation');
      expect(scripted.requests).toHaveLength(6);
    },
  );

  it.each([
    ['canonical descriptor', 404, 2],
    ['redirecting canonical descriptor', 302, 2],
    ['player', 500, 4],
    ['redirecting player', 302, 4],
    ['events', 404, 5],
    ['redirecting events', 302, 5],
  ] as const)(
    'tags a failed %s check with the validation stage',
    async (_label, status, failureIndex) => {
      const success = inlineValidationResponders();
      success[failureIndex - 2] = () => new Response(null, { status });
      const scripted = createScriptedFetch([
        () => recordingResponse(readyEvents()),
        successfulCreationResponder,
        ...success,
      ]);

      const message = await errorMessage(
        createReplayArtifact(workflowInput(scripted.fetch)),
      );

      expectSafeStageError(message, 'validation', status);
      expect(scripted.requests[failureIndex]?.signal.aborted).toBe(true);
    },
  );
});

describe('createReplayArtifact API origin policy', () => {
  it.each(['', ' ', '\n'])(
    'rejects an empty bearer credential before a request',
    async (invalidKey) => {
      let fetchCalled = false;
      const message = await errorMessage(
        createReplayArtifact({
          ...workflowInput(async () => {
            fetchCalled = true;
            return new Response(null, { status: 401 });
          }),
          authorization: { ...authorization, bearerToken: invalidKey },
        }),
      );

      expectSafeStageError(message, 'readiness');
      if (invalidKey.trim().length > 0) {
        expect(message).not.toContain(invalidKey);
      }
      expect(fetchCalled).toBe(false);
    },
  );

  it.each([
    'https://mock.example',
    'http://api.rrweb.com',
    'https://user:password@api.rrweb.com',
    'https://api.rrweb.com/private-path',
    'https://api.rrweb.com/.',
    'https://api.rrweb.com/%2e',
    'https://api.rrweb.com?private=query',
    'https://api.rrweb.com#private-fragment',
  ])(
    'rejects production credentials for an unsafe API base %s',
    async (base) => {
      let fetchCalled = false;
      const message = await errorMessage(
        createReplayArtifact({
          ...workflowInput(async () => {
            fetchCalled = true;
            return new Response(null, { status: 401 });
          }),
          apiBaseUrl: base,
          authorization: {
            ...authorization,
            bearerToken: productionPrivateApiKey,
          },
        }),
      );

      expectSafeStageError(message, 'readiness');
      expect(message).not.toContain(productionPrivateApiKey);
      expect(fetchCalled).toBe(false);
    },
  );

  it.each(['https://api.rrweb.com', 'https://api.rrwebcloud.com'])(
    'allows a production credential for %s',
    async (base) => {
      let requestUrl = '';
      const message = await errorMessage(
        createReplayArtifact({
          ...workflowInput(async (input) => {
            requestUrl = new Request(input).url;
            return new Response(null, { status: 401 });
          }),
          apiBaseUrl: base,
          authorization: {
            ...authorization,
            bearerToken: productionPrivateApiKey,
            allowedApiOrigins: [
              'https://api.rrweb.com',
              'https://api.rrwebcloud.com',
            ],
          },
        }),
      );

      expectSafeStageError(message, 'readiness', 401);
      expect(requestUrl).toBe(`${base}/recordings/${recordingId}/shareability`);
    },
  );

  it('rejects a test credential for an arbitrary HTTPS origin', async () => {
    let fetchCalled = false;
    const message = await errorMessage(
      createReplayArtifact({
        ...workflowInput(async () => {
          fetchCalled = true;
          return new Response(null, { status: 401 });
        }),
        apiBaseUrl: 'https://attacker.example',
      }),
    );

    expectSafeStageError(message, 'readiness');
    expect(fetchCalled).toBe(false);
  });

  it.each([
    'https://rrweb-fixture.invalid',
    'https://rrweb-fixture.invalid:443',
    'https://rrweb-fixture.invalid:4173',
    'https://rrweb-fixture.invalid:65535',
  ])(
    'rejects a production credential for reserved replay fixture origin %s',
    async (base) => {
      let fetchCalled = false;
      const message = await errorMessage(
        createReplayArtifact({
          ...workflowInput(async () => {
            fetchCalled = true;
            return new Response(null, { status: 401 });
          }),
          apiBaseUrl: base,
          authorization: {
            ...authorization,
            bearerToken: productionPrivateApiKey,
          },
        }),
      );

      expectSafeStageError(message, 'readiness');
      expect(fetchCalled).toBe(false);
    },
  );

  it.each([
    'http://rrweb-fixture.invalid',
    'https://sub.rrweb-fixture.invalid',
    'https://rrweb-fixture.invalid.attacker.example',
    'https://xn--rrweb-fixture-9za.invalid',
    'https://user:password@rrweb-fixture.invalid',
    'https://rrweb-fixture.invalid:0',
    'https://rrweb-fixture.invalid:65536',
    'https://rrweb-fixture.invalid:-1',
    'https://rrweb-fixture.invalid:not-a-port',
    'https://rrweb-fixture.invalid/private-path',
    'https://rrweb-fixture.invalid?private=query',
    'https://rrweb-fixture.invalid#private-fragment',
  ])(
    'rejects a test credential for replay fixture lookalike %s',
    async (base) => {
      let fetchCalled = false;
      const message = await errorMessage(
        createReplayArtifact({
          ...workflowInput(async () => {
            fetchCalled = true;
            return new Response(null, { status: 401 });
          }),
          apiBaseUrl: base,
        }),
      );

      expectSafeStageError(message, 'readiness');
      expect(fetchCalled).toBe(false);
    },
  );

  it.each([
    'https://rrweb-fixture.invalid',
    'https://rrweb-fixture.invalid:4173',
    'https://rrweb-fixture.invalid:65535',
  ])(
    'allows an authorization explicitly attested for fixture origin %s',
    async (base) => {
      let requestUrl = '';
      const message = await errorMessage(
        createReplayArtifact({
          ...workflowInput(async (input) => {
            requestUrl = new Request(input).url;
            return new Response(null, { status: 401 });
          }),
          apiBaseUrl: base,
          authorization: {
            ...authorization,
            allowedApiOrigins: [base],
          },
        }),
      );

      expectSafeStageError(message, 'readiness', 401);
      expect(requestUrl).toBe(`${base}/recordings/${recordingId}/shareability`);
    },
  );

  it.each([
    'https://api.rrweb.com',
    'https://api.rrwebcloud.com',
    'http://127.0.0.1:4173',
    'http://[::1]:4173',
  ])('allows a test credential for isolated API base %s', async (base) => {
    let requestUrl = '';
    const message = await errorMessage(
      createReplayArtifact({
        ...workflowInput(async (input) => {
          requestUrl = new Request(input).url;
          return new Response(null, { status: 401 });
        }),
        apiBaseUrl: base,
        authorization: { ...authorization, allowedApiOrigins: [base] },
      }),
    );

    expectSafeStageError(message, 'readiness', 401);
    expect(requestUrl).toBe(`${base}/recordings/${recordingId}/shareability`);
  });

  it('validates a short https://s.rrweb.com/{22-char} share directly without a 303 redirect or credentials', async () => {
    const shortToken = '7kP9xM2vQ4nR8wL1tB5cHj';
    const shortUrl = `https://s.rrweb.com/${shortToken}`;
    const shortArtifact = { recordingId, url: shortUrl, expiresAt };
    const scripted = createScriptedFetch([
      () => jsonResponse({ status: 'ready' }),
      () =>
        jsonResponse(shortArtifact, {
          status: 201,
          headers: { location: shortUrl },
        }),
      (request) => {
        expect(request.url).toBe(shortUrl);
        expect(request.headers.has('authorization')).toBe(false);
        expect(request.headers.get('accept')).toBe('application/json');
        return jsonResponse({
          recordingId,
          expiresAt,
          playerUrl: `/${shortToken}`,
          events: { status: 'inline', eventsUrl: `/${shortToken}/events` },
        });
      },
      (request) => {
        expect(request.url).toBe(shortUrl);
        expect(request.headers.has('authorization')).toBe(false);
        expect(request.headers.get('accept')).toBe('text/html');
        return new Response('<!doctype html><html><body>player</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      },
      (request) => {
        expect(request.url).toBe(`https://s.rrweb.com/${shortToken}/events`);
        expect(request.headers.has('authorization')).toBe(false);
        return jsonResponse(readyEvents());
      },
    ]);

    const result = await createReplayArtifact({
      ...workflowInput(scripted.fetch),
      apiBaseUrl: 'https://api.rrweb.com',
      authorization: {
        ...authorization,
        allowedApiOrigins: ['https://api.rrweb.com'],
      },
    });

    expect(result).toEqual(shortArtifact);
    scripted.assertComplete();
  });

  it('validates a 22-character token under /shares/ through the 303 redirect', async () => {
    const shortToken = '7kP9xM2vQ4nR8wL1tB5cHj';
    const url = `${apiBaseUrl}/shares/${shortToken}`;
    const playerUrl = advertisedPlayerUrl.replace(token, shortToken);
    const eventsUrl = advertisedInlineEventsUrl.replace(token, shortToken);
    const scripted = createScriptedFetch([
      () => jsonResponse({ status: 'ready' }),
      () =>
        jsonResponse(
          { recordingId, url, expiresAt },
          { status: 201, headers: { location: url } },
        ),
      () =>
        jsonResponse(
          inlineDescriptor({
            playerUrl,
            events: { status: 'inline', eventsUrl },
          }),
        ),
      () =>
        new Response(null, { status: 303, headers: { location: playerUrl } }),
      (request) => {
        expect(request.url).toBe(`${apiBaseUrl}${playerUrl}`);
        return new Response('<!doctype html><title>Replay</title>', {
          headers: { 'content-type': 'text/html; charset=UTF-8' },
        });
      },
      (request) => {
        expect(request.url).toBe(`${apiBaseUrl}${eventsUrl}`);
        return jsonResponse(readyEvents());
      },
    ]);

    await expect(
      createReplayArtifact(workflowInput(scripted.fetch)),
    ).resolves.toEqual({ recordingId, url, expiresAt });
    scripted.assertComplete();
  });

  it('rejects https://s.rrweb.com/{token} when the configured API host is not live', async () => {
    const shortToken = '7kP9xM2vQ4nR8wL1tB5cHj';
    const shortUrl = `https://s.rrweb.com/${shortToken}`;
    const previewOrigin = 'https://preview.rrwebcloud.workers.dev';
    const scripted = createScriptedFetch([
      () => jsonResponse({ status: 'ready' }),
      () =>
        jsonResponse(
          { recordingId, url: shortUrl, expiresAt },
          { status: 201, headers: { location: shortUrl } },
        ),
    ]);

    const message = await errorMessage(
      createReplayArtifact({
        ...workflowInput(scripted.fetch),
        apiBaseUrl: previewOrigin,
        authorization: {
          ...authorization,
          allowedApiOrigins: [previewOrigin],
        },
      }),
    );

    expectSafeStageError(message, 'sharing');
    scripted.assertComplete();
  });

  it.each([
    ['https://s.rrweb.com', true],
    ['https://s.rrweb.com:8443', false],
    ['https://s.example.com', false],
  ])('trusts a short link on %s: %s', (origin, trusted) => {
    const shortToken = '7kP9xM2vQ4nR8wL1tB5cHj';

    expect(
      parseCanonicalArtifact(
        { recordingId, url: `${origin}/${shortToken}`, expiresAt },
        apiBaseUrl,
      )?.canonical,
    ).toEqual(
      trusted ? { origin, token: shortToken, mode: 'short' } : undefined,
    );
  });
});
