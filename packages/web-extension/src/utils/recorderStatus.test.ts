import { describe, expect, it } from 'vitest';
import { parseRecorderStatus } from './recorderStatus';
import type { RecorderStatus } from '~/types';

const IDLE: RecorderStatus = { state: 'idle', lastError: { name: 'none' } };
const RECORDING: RecorderStatus = {
  state: 'recording',
  tabId: 3,
  startTimestamp: 1000,
  destination: { name: 'organization', orgName: 'Acme' },
};
const PAUSED: RecorderStatus = {
  state: 'paused',
  tabId: 3,
  startTimestamp: 1000,
  pausedTimestamp: 4000,
  destination: { name: 'stored-only' },
  lastError: { name: 'failed', message: 'Cannot access this page' },
};

describe('parseRecorderStatus', () => {
  it('reads every state with its data', () => {
    const failedIdle: RecorderStatus = {
      state: 'idle',
      lastError: { name: 'failed', message: 'quota exceeded' },
    };
    for (const status of [
      IDLE,
      failedIdle,
      {
        state: 'idle',
        lastError: {
          name: 'upload-failed',
          message: 'offline',
          sessionId: 's1',
        },
      } as const,
      { state: 'starting' } as const,
      RECORDING,
      PAUSED,
    ])
      expect(parseRecorderStatus(JSON.parse(JSON.stringify(status)))).toEqual(
        status,
      );
  });

  it('reads anything else as idle, such as the shape an older version stored', () => {
    for (const value of [
      undefined,
      null,
      'RECORDING',
      { status: 'RECORDING', activeTabId: 3, startTimestamp: 1000 },
      { ...RECORDING, destination: { name: 'organization' } },
      { ...RECORDING, tabId: '3' },
      { ...RECORDING, startTimestamp: '1000' },
      { ...RECORDING, state: 'stopped' },
      { ...PAUSED, pausedTimestamp: undefined },
      { ...PAUSED, lastError: undefined },
      { state: 'idle', lastError: { name: 'failed' } },
    ])
      expect(parseRecorderStatus(value)).toEqual(IDLE);
  });
});
