import { isRunning } from '~/types';
import type { RecorderStatus, RecordingKind } from '~/types';

/** What the recorder is doing right now, as the popup shows it. */
export type ActiveRecording = RecordingKind | 'not-recording';

export function activeRecording(status: RecorderStatus): ActiveRecording {
  // A start in flight has no destination yet, so it reads as not recording.
  if (!isRunning(status)) return 'not-recording';
  return status.destination.name === 'organization' ? 'cloud' : 'offline';
}

/** The switch's choice in storage: 'not-stored' until the person picks one. */
export type StoredMode = RecordingKind | 'not-stored';

export function parseStoredMode(value: unknown): StoredMode {
  return value === 'cloud' || value === 'offline' ? value : 'not-stored';
}

/**
 * The mode the connected popup's switch and record button show. A running
 * recording shows its own mode. Cloud is the default until the person picks
 * one.
 */
export function shownMode(input: {
  active: ActiveRecording;
  stored: StoredMode;
}): RecordingKind {
  if (input.active !== 'not-recording') return input.active;
  return input.stored === 'not-stored' ? 'cloud' : input.stored;
}

/**
 * What the Chrome popup shows under the switch while no organization is
 * connected.
 * record: the record button (offline) and its note.
 * cloud-pitch: Cloud is chosen but needs an account, so the pitch replaces the
 * record button. Nothing can start a recording from it.
 */
export type NotConnectedPanel = 'record' | 'cloud-pitch';

export function notConnectedPanel(input: {
  active: ActiveRecording;
  stored: StoredMode;
}): { panel: NotConnectedPanel; shown: RecordingKind } {
  // A recording still running (even a cloud one, after disconnecting) keeps
  // its stop controls and its own mode.
  if (input.active !== 'not-recording')
    return { panel: 'record', shown: input.active };
  return input.stored === 'cloud'
    ? { panel: 'cloud-pitch', shown: 'cloud' }
    : { panel: 'record', shown: 'offline' };
}

/** The line under the record button, for a recording that uploads. */
export const cloudNote = (orgName: string) =>
  `Uploads to ${orgName} when you stop. Typed form input is masked.`;
