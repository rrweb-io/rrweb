import {
  CREATE_REPLAY_SHARE_DEFAULT_EXPIRY_SECONDS,
  createReplayShareRequestSchema,
} from '../replay/api-contracts.js';
const RECORDING_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function argumentError(message: string): Error {
  return new Error(`arguments: ${message}`);
}

export function parseExpiry(value: string | undefined): number {
  if (value === undefined) return CREATE_REPLAY_SHARE_DEFAULT_EXPIRY_SECONDS;
  const parsed = Number(value);
  if (
    !Number.isSafeInteger(parsed) ||
    !createReplayShareRequestSchema.safeParse({ expiresInSeconds: parsed })
      .success
  ) {
    throw argumentError('--expires-in-seconds is outside the supported range');
  }
  return parsed;
}

export function requireProtocol(value: string | undefined): void {
  if (value !== '1') {
    throw argumentError('unsupported or missing --skill-protocol');
  }
}

export function requireRecordingId(value: string | undefined): string {
  if (value === undefined || !RECORDING_ID_PATTERN.test(value)) {
    throw argumentError('--recording-id must be a UUID');
  }
  return value.toLowerCase();
}
