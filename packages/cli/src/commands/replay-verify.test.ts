import { describe, expect, it } from 'vite-plus/test';
import { runReplayVerifyCommand } from './replay-verify.js';

const recordingId = '550e8400-e29b-41d4-a716-446655440000';
const token = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde';
const artifact = {
  recordingId,
  url: `https://api.rrweb.com/shares/${token}`,
  expiresAt: 2_000_000_000,
};
const context = (value: unknown) => {
  const out: string[] = [],
    err: string[] = [];
  let exit = 0,
    requests = 0;
  return {
    dependencies: {
      readStdin: async () => JSON.stringify(value),
      writeStdout: (text: string) => out.push(text),
      writeStderr: (text: string) => err.push(text),
      setExitCode: (code: number) => {
        exit = code;
      },
      fetch: (async (url, init) => {
        requests++;
        expect(init?.method).toBeUndefined();
        expect(new Headers(init?.headers).has('authorization')).toBe(false);
        if (String(url).endsWith('/player'))
          return new Response('<html></html>', {
            headers: { 'content-type': 'text/html' },
          });
        if (String(url).endsWith('/events'))
          return Response.json([{ type: 2, timestamp: 1, data: {} }]);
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
      }) satisfies typeof fetch,
    },
    result: () => ({ out, err, exit, requests }),
  };
};
describe('verify command', () => {
  it('rejects a self-consistent fabricated share without fetching or launching', async () => {
    const run = context({
      ...artifact,
      url: `https://fake-replay.test/shares/${token}`,
    });
    let launches = 0;
    await runReplayVerifyCommand(
      { browser: true },
      {
        ...run.dependencies,
        browserVerifier: async () => {
          launches++;
          return {
            playback: { status: 'passed', code: 'PLAYBACK_EXECUTED' },
            assertions: [],
            captions: [],
            privacy: [],
          };
        },
      },
    );
    const result = run.result();
    expect(result.exit).toBe(1);
    expect(result.requests).toBe(0);
    expect(launches).toBe(0);
    expect(result.err).toEqual([]);
    expect(JSON.parse(result.out[0]!)).toMatchObject({
      status: 'failed',
      checks: {
        api: { status: 'failed', code: 'API_ORIGIN_UNTRUSTED' },
        playback: { status: 'unverified' },
      },
    });
    expect(result.out.join('')).not.toContain(token);
  });
  it('returns a separate unverified JSON report for successful API-only verification', async () => {
    const run = context(artifact);
    await runReplayVerifyCommand({}, run.dependencies);
    const result = run.result();
    expect(result.exit).toBe(1);
    expect(result.err).toEqual([]);
    expect(JSON.parse(result.out[0]!)).toMatchObject({
      schemaVersion: 'rrweb.verification/1',
      status: 'unverified',
      checks: { api: { status: 'passed' }, playback: { status: 'unverified' } },
    });
    expect(result.out.join('')).not.toContain(token);
    expect(result.requests).toBe(8);
  });
  it('exits successfully only when requested browser playback also passes', async () => {
    const run = context(artifact);
    await runReplayVerifyCommand(
      { browser: true },
      {
        ...run.dependencies,
        browserVerifier: async () => ({
          playback: { status: 'passed', code: 'PLAYBACK_EXECUTED' },
          assertions: [],
          captions: [],
          privacy: [],
        }),
      },
    );
    expect(run.result().exit).toBe(0);
    expect(JSON.parse(run.result().out[0]!)).toMatchObject({
      status: 'passed',
    });
  });
  it('reports the configured duration limit and rejects invalid limits before requests', async () => {
    const run = context(artifact);
    await runReplayVerifyCommand(
      { maxDurationSeconds: '7200' },
      run.dependencies,
    );
    expect(JSON.parse(run.result().out[0]!)).toMatchObject({
      configuration: {
        maxDurationSeconds: 7200,
        timingToleranceMs: 100,
        mode: 'checkpoints',
      },
    });
    for (const value of ['0', '-1', '1.5', '86401', 'infinity']) {
      const invalid = context(artifact);
      await runReplayVerifyCommand(
        { maxDurationSeconds: value },
        invalid.dependencies,
      );
      expect(invalid.result()).toMatchObject({ exit: 2, requests: 0, out: [] });
    }
  });
  it('rejects altered strict protocol-1 input before any request', async () => {
    const run = context({ ...artifact, verification: true });
    await runReplayVerifyCommand({}, run.dependencies);
    expect(run.result()).toMatchObject({ exit: 2, requests: 0, out: [] });
    expect(run.result().err.join('')).not.toContain(token);
  });
  it('rejects invalid expectation files without network work or sensitive diagnostics', async () => {
    const run = context(artifact);
    await runReplayVerifyCommand(
      { expect: '/missing/private/secret-file' },
      run.dependencies,
    );
    expect(run.result()).toMatchObject({ exit: 2, requests: 0, out: [] });
    expect(run.result().err.join('')).not.toContain('secret-file');
  });
});
