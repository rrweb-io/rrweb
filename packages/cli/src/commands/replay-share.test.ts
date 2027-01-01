import { Writable } from 'node:stream';
import { Command } from 'commander';
import { describe, expect, it, vi } from 'vite-plus/test';
import {
  runReplayShareCommand,
  runReplayRevokeCommand,
  registerReplayShareCommands,
} from './replay-share.js';
import { runCliFromProcess } from './run-cli-from-process.js';
import type { CreateReplayArtifactInput } from '../replay/replay-api.js';

const recordingId = '550e8400-e29b-41d4-a716-446655440000';
const origin = 'https://api.rrweb.com';
const artifact = {
  recordingId,
  url: `${origin}/shares/${'a'.repeat(43)}`,
  expiresAt: 1900000000,
};
const options = { skillProtocol: '1', recordingId, json: true };
function dependencies() {
  return {
    env: { RRWEB_PRIVATE_API_KEY: 'test_secret_key_rr_synthetic' },
    createRuntime: vi.fn(async () => {
      throw new Error('No credential-store access expected');
    }),
    createArtifact: vi.fn(
      async (_input: CreateReplayArtifactInput) => artifact,
    ),
    revokeArtifact: vi.fn(async () => undefined),
    writeStdout: vi.fn(),
    writeReplayShare: vi.fn(),
  };
}

