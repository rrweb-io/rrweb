import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, it, expect, vi } from 'vite-plus/test';
import { createHash } from 'node:crypto';
import { selectJourneys } from './selection.js';
import { evaluateJourneys } from './evidence.js';
import { journeyManifestSchema, type RunnerReport } from './contracts.js';

const runId = '550e8400-e29b-41d4-a716-446655440000';
const commit = 'a'.repeat(40);
const manifest = journeyManifestSchema.parse({
  schemaVersion: 'rrweb.journeys/1',
  id: 'change',
  claims: [
    {
      id: 'claim',
      description: 'Access denied',
      file: 'journey.ts',
      test: 'journey',
      assertion: 'denied',
    },
  ],
});
function runner(): RunnerReport {
  return {
    runId,
    commit,
    rootDir: '',
    status: 'passed',
    errors: [],
    tests: [
      {
        id: 'test-id',
        file: 'journey.ts',
        title: 'journey',
        project: '',
        expectedStatus: 'passed',
        attempts: [
          {
            retry: 0,
            status: 'passed',
            errors: [],
            assertions: ['denied'],
            attachments: [],
          },
        ],
      },
    ],
  };
}
function capturedRunner(): RunnerReport {
  const report = runner();
  report.tests[0]!.attempts[0]!.attachments.push({
    claimId: 'claim',
    recordingId: runId,
    receipt: {
      schemaVersion: 'rrweb.capture/1',
      recordingId: runId,
      runId,
      commit,
      testId: 'test-id',
      recorderVersion: 'test',
      assertionStatus: 'passed',
      terminalTimestamp: 3,
      privacy: { includePii: false, maskAllInputs: true },
    },
    eventsJson: JSON.stringify([
      { type: 2, timestamp: 1, data: {} },
      { type: 3, timestamp: 2, data: { source: 5, id: 1, text: 'denied' } },
      {
        type: 5,
        timestamp: 3,
        data: {
          tag: 'verification-complete',
          payload: { runId, commit, testId: 'test-id' },
        },
      },
    ]),
  });
  const attachment = report.tests[0]!.attempts[0]!.attachments[0]!;
  attachment.receipt.eventsSha256 = createHash('sha256')
    .update(attachment.eventsJson)
    .digest('hex');
  return report;
}
async function evaluate(
  report: RunnerReport,
  exitCode = 0,
  selected = manifest,
) {
  return evaluateJourneys({
    runner: report,
    runId,
    commit,
    exitCode,
    manifests: [{ path: '.rrweb/journeys/change.json', manifest: selected }],
  });
}
describe('journey outcomes', () => {
  it('uses real final runner status and designated assertions', async () => {
    expect((await evaluate(runner())).status).toBe('passed');
    const report = runner();
    report.tests[0]!.attempts[0]!.assertions = [];
    expect((await evaluate(report)).claims[0]!.reasons).toContain(
      'DESIGNATED_ASSERTION_MISSING',
    );
  });
  it.each(['skipped', 'failed', 'timedOut', 'interrupted'])(
    'rejects %s tests',
    async (status) => {
      const report = runner();
      report.tests[0]!.attempts[0]!.status = status;
      expect((await evaluate(report)).status).toBe('failed');
    },
  );
  it('rejects missing tests, expected failures, retries and global errors', async () => {
    const missing = runner();
    missing.tests = [];
    expect((await evaluate(missing)).status).toBe('failed');
    const expected = runner();
    expected.tests[0]!.expectedStatus = 'failed';
    expect((await evaluate(expected)).status).toBe('failed');
    const retried = runner();
    retried.tests[0]!.attempts.push({
      ...retried.tests[0]!.attempts[0]!,
      retry: 1,
    });
    expect((await evaluate(retried)).status).toBe('failed');
    const teardown = runner();
    teardown.errors.push('global teardown failed');
    expect((await evaluate(teardown)).status).toBe('failed');
    expect((await evaluate(runner(), 1)).status).toBe('failed');
  });
  it('fails closed on unavailable required evidence and stale runner identity', async () => {
    const required = journeyManifestSchema.parse({
      ...manifest,
      claims: manifest.claims.map((claim) => ({
        ...claim,
        requiredChecks: ['capture'],
      })),
    });
    expect((await evaluate(runner(), 0, required)).status).toBe('failed');
    const report = runner();
    report.commit = 'b'.repeat(40);
    expect((await evaluate(report)).status).toBe('failed');
  });
  it('does not pass after capture when runner teardown fails', async () => {
    const report = capturedRunner();
    const attachment = report.tests[0]!.attempts[0]!.attachments[0]!;
    const raw = JSON.parse(attachment.eventsJson);
    raw[0].originalTimestamp = 99;
    attachment.eventsJson = JSON.stringify(raw, null, 2);
    attachment.receipt.eventsSha256 = createHash('sha256')
      .update(attachment.eventsJson)
      .digest('hex');
    expect((await evaluate(report)).status).toBe('passed');
    attachment.recordingId = '550e8400-e29b-41d4-a716-446655440001';
    expect((await evaluate(report)).claims[0]!.reasons).toContain(
      'CAPTURE_RECORDING_MISMATCH',
    );
    attachment.recordingId = runId;
    attachment.buildCommit = 'b'.repeat(40);
    expect((await evaluate(report)).claims[0]!.reasons).toContain(
      'BUILD_REVISION_MISMATCH',
    );
    delete attachment.buildCommit;
    expect((await evaluate(report, 1)).status).toBe('failed');
    attachment.receipt.testId = 'old-test';
    expect((await evaluate(report)).claims[0]!.reasons).toContain(
      'STALE_CAPTURE_IDENTITY',
    );
  });
});
describe('capture boundaries', () => {
  it.each([
    ['malformed JSON', '{'],
    ['invalid event schema', '[{}]'],
    [
      'too many events',
      JSON.stringify(
        Array.from({ length: 100_001 }, () => ({
          type: 2,
          timestamp: 1,
          data: {},
        })),
      ),
    ],
    [
      'oversized UTF-8 bytes',
      JSON.stringify([
        { type: 2, timestamp: 1, data: { text: 'é'.repeat(6 * 1024 * 1024) } },
      ]),
    ],
  ])(
    'retains every claim and recording identity after %s',
    async (_label, eventsJson) => {
      const report = capturedRunner();
      const good = report.tests[0]!.attempts[0]!.attachments[0]!;
      report.tests[0]!.attempts[0]!.attachments.push({
        ...good,
        claimId: 'bad',
        eventsJson,
      });
      const selected = journeyManifestSchema.parse({
        ...manifest,
        claims: [
          { ...manifest.claims[0]!, id: 'bad', requiredChecks: ['capture'] },
          { ...manifest.claims[0]!, requiredChecks: ['capture'] },
        ],
      });
      const result = await evaluate(report, 0, selected);
      expect(result.status).toBe('failed');
      expect(result.claims).toHaveLength(2);
      expect(result.claims[0]!.reasons).toContain('INVALID_CAPTURE_EVENTS');
      expect(result.claims[0]!.recording?.recordingId).toBe(runId);
      expect(result.claims[0]!.recording?.receipt).toEqual(good.receipt);
      expect(result.claims[1]!.status).toBe('passed');
      expect(result.claims[1]!.recording?.recordingId).toBe(runId);
    },
  );
  it.each([
    'http://127.0.0.1',
    'http://169.254.169.254',
    'https://api.rrweb.com.fake.test',
  ])('rejects replay origin %s without fetching', async (origin) => {
    const report = capturedRunner();
    const attachment = report.tests[0]!.attempts[0]!.attachments[0]!;
    attachment.artifact = {
      recordingId: runId,
      expiresAt: 2_000_000_000,
      url: `${origin}/shares/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde`,
    };
    attachment.expectations = {
      schemaVersion: 'rrweb.expectations/1',
      assertions: [],
      captions: [],
      privacy: [],
    };
    const requests = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('Unexpected network access'));
    try {
      const result = await evaluate(report);
      expect(result.claims[0]!.recording?.replay?.checks.api.code).toBe(
        'API_ORIGIN_UNTRUSTED',
      );
      expect(requests).not.toHaveBeenCalled();
    } finally {
      requests.mockRestore();
    }
  });
});
describe('stacked selection', () => {
  it('B excludes A manifests, allows explicit inheritance and labels dirty/untracked inputs', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'journey-selection-'));
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    const save = (name: string) =>
      writeFileSync(
        join(cwd, `.rrweb/journeys/${name}.json`),
        JSON.stringify({ ...manifest, id: name }),
      );
    try {
      git('init');
      git('config', 'user.email', 'synthetic@example.test');
      git('config', 'user.name', 'Synthetic');
      mkdirSync(join(cwd, '.rrweb/journeys'), { recursive: true });
      writeFileSync(join(cwd, 'journey.ts'), '// normal Playwright test');
      git('add', '.');
      git('commit', '-m', 'base');
      save('A');
      git('add', '.');
      git('commit', '-m', 'A');
      const base = git('rev-parse', 'HEAD');
      save('B');
      git('add', '.');
      git('commit', '-m', 'B');
      expect(
        selectJourneys({ cwd, base }).manifests.map((item) => item.manifest.id),
      ).toEqual(['B']);
      expect(
        selectJourneys({ cwd, base, manifests: ['.rrweb/journeys/A.json'] })
          .manifests[0]!.manifest.id,
      ).toBe('A');
      save('C');
      writeFileSync(join(cwd, 'journey.ts'), '// uncommitted script');
      const dirty = selectJourneys({ cwd, base });
      expect(dirty.provenance).toBe('local-working-tree');
      expect(dirty.manifests).toHaveLength(2);
      expect(() => selectJourneys({ cwd, base, ci: true })).toThrow(
        'clean candidate',
      );
      git(
        'config',
        `branch.${git('branch', '--show-current')}.rrweb-base`,
        base,
      );
      expect(selectJourneys({ cwd }).baseSource).toBe('saved-branch-base');
      git(
        'config',
        '--unset',
        `branch.${git('branch', '--show-current')}.rrweb-base`,
      );
      expect(() => selectJourneys({ cwd })).toThrow('base unresolved');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 30_000);
});
