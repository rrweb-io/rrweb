import { describe, expect, it } from 'vite-plus/test';
import { createHash } from 'node:crypto';
import { verifyReplay } from './verification.js';
import { captureTest, verifyCapture } from './capture-evidence.js';
import {
  captureReceiptSchema,
  verificationExpectationsSchema,
  unavailable,
} from './verification-contracts.js';
import { verifyBrowser } from './browser-verification.js';

const recordingId = '550e8400-e29b-41d4-a716-446655440000';
const token = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde';
const artifact = {
  recordingId,
  url: `https://api.rrweb.com/shares/${token}`,
  expiresAt: 2_000_000_000,
};
const receipt = captureReceiptSchema.parse({
  schemaVersion: 'rrweb.capture/1',
  recordingId,
  runId: recordingId,
  commit: 'a'.repeat(40),
  testId: 'checkout journey',
  recorderVersion: '2.1.0',
  privacy: { includePii: false, maskAllInputs: true },
  assertionStatus: 'passed',
  terminalTimestamp: 300,
});
const events = [
  { type: 2, timestamp: 100, data: { node: {} } },
  { type: 3, timestamp: 200, data: { source: 5, id: 1, text: 'done' } },
  {
    type: 5,
    timestamp: 300,
    data: {
      tag: 'verification-complete',
      payload: {
        runId: receipt.runId,
        commit: receipt.commit,
        testId: receipt.testId,
      },
    },
  },
];
const data = {
  events,
  eventsSha256: createHash('sha256')
    .update(JSON.stringify(events))
    .digest('hex'),
  playerUrl: `${artifact.url}/player`,
  eventsUrl: `${artifact.url}/events`,
};
const expectations = verificationExpectationsSchema.parse({
  schemaVersion: 'rrweb.expectations/1',
  assertions: [{ id: 'result', atMs: 150, selector: '#result', text: 'Done' }],
});
function service(getEvents: () => unknown = () => events): typeof fetch {
  return async (url, init) => {
    expect(new Headers(init?.headers).has('authorization')).toBe(false);
    expect(init?.redirect).toBe('manual');
    const requestUrl = String(url);
    if (requestUrl.endsWith('/events')) return Response.json(getEvents());
    if (requestUrl.endsWith('/player'))
      return new Response('<html></html>', {
        headers: { 'content-type': 'text/html' },
      });
    if (new Headers(init?.headers).get('accept') === 'text/html')
      return new Response(null, {
        status: 303,
        headers: { location: `/shares/${token}/player` },
      });
    return Response.json({
      recordingId,
      expiresAt: artifact.expiresAt,
      playerUrl: `/shares/${token}/player`,
      events: { status: 'inline', eventsUrl: `/shares/${token}/events` },
    });
  };
}
describe('existing replay verification', () => {
  it.each([
    'https://fake-replay.test',
    'https://api.rrweb.com.fake-replay.test',
    'https://api.rrweb.com:8443',
    'https://127.0.0.1',
  ])(
    'rejects untrusted origin %s before fetching or launching a browser',
    async (origin) => {
      let requests = 0;
      let launches = 0;
      const report = await verifyReplay({
        artifact: { ...artifact, url: `${origin}/shares/${token}` },
        expectations,
        receipt,
        browser: true,
        fetch: async () => {
          requests++;
          throw new Error('must not fetch');
        },
        browserVerifier: async () => {
          launches++;
          throw new Error('must not launch');
        },
      });
      expect(requests).toBe(0);
      expect(launches).toBe(0);
      expect(report.status).toBe('failed');
      expect(report.checks.api.code).toBe('API_ORIGIN_UNTRUSTED');
      expect(report.checks.capture.status).toBe('unverified');
      expect(report.checks.assertions[0]?.status).toBe('unverified');
      expect(JSON.stringify(report)).not.toContain(token);
    },
  );
  it('calculates duration and stability at the maximum accepted event count', async () => {
    const maximumEvents = Array.from({ length: 100_000 }, (_, timestamp) => ({
      type: 2,
      timestamp,
      data: { node: {} },
    }));
    const report = await verifyReplay({
      artifact,
      expectations,
      browser: false,
      fetch: service(() => maximumEvents),
    });
    expect(report.eventCount).toBe(100_000);
    expect(report.durationMs).toBe(99_999);
    expect(report.checks.api.status).toBe('passed');
    expect(report.checks.stability.status).toBe('passed');
    expect(report.status).toBe('unverified');
  });
  it.each(['event count', 'response bytes'])(
    'bounds verifier %s without creating a share',
    async (limit) => {
      const largeEvents =
        limit === 'event count'
          ? Array.from({ length: 100_001 }, () => events[0])
          : [
              ...events,
              {
                type: 5,
                timestamp: 400,
                data: { text: 'a'.repeat(10 * 1024 * 1024) },
              },
            ];
      const report = await verifyReplay({
        artifact,
        expectations,
        browser: false,
        fetch: service(() => largeEvents),
      });
      expect(report.checks.api.code).toBe('API_VALIDATION_FAILED');
      expect(report.status).toBe('failed');
    },
  );
  it('retains strict share protocol and separate results without the bearer URL', async () => {
    const report = await verifyReplay({
      artifact,
      expectations,
      receipt,
      browser: false,
      fetch: service(),
    });
    expect(report.status).toBe('unverified');
    expect(report.checks.api.status).toBe('passed');
    expect(report.checks.capture.status).toBe('passed');
    expect(report.checks.assertions[0]?.status).toBe('unverified');
    expect(JSON.stringify(report)).not.toContain(token);
  });
  it('does not accept a snapshot without its terminal interaction', async () => {
    const report = await verifyReplay({
      artifact,
      expectations,
      receipt,
      browser: false,
      fetch: service(() => events.slice(0, 1)),
    });
    expect(report.checks.api.status).toBe('passed');
    expect(report.checks.capture.code).toBe('CAPTURE_TERMINAL_NOT_INGESTED');
    expect(report.status).toBe('failed');
  });
  it('records the ingested terminal timestamp and accepts a later complete readback', async () => {
    const incomplete = await verifyReplay({
      artifact,
      expectations,
      receipt,
      browser: false,
      fetch: service(() => events.slice(0, 2)),
    });
    expect(incomplete.checks.capture.status).toBe('failed');
    const complete = await verifyReplay({
      artifact,
      expectations,
      receipt,
      browser: false,
      fetch: service(),
    });
    expect(complete.checks.capture).toMatchObject({
      status: 'passed',
      terminalTimestamp: 300,
      terminalEventIndex: 2,
    });
  });
  it('invalidates a recording changed during verification', async () => {
    let count = 0;
    const report = await verifyReplay({
      artifact,
      expectations,
      browser: false,
      fetch: service(() =>
        ++count === 1
          ? events
          : [...events, { type: 3, timestamp: 400, data: {} }],
      ),
    });
    expect(report.checks.stability.code).toBe('EVIDENCE_CHANGED');
  });
  it('keeps missing browsers and their requested checks unverified', async () => {
    const result = await verifyBrowser(
      { artifactUrl: artifact.url, data, expectations },
      async () => {
        throw new Error('missing browser');
      },
    );
    expect(result.playback.code).toBe('BROWSER_UNAVAILABLE');
    expect(result.assertions[0]?.status).toBe('unverified');
  });
  it('propagates failed replay assertions independently of API success', async () => {
    const report = await verifyReplay({
      artifact,
      expectations,
      browser: true,
      fetch: service(),
      browserVerifier: async () => ({
        ...unavailable(expectations, 'TEST'),
        playback: { status: 'passed', code: 'PLAYBACK_EXECUTED' },
        assertions: [
          { id: 'result', status: 'failed', code: 'REPLAY_ASSERTION_FAILED' },
        ],
      }),
    });
    expect(report.status).toBe('failed');
    expect(report.checks.api.status).toBe('passed');
  });
});
describe('capture evidence', () => {
  it('rejects bookkeeping, empty mutations and interactions before the snapshot', () => {
    for (const detail of [
      { source: 0, adds: [], removes: [], texts: [], attributes: [] },
      { source: 10, family: 'Example', fontSource: 'url(example)' },
      { source: 5 },
    ])
      expect(
        verifyCapture(receipt, recordingId, {
          ...data,
          events: [
            events[0]!,
            { type: 3, timestamp: 200, data: detail },
            events[2]!,
          ],
        }).code,
      ).toBe('CAPTURE_INTERACTION_MISSING');
    expect(
      verifyCapture(receipt, recordingId, {
        ...data,
        events: [{ ...events[1]!, timestamp: 50 }, events[0]!, events[2]!],
      }).code,
    ).toBe('CAPTURE_INTERACTION_MISSING');
  });
  it('rejects failed tests, wrong recording, wrong identity, unordered events and digest changes', () => {
    expect(
      verifyCapture(
        { ...receipt, assertionStatus: 'failed' },
        recordingId,
        data,
      ).code,
    ).toBe('CAPTURE_TEST_FAILED');
    expect(verifyCapture(receipt, 'other', data).code).toBe(
      'CAPTURE_RECORDING_MISMATCH',
    );
    expect(
      verifyCapture({ ...receipt, runId: 'other' }, recordingId, data).status,
    ).toBe('failed');
    expect(
      verifyCapture(
        { ...receipt, eventsSha256: 'b'.repeat(64) },
        recordingId,
        data,
      ).code,
    ).toBe('EVIDENCE_CHANGED');
    expect(
      verifyCapture(receipt, recordingId, {
        ...data,
        events: [events[1]!, events[0]!, events[2]!],
      }).code,
    ).toBe('CAPTURE_EVENTS_UNORDERED');
    expect(
      verifyCapture(receipt, recordingId, {
        ...data,
        events: [events[0]!, events[2]!],
      }).code,
    ).toBe('CAPTURE_INTERACTION_MISSING');
  });
  it('emits completion only after the existing test passes and retains the recording ID', async () => {
    const calls: string[] = [];
    const client = {
      start: async (options: unknown) => {
        expect(options).toEqual({
          includePii: false,
          maskAllInputs: true,
          jsEntrypoint: 'cli',
        });
        calls.push('start');
      },
      getRecordingId: async () => recordingId,
      complete: async () => {
        calls.push('complete');
        return 300;
      },
      stop: async (reset: boolean) => {
        calls.push(`stop:${reset}`);
      },
    };
    const output = await captureTest({
      client,
      source: receipt,
      test: async () => {
        calls.push('assert');
      },
    });
    expect(output.assertionStatus).toBe('passed');
    expect(calls).toEqual(['start', 'assert', 'complete', 'stop:false']);
    calls.length = 0;
    await expect(
      captureTest({
        client,
        source: receipt,
        test: async () => {
          throw new Error('failed assertion');
        },
      }),
    ).rejects.toThrow('failed assertion');
    expect(calls).toEqual(['start', 'stop:true']);
  });

  it('verifies a short https://s.rrweb.com/{22-char} link through both API passes and browser verification', async () => {
    const shortToken = '7kP9xM2vQ4nR8wL1tB5cHj';
    const shortArtifact = {
      recordingId,
      url: `https://s.rrweb.com/${shortToken}`,
      expiresAt: artifact.expiresAt,
    };
    const seenBrowserInputs: Array<{
      artifactUrl: string;
      playerUrl: string;
      eventsUrl: string;
    }> = [];
    const report = await verifyReplay({
      artifact: shortArtifact,
      expectations,
      receipt,
      browser: true,
      fetch: async (url, init) => {
        expect(new Headers(init?.headers).has('authorization')).toBe(false);
        expect(init?.redirect).toBe('manual');
        const requestUrl = String(url);
        if (requestUrl === `https://s.rrweb.com/${shortToken}/events`) {
          return Response.json(events);
        }
        if (
          requestUrl === shortArtifact.url &&
          new Headers(init?.headers).get('accept') === 'text/html'
        ) {
          return new Response('<html><body>player</body></html>', {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
          });
        }
        if (requestUrl === shortArtifact.url) {
          return Response.json({
            recordingId,
            expiresAt: shortArtifact.expiresAt,
            playerUrl: `/${shortToken}`,
            events: { status: 'inline', eventsUrl: `/${shortToken}/events` },
          });
        }
        throw new Error(`unexpected fetch: ${requestUrl}`);
      },
      browserVerifier: async (browserInput) => {
        seenBrowserInputs.push({
          artifactUrl: browserInput.artifactUrl,
          playerUrl: browserInput.data.playerUrl,
          eventsUrl: browserInput.data.eventsUrl,
        });
        return {
          playback: { status: 'passed', code: 'PLAYBACK_VERIFIED' },
          assertions: [
            { id: 'result', status: 'passed', code: 'ASSERTION_PASSED' },
          ],
          captions: [],
          privacy: [],
        };
      },
    });

    expect(report.status).toBe('passed');
    expect(report.checks.api.code).toBe('API_VALIDATED');
    expect(report.checks.stability.code).toBe('EVIDENCE_STABLE');
    expect(seenBrowserInputs).toEqual([
      {
        artifactUrl: shortArtifact.url,
        playerUrl: shortArtifact.url,
        eventsUrl: `https://s.rrweb.com/${shortToken}/events`,
      },
    ]);
  });

  it('rejects https://s.rrweb.com with an explicit port as untrusted', async () => {
    const shortToken = '7kP9xM2vQ4nR8wL1tB5cHj';
    let requests = 0;
    const report = await verifyReplay({
      artifact: {
        recordingId,
        url: `https://s.rrweb.com:8443/${shortToken}`,
        expiresAt: artifact.expiresAt,
      },
      expectations,
      browser: false,
      fetch: async () => {
        requests += 1;
        throw new Error('must not fetch');
      },
    });
    expect(requests).toBe(0);
    expect(report.status).toBe('failed');
    expect(report.checks.api.code).toBe('API_ORIGIN_UNTRUSTED');
  });
});
