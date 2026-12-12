import { createHash } from 'node:crypto';
import { eventsResponseSchema } from '../replay/api-contracts.js';
import { verifyCapture } from '../replay/capture-evidence.js';
import { verifyReplay } from '../replay/verification.js';
import type { JourneyManifest, RunnerReport } from './contracts.js';

function readCaptureEvents(eventsJson: string) {
  if (Buffer.byteLength(eventsJson, 'utf8') > 10 * 1024 * 1024)
    return undefined;
  try {
    const raw: unknown = JSON.parse(eventsJson);
    if (!Array.isArray(raw) || raw.length > 100_000) return undefined;
    const result = eventsResponseSchema.safeParse(raw);
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

export async function evaluateJourneys(input: {
  manifests: { path: string; manifest: JourneyManifest }[];
  runner: RunnerReport;
  runId: string;
  commit: string;
  exitCode: number;
}) {
  const claims = [];
  for (const { path, manifest } of input.manifests)
    for (const claim of manifest.claims) {
      const reasons: string[] = [];
      if (
        input.runner.runId !== input.runId ||
        input.runner.commit !== input.commit
      )
        reasons.push('STALE_RUN_IDENTITY');
      if (
        input.exitCode !== 0 ||
        input.runner.status !== 'passed' ||
        input.runner.errors.length
      )
        reasons.push('RUNNER_FAILED');
      const matches = input.runner.tests.filter(
        (test) => test.file === claim.file && test.title === claim.test,
      );
      if (matches.length !== 1) reasons.push('MISSING_OR_AMBIGUOUS_TEST');
      const test = matches.length === 1 ? matches[0] : undefined;
      const attempt = test?.attempts[0];
      if (
        test &&
        (test.expectedStatus !== 'passed' ||
          test.attempts.length !== 1 ||
          attempt?.status !== 'passed' ||
          attempt.errors.length)
      )
        reasons.push('TEST_NOT_UNRETRIED_PASS');
      if (!attempt?.assertions.includes(claim.assertion))
        reasons.push('DESIGNATED_ASSERTION_MISSING');
      const attachments =
        attempt?.attachments.filter((item) => item.claimId === claim.id) ?? [];
      if (attachments.length > 1) reasons.push('AMBIGUOUS_CAPTURE');
      const attachment = attachments.length === 1 ? attachments[0] : undefined;
      let recording;
      if (attachment) {
        const { receipt, eventsJson } = attachment;
        const digest = createHash('sha256').update(eventsJson).digest('hex');
        if (attachment.buildCommit && attachment.buildCommit !== input.commit)
          reasons.push('BUILD_REVISION_MISMATCH');
        if (
          claim.requiredChecks.includes('build') &&
          attachment.buildCommit !== input.commit
        )
          reasons.push('REQUIRED_BUILD_IDENTITY_UNAVAILABLE');
        if (
          receipt.runId !== input.runId ||
          receipt.commit !== input.commit ||
          receipt.testId !== test?.id ||
          !receipt.eventsSha256 ||
          receipt.eventsSha256 !== digest
        )
          reasons.push('STALE_CAPTURE_IDENTITY');
        const events = readCaptureEvents(eventsJson);
        const capture: ReturnType<typeof verifyCapture> = events
          ? verifyCapture(receipt, attachment.recordingId, {
              events,
              eventsSha256: digest,
              playerUrl: '',
              eventsUrl: '',
            })
          : { status: 'failed', code: 'INVALID_CAPTURE_EVENTS' };
        if (capture.status !== 'passed') reasons.push(capture.code);
        const replay =
          events && attachment.artifact && attachment.expectations
            ? await verifyReplay({
                artifact: attachment.artifact,
                expectations: attachment.expectations,
                receipt,
                browser: true,
              })
            : undefined;
        if (
          claim.requiredChecks.includes('replay') &&
          replay?.status !== 'passed'
        )
          reasons.push('REQUIRED_REPLAY_UNAVAILABLE_OR_FAILED');
        recording = {
          recordingId: attachment.recordingId,
          receipt,
          eventsSha256: digest,
          capture,
          replay,
        };
      } else if (claim.requiredChecks.length)
        reasons.push('REQUIRED_EVIDENCE_MISSING');
      claims.push({
        manifest: path,
        id: `${manifest.id}/${claim.id}`,
        description: claim.description,
        testId: test?.id,
        status: reasons.length ? 'failed' : 'passed',
        reasons,
        recording,
      });
    }
  return {
    schemaVersion: 'rrweb.journey-evidence/1',
    runId: input.runId,
    commit: input.commit,
    status:
      claims.every((claim) => claim.status === 'passed') &&
      input.exitCode === 0 &&
      input.runner.status === 'passed'
        ? 'passed'
        : 'failed',
    claims,
    runner: input.runner,
  };
}
