import { z } from 'zod';

const checkpoint = z.object({
  id: z.string().min(1).max(100),
  atMs: z.number().int().nonnegative().max(86_400_000),
});
export const verificationExpectationsSchema = z
  .object({
    schemaVersion: z.literal('rrweb.expectations/1'),
    assertions: z
      .array(
        checkpoint
          .extend({
            selector: z.string().min(1).max(500),
            text: z.string().max(2000),
          })
          .strict(),
      )
      .max(20)
      .default([]),
    captions: z
      .array(checkpoint.extend({ text: z.string().min(1).max(2000) }).strict())
      .max(20)
      .default([]),
    privacy: z
      .array(
        checkpoint
          .extend({
            selector: z.string().min(1).max(500),
            sentinel: z.string().min(1).max(2000),
          })
          .strict(),
      )
      .max(20)
      .default([]),
  })
  .strict();
export type VerificationExpectations = z.infer<
  typeof verificationExpectationsSchema
>;
export const browserVerificationSettingsSchema = z
  .object({
    maxDurationSeconds: z.number().int().positive().max(86_400).default(3600),
  })
  .strict();
export const captureReceiptSchema = z
  .object({
    schemaVersion: z.literal('rrweb.capture/1'),
    recordingId: z.uuid(),
    runId: z.uuid(),
    commit: z.string().regex(/^[a-f0-9]{40}$/),
    testId: z.string().min(1).max(500),
    recorderVersion: z.string().min(1).max(100),
    privacy: z
      .object({ includePii: z.literal(false), maskAllInputs: z.literal(true) })
      .strict(),
    assertionStatus: z.enum(['passed', 'failed']),
    terminalTimestamp: z.number().finite(),
    // Digest from a previous verification makes later changes explicit.
    eventsSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();
export type CaptureReceipt = z.infer<typeof captureReceiptSchema>;
export type Check = {
  status: 'passed' | 'failed' | 'unverified' | 'not_applicable';
  code: string;
};
export type CaptureResult =
  | {
      status: 'passed';
      code: 'CAPTURE_TERMINAL_INGESTED';
      terminalEventIndex: number;
      terminalTimestamp: number;
    }
  | { status: 'failed' | 'unverified' | 'not_applicable'; code: string };
export type CheckResult = Check & {
  id: string;
  timing?: { requestedMs: number; observedMs: number; toleranceMs: 100 };
};
export type BrowserChecks = {
  playback: Check;
  assertions: CheckResult[];
  captions: CheckResult[];
  privacy: CheckResult[];
};
export type VerificationReport = {
  schemaVersion: 'rrweb.verification/1';
  recordingId: string;
  status: Check['status'];
  eventsSha256?: string;
  eventCount?: number;
  durationMs?: number;
  configuration: {
    maxDurationSeconds: number;
    timingToleranceMs: 100;
    mode: 'checkpoints';
  };
  source?: {
    commit: string;
    testId: string;
    runId: string;
    assertionStatus: CaptureReceipt['assertionStatus'];
  };
  checks: BrowserChecks & {
    api: Check;
    capture: CaptureResult;
    stability: Check;
  };
  limits: string[];
};
export function overall(checks: Check[]): Check['status'] {
  if (checks.some((check) => check.status === 'failed')) return 'failed';
  if (checks.some((check) => check.status === 'unverified'))
    return 'unverified';
  return 'passed';
}
export function unavailable(
  expectations: VerificationExpectations,
  code: string,
): BrowserChecks {
  const check: Check = { status: 'unverified', code };
  return {
    playback: check,
    assertions: expectations.assertions.map(({ id }) => ({ id, ...check })),
    captions: expectations.captions.map(({ id }) => ({ id, ...check })),
    privacy: expectations.privacy.map(({ id }) => ({ id, ...check })),
  };
}