describe('platform-independent replay sharing', () => {
  it('checks compatibility without credentials, networking, or a Git repository', async () => {
    const deps = dependencies();
    await runReplayShareCommand(
      { check: true, skillProtocol: '1' },
      { ...deps, env: { RRWEB_SHARE_EXPIRES_IN_SECONDS: 'invalid' } },
    );
    expect(deps.writeStdout).toHaveBeenCalledWith(
      'rrweb replay share protocol 1 ready\n',
    );
    expect(deps.createArtifact).not.toHaveBeenCalled();
    expect(deps.createRuntime).not.toHaveBeenCalled();
  });
  it('uses the configured share lifetime', async () => {
    const deps = dependencies();
    await runReplayShareCommand(options, {
      ...deps,
      env: { ...deps.env, RRWEB_SHARE_EXPIRES_IN_SECONDS: '604800' },
    });
    expect(deps.createArtifact.mock.calls[0]?.[0].expiresInSeconds).toBe(
      604800,
    );
  });
  it('returns only the validated artifact without a platform update', async () => {
    const deps = dependencies();
    await runReplayShareCommand(options, deps);
    expect(deps.writeReplayShare).toHaveBeenCalledExactlyOnceWith(artifact);
    expect(deps.writeStdout).not.toHaveBeenCalled();
    expect(deps.createRuntime).not.toHaveBeenCalled();
    expect(deps.createArtifact.mock.calls[0]?.[0]).toMatchObject({
      recordingId,
      apiBaseUrl: origin,
      expiresInSeconds: 2592000,
    });
    expect(deps.revokeArtifact).not.toHaveBeenCalled();
  });
  it.each([
    { json: false },
    { recordingId: 'bad' },
    { skillProtocol: '2' },
    { expiresInSeconds: '3599' },
  ])('rejects invalid arguments before side effects: %j', async (overrides) => {
    const deps = dependencies();
    await expect(
      runReplayShareCommand({ ...options, ...overrides }, deps),
    ).rejects.toThrow('arguments:');
    expect(deps.createArtifact).not.toHaveBeenCalled();
    expect(deps.createRuntime).not.toHaveBeenCalled();
  });
  it('revokes when the output consumer fails', async () => {
    const deps = dependencies();
    deps.writeReplayShare.mockImplementation(() => {
      throw new Error('output closed');
    });
    await expect(runReplayShareCommand(options, deps)).rejects.toThrow(
      'share revoked',
    );
    expect(deps.revokeArtifact).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ artifact }),
    );
  });
  it('reports unconfirmed revocation after an output failure', async () => {
    const deps = dependencies();
    deps.writeReplayShare.mockImplementation(() => {
      throw new Error('output closed');
    });
    deps.revokeArtifact.mockRejectedValue(new Error('network failure'));
    await expect(runReplayShareCommand(options, deps)).rejects.toThrow(
      'share revocation failed',
    );
  });
  it('rejects an artifact from a different origin without emitting its URL', async () => {
    const deps = dependencies();
    deps.createArtifact.mockResolvedValue({
      ...artifact,
      url: `https://evil.invalid/shares/${'a'.repeat(43)}`,
    });
    await expect(runReplayShareCommand(options, deps)).rejects.toThrow(
      'malformed',
    );
    expect(deps.writeReplayShare).not.toHaveBeenCalled();
  });
  it.each([artifact.url, 'https://s.rrweb.com/7kP9xM2vQ4nR8wL1tB5cHj'])(
    'accepts share JSON for %s on stdin and revokes on the API origin',
    async (url) => {
      const deps = dependencies();
      const share = { ...artifact, url };
      await runReplayRevokeCommand(
        { skillProtocol: '1' },
        { ...deps, readStdin: async () => JSON.stringify(share) },
      );
      expect(deps.revokeArtifact).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ artifact: share, apiBaseUrl: origin }),
      );
      expect(deps.writeStdout).toHaveBeenCalledWith('{"revoked":true}\n');
    },
  );
  it.each([
    'invalid',
    JSON.stringify({
      ...artifact,
      url: 'https://evil.invalid/shares/' + 'a'.repeat(43),
    }),
    JSON.stringify({ ...artifact, url: `${origin}/7kP9xM2vQ4nR8wL1tB5cHj` }),
    ' '.repeat(17000),
  ])(
    'rejects malformed or foreign revocation input before authentication',
    async (text) => {
      const deps = dependencies();
      await expect(
        runReplayRevokeCommand(
          { skillProtocol: '1' },
          { ...deps, readStdin: async () => text },
        ),
      ).rejects.toThrow('arguments:');
      expect(deps.createRuntime).not.toHaveBeenCalled();
      expect(deps.revokeArtifact).not.toHaveBeenCalled();
    },
  );
  it('does not report successful revocation when deletion fails', async () => {
    const deps = dependencies();
    deps.revokeArtifact.mockRejectedValue(new Error('delete failed'));
    await expect(
      runReplayRevokeCommand(
        { skillProtocol: '1' },
        { ...deps, readStdin: async () => JSON.stringify(artifact) },
      ),
    ).rejects.toThrow();
    expect(deps.writeStdout).not.toHaveBeenCalled();
  });
  it('registers platform-independent commands and rejects platform options', async () => {
    const deps = dependencies();
    const program = new Command();
    const replay = program.command('replay');
    registerReplayShareCommands(replay, {
      ...deps,
      writeStderr: vi.fn(),
      setExitCode: vi.fn(),
    });
    await program.parseAsync(
      [
        'replay',
        'share',
        '--skill-protocol',
        '1',
        '--recording-id',
        recordingId,
        '--json',
      ],
      { from: 'user' },
    );
    expect(deps.writeReplayShare).toHaveBeenCalledWith(artifact);
    const share = replay.commands.find((c) => c.name() === 'share');
    expect(share?.options.map((o) => o.long)).not.toContain('--pr');
  });
  it.each([false, true])(
    'handles the explicit JSON output boundary with brokenPipe=%s',
    async (brokenPipe) => {
      const mockFetch = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async (input, init) => {
          const request = new Request(input, init);
          if (request.method === 'DELETE')
            return new Response(null, { status: 204 });
          if (request.url.endsWith('/shareability'))
            return Response.json({ status: 'ready' });
          if (request.method === 'POST')
            return Response.json(artifact, {
              status: 201,
              headers: { location: artifact.url },
            });
          if (request.url.endsWith('/player'))
            return new Response('<html></html>', {
              headers: { 'content-type': 'text/html' },
            });
          if (request.url.endsWith('/events'))
            return Response.json([{ type: 2, timestamp: 1, data: {} }]);
          if (request.headers.get('accept') === 'text/html')
            return new Response(null, {
              status: 303,
              headers: { location: `/shares/${'a'.repeat(43)}/player` },
            });
          return Response.json({
            recordingId,
            expiresAt: artifact.expiresAt,
            playerUrl: `/shares/${'a'.repeat(43)}/player`,
            events: {
              status: 'inline',
              eventsUrl: `/shares/${'a'.repeat(43)}/events`,
            },
          });
        });
      vi.stubEnv('RRWEB_PRIVATE_API_KEY', 'test_secret_key_rr_synthetic');
      let output = '';
      let errors = '';
      try {
        const code = await runCliFromProcess({
          argv: [
            'node',
            'rrweb',
            'replay',
            'share',
            '--skill-protocol',
            '1',
            '--recording-id',
            recordingId,
            '--json',
          ],
          stdout: brokenPipe
            ? new Writable({
                write(_chunk, _encoding, callback) {
                  callback(new Error('broken pipe'));
                },
              })
            : {
                write: (s) => {
                  output += s;
                },
              },
          stderr: {
            write: (s) => {
              errors += s;
            },
          },
        });
        if (brokenPipe) {
          expect(code).toBe(1);
          expect(output).toBe('');
          expect(errors).toBe('Replay sharing failed.\n');
          expect(
            mockFetch.mock.calls.some(([, init]) => init?.method === 'DELETE'),
          ).toBe(true);
        } else {
          expect(code).toBe(0);
          expect(JSON.parse(output)).toEqual(artifact);
          expect(errors).toBe('');
        }
        expect(output).not.toContain('secret_key_rr_');
      } finally {
        mockFetch.mockRestore();
        vi.unstubAllEnvs();
      }
    },
  );
});
