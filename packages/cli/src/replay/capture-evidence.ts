import {
  captureReceiptSchema,
  type CaptureReceipt,
  type CaptureResult,
} from './verification-contracts.js';
import type { VerifiedShareData } from './replay-api.js';

/** A self-reported completion signal, never an attestation of application correctness. */
export function verifyCapture(
  receipt: CaptureReceipt,
  recordingId: string,
  data: VerifiedShareData,
): CaptureResult {
  if (receipt.recordingId !== recordingId)
    return { status: 'failed', code: 'CAPTURE_RECORDING_MISMATCH' };
  if (receipt.assertionStatus !== 'passed')
    return { status: 'failed', code: 'CAPTURE_TEST_FAILED' };
  if (receipt.eventsSha256 && receipt.eventsSha256 !== data.eventsSha256)
    return { status: 'failed', code: 'EVIDENCE_CHANGED' };
  const matches = data.events.filter(
    (event) =>
      event.type === 5 &&
      event.data.tag === 'verification-complete' &&
      event.timestamp >= receipt.terminalTimestamp &&
      typeof event.data.payload === 'object' &&
      event.data.payload !== null &&
      'runId' in event.data.payload &&
      event.data.payload.runId === receipt.runId &&
      'commit' in event.data.payload &&
      event.data.payload.commit === receipt.commit &&
      'testId' in event.data.payload &&
      event.data.payload.testId === receipt.testId,
  );
  if (matches.length !== 1)
    return { status: 'failed', code: 'CAPTURE_TERMINAL_NOT_INGESTED' };
  if (
    data.events.some(
      (event, index) =>
        index > 0 && event.timestamp < data.events[index - 1]!.timestamp,
    )
  )
    return { status: 'failed', code: 'CAPTURE_EVENTS_UNORDERED' };
  const terminalIndex = data.events.indexOf(matches[0]!);
  const snapshotIndex = data.events
    .slice(0, terminalIndex)
    .findIndex((event) => event.type === 2);
  if (snapshotIndex < 0)
    return { status: 'failed', code: 'CAPTURE_SNAPSHOT_MISSING' };
  // rrweb incremental events also include font/style/resize bookkeeping.
  // Require a DOM change or an identifiable input, pointer or scroll event.
  if (
    !data.events.slice(snapshotIndex + 1, terminalIndex).some((event) => {
      if (event.type !== 3) return false;
      const detail = event.data;
      if (detail.source === 0)
        return ['adds', 'removes', 'texts', 'attributes'].some(
          (key) => Array.isArray(detail[key]) && detail[key].length > 0,
        );
      if (typeof detail.id !== 'number' || detail.id < 0) return false;
      if (detail.source === 2) return typeof detail.type === 'number';
      if (detail.source === 3)
        return typeof detail.x === 'number' && typeof detail.y === 'number';
      return detail.source === 5 && typeof detail.text === 'string';
    })
  )
    return { status: 'failed', code: 'CAPTURE_INTERACTION_MISSING' };
  return {
    status: 'passed',
    code: 'CAPTURE_TERMINAL_INGESTED',
    terminalEventIndex: terminalIndex,
    terminalTimestamp: matches[0]!.timestamp,
  };
}

export type CaptureClient = {
  start(options: {
    includePii: false;
    maskAllInputs: true;
    jsEntrypoint: 'cli';
  }): Promise<void>;
  getRecordingId(): Promise<string | undefined>;
  complete(payload: {
    runId: string;
    commit: string;
    testId: string;
  }): Promise<number>;
  stop(resetSession: boolean): Promise<void>;
};
/** Adapt an existing recorder. complete must emit the custom event and return the clock immediately before emission. */
export async function captureTest(input: {
  client: CaptureClient;
  source: Pick<
    CaptureReceipt,
    'runId' | 'commit' | 'testId' | 'recorderVersion'
  >;
  test: () => Promise<void>;
}): Promise<CaptureReceipt> {
  const source = captureReceiptSchema
    .pick({ runId: true, commit: true, testId: true, recorderVersion: true })
    .strip()
    .parse(input.source);
  let completed = false;
  try {
    await input.client.start({
      includePii: false,
      maskAllInputs: true,
      jsEntrypoint: 'cli',
    });
    await input.test();
    const recordingId = await input.client.getRecordingId();
    if (!recordingId) throw new Error('Capture recording ID unavailable');
    const terminalTimestamp = await input.client.complete(source);
    await input.client.stop(false);
    const receipt: CaptureReceipt = {
      schemaVersion: 'rrweb.capture/1',
      recordingId,
      ...source,
      privacy: { includePii: false, maskAllInputs: true },
      assertionStatus: 'passed',
      terminalTimestamp,
    };
    captureReceiptSchema.parse(receipt);
    completed = true;
    return receipt;
  } finally {
    if (!completed) await input.client.stop(true).catch(() => undefined);
  }
}
