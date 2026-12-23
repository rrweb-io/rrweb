import type { ReplayArtifact } from './api-contracts.js';
import { RRWEB_API_ORIGINS, RRWEB_SHARE_ORIGIN } from '../config/rrweb.js';
import { validateShare } from './replay-api.js';
import {
  verifyBrowser,
  type BrowserVerificationInput,
} from './browser-verification.js';
import { verifyCapture } from './capture-evidence.js';
import {
  overall,
  browserVerificationSettingsSchema,
  unavailable,
  type BrowserChecks,
  type CaptureReceipt,
  type VerificationExpectations,
  type VerificationReport,
} from './verification-contracts.js';

export async function verifyReplay(input: {
  artifact: ReplayArtifact;
  expectations: VerificationExpectations;
  browser: boolean;
  maxDurationSeconds?: number;
  receipt?: CaptureReceipt;
  fetch?: typeof globalThis.fetch;
  browserVerifier?: (input: BrowserVerificationInput) => Promise<BrowserChecks>;
}): Promise<VerificationReport> {
  const settings = browserVerificationSettingsSchema.parse({
    maxDurationSeconds: input.maxDurationSeconds,
  });
  const report: VerificationReport = {
    schemaVersion: 'rrweb.verification/1',
    recordingId: input.artifact.recordingId,
    status: 'unverified',
    configuration: { ...settings, timingToleranceMs: 100, mode: 'checkpoints' },
    checks: {
      api: { status: 'unverified', code: 'API_UNAVAILABLE' },
      capture: { status: 'not_applicable', code: 'CAPTURE_NOT_REQUESTED' },
      stability: { status: 'unverified', code: 'STABILITY_UNVERIFIED' },
      ...unavailable(
        input.expectations,
        input.browser ? 'API_UNAVAILABLE' : 'BROWSER_NOT_REQUESTED',
      ),
    },
    limits: [
      'Replay assertions check recorded browser state, not application or server correctness.',
      'Capture receipts are self-reported. A terminal marker establishes ingestion, not causation or authenticity.',
      'Privacy checks cover only requested synthetic sentinels and masked inputs, not all PII.',
      'Verification binds fetched event bytes at this time; future playback can change.',
      'Checkpoints require the measured hosted timeline position within 100ms; timing uncertainty is unverified. Only short checkpoint intervals are played. Canvas and inaccessible frames are unverified.',
    ],
  };
  const origin = new URL(input.artifact.url).origin;
  const isShortShareOrigin = origin === RRWEB_SHARE_ORIGIN;
  if (
    !isShortShareOrigin &&
    !RRWEB_API_ORIGINS.some((trusted) => trusted === origin)
  ) {
    report.checks.api = { status: 'failed', code: 'API_ORIGIN_UNTRUSTED' };
    if (input.receipt)
      report.checks.capture = {
        status: 'unverified',
        code: 'CAPTURE_UNAVAILABLE',
      };
    report.status = 'failed';
    return report;
  }
  const validationApiOrigin = isShortShareOrigin
    ? RRWEB_API_ORIGINS[0]
    : origin;
  const apiInput = {
    fetch: input.fetch ?? globalThis.fetch,
    now: Date.now,
    deadlineMs: 30_000,
    eventLimits: { maxBytes: 10 * 1024 * 1024, maxCount: 100_000 },
  };
  try {
    const data = await validateShare(
      apiInput,
      input.artifact,
      validationApiOrigin,
      Date.now() + apiInput.deadlineMs,
    );
    report.checks.api = { status: 'passed', code: 'API_VALIDATED' };
    report.eventsSha256 = data.eventsSha256;
    report.eventCount = data.events.length;
    report.durationMs =
      data.events.reduce(
        (max, event) => Math.max(max, event.timestamp),
        -Infinity,
      ) -
      data.events.reduce(
        (min, event) => Math.min(min, event.timestamp),
        Infinity,
      );
    if (input.receipt) {
      report.source = {
        commit: input.receipt.commit,
        testId: input.receipt.testId,
        runId: input.receipt.runId,
        assertionStatus: input.receipt.assertionStatus,
      };
      report.checks.capture = verifyCapture(
        input.receipt,
        input.artifact.recordingId,
        data,
      );
    }
    if (input.browser)
      Object.assign(
        report.checks,
        await (input.browserVerifier ?? verifyBrowser)({
          artifactUrl: input.artifact.url,
          data,
          expectations: input.expectations,
          maxDurationSeconds: settings.maxDurationSeconds,
        }),
      );
    const after = await validateShare(
      apiInput,
      input.artifact,
      validationApiOrigin,
      Date.now() + apiInput.deadlineMs,
    );
    report.checks.stability =
      after.eventsSha256 === data.eventsSha256
        ? { status: 'passed', code: 'EVIDENCE_STABLE' }
        : { status: 'failed', code: 'EVIDENCE_CHANGED' };
  } catch {
    if (report.checks.api.status === 'passed')
      report.checks.stability = {
        status: 'unverified',
        code: 'STABILITY_UNAVAILABLE',
      };
    else
      report.checks.api = { status: 'failed', code: 'API_VALIDATION_FAILED' };
    if (input.receipt && report.checks.capture.status === 'not_applicable')
      report.checks.capture = {
        status: 'unverified',
        code: 'CAPTURE_UNAVAILABLE',
      };
  }
  report.status = overall([
    report.checks.api,
    report.checks.playback,
    report.checks.capture,
    report.checks.stability,
    ...report.checks.assertions,
    ...report.checks.captions,
    ...report.checks.privacy,
  ]);
  return report;
}
