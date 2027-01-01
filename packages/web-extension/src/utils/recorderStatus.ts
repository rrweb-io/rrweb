import type { Destination, LastError, RecorderStatus } from '~/types';

const IDLE: RecorderStatus = { state: 'idle', lastError: { name: 'none' } };

/**
 * The status in storage. Anything else, such as the shape an older version
 * wrote before the background reset it, reads as idle.
 */
export function parseRecorderStatus(value: unknown): RecorderStatus {
  if (typeof value !== 'object' || value === null) return IDLE;
  const v = value as Record<string, unknown>;
  if (v.state === 'starting') return { state: 'starting' };
  const lastError = parseLastError(v.lastError);
  if (v.state === 'idle')
    return lastError === 'invalid' ? IDLE : { state: 'idle', lastError };
  const destination = parseDestination(v.destination);
  const { tabId, startTimestamp, pausedTimestamp } = v;
  if (
    destination === 'invalid' ||
    typeof tabId !== 'number' ||
    typeof startTimestamp !== 'number'
  )
    return IDLE;
  if (v.state === 'recording')
    return { state: 'recording', tabId, startTimestamp, destination };
  if (
    v.state === 'paused' &&
    typeof pausedTimestamp === 'number' &&
    lastError !== 'invalid'
  )
    return {
      state: 'paused',
      tabId,
      startTimestamp,
      pausedTimestamp,
      destination,
      lastError,
    };
  return IDLE;
}

function parseLastError(value: unknown): LastError | 'invalid' {
  const v = (value ?? {}) as Record<string, unknown>;
  if (v.name === 'none') return { name: 'none' };
  if (v.name === 'failed' && typeof v.message === 'string')
    return { name: 'failed', message: v.message };
  if (
    v.name === 'upload-failed' &&
    typeof v.message === 'string' &&
    typeof v.sessionId === 'string'
  )
    return {
      name: 'upload-failed',
      message: v.message,
      sessionId: v.sessionId,
    };
  return 'invalid';
}

function parseDestination(value: unknown): Destination | 'invalid' {
  const v = (value ?? {}) as Record<string, unknown>;
  if (v.name === 'stored-only') return { name: 'stored-only' };
  if (v.name === 'organization' && typeof v.orgName === 'string')
    return { name: 'organization', orgName: v.orgName };
  return 'invalid';
}
