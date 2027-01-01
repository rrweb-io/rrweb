import type { eventWithTime } from '@rrweb/types';
import type { recordOptions } from 'rrweb';

export enum SyncDataKey {
  settings = 'settings',
}

export type SyncData = {
  [SyncDataKey.settings]: Settings;
};

/**
 * Whether recordings follow the privacy markers a site puts in its HTML:
 * rrweb's rr-block, rr-mask and rr-ignore classes. respect: marked parts are
 * left out, masked or not recorded as input. ignore: the person opted in to
 * recording them as they appear.
 */
export type SiteMarkers = 'respect' | 'ignore';

export type Settings = {
  siteMarkers: SiteMarkers;
};

export enum LocalDataKey {
  recorderStatus = 'recorder_status',
  cloudAccount = 'cloud_account',
  sharedSessions = 'shared_sessions',
  recordingMode = 'recording_mode',
}

/** The organization the dashboard connected, with its public key. */
export type CloudAccount = {
  orgId: string;
  orgName: string;
  publicKey: string;
};

/** Whether the dashboard has connected an organization to this extension. */
export type Connection =
  | { name: 'not-connected' }
  | { name: 'connected'; account: CloudAccount };

/** Where a recording goes: this browser only, or uploaded to rrweb. */
export type RecordingKind = 'offline' | 'cloud';
/**
 * How a stored session was recorded. unknown: imported from a file, or
 * stored by a version that did not say, so nothing is known about masking.
 */
export type SessionSource = RecordingKind | 'unknown';

/** Why a page refused a start: it is not on the recording's site. */
export const OTHER_SITE_ERROR =
  'This recording can only resume on the site where it started. Open this popup in the tab you were recording, on that site, and press Resume. Or stop to save the recording.';

/**
 * What the record button the person pressed promised: offline, or an upload
 * to this organization. The background refuses a cloud start whose
 * organization is no longer the connected one.
 */
export type StartRequest =
  | { mode: 'offline' }
  | { mode: 'cloud'; orgId: string };

/** A start as the popup sends it, with the tab the button was pressed on. */
export type StartMessage = StartRequest & { tabId: number };

/**
 * An offline session's upload under one cloud recording ID, by Share or by
 * Stop in Cloud mode.
 * pending: not every event has arrived; the next Share sends the rest to it,
 * only while `orgId` is the connected organization.
 * shared: every event, the close included, was delivered.
 */
export type SessionShare =
  | {
      state: 'pending';
      recordingId: string;
      orgId: string;
      orgName: string;
    }
  | { state: 'shared'; recordingId: string };

/**
 * Uploads of stored sessions, by Share or by Stop in Cloud mode, keyed by session ID. Kept on
 * disconnect, since it only links to the cloud copy.
 */
export type SharedSessions = Record<string, SessionShare>;

/** What the Share button promised: this session, to this organization. */
export type ShareRequest = { sessionId: string; orgId: string };

/**
 * How a share request ended.
 * shared: the session is in rrweb as `recordingId` (now, or from earlier).
 * share-failed: Share can be pressed again; it sends what has not arrived.
 */
export type ShareResult =
  | { name: 'shared'; recordingId: string }
  | { name: 'share-failed'; errorMessage: string };

export type LocalData = {
  /** Read it with `parseConnection`, which checks every field. */
  [LocalDataKey.cloudAccount]?: unknown;
  [LocalDataKey.sharedSessions]?: SharedSessions;
  /** The popup switch's last choice; absent until the person picks one. */
  [LocalDataKey.recordingMode]?: RecordingKind;
  /** A `RecorderStatus`; read it with `parseRecorderStatus`. */
  [LocalDataKey.recorderStatus]?: unknown;
};

/**
 * Where a running recording's events go, fixed when it started.
 * stored-only: this browser only (an offline recording).
 * organization: uploaded to `orgName` when it finishes (a cloud recording).
 */
export type Destination =
  | { name: 'stored-only' }
  | { name: 'organization'; orgName: string };

/**
 * Why the last start, resume or finish failed, for the popup to show.
 * upload-failed: `sessionId` is stored but not uploaded; sharing or deleting
 * it clears the error.
 */
export type LastError =
  | { name: 'none' }
  | { name: 'failed'; message: string }
  | { name: 'upload-failed'; message: string; sessionId: string };

/**
 * What the recorder is doing, as the popup and the toolbar badge see it.
 * idle: nothing is recording; `lastError` is from the last start or finish.
 * starting: a start is in flight: tab, account and page are still answering.
 * recording: `tabId` records into `destination`. `startTimestamp` moves later
 * with every pause, so the time since it leaves the pauses out.
 * paused: as recording, stopped at `pausedTimestamp`; `lastError` is from the
 * last resume.
 */
export type RecorderStatus =
  | { state: 'idle'; lastError: LastError }
  | { state: 'starting' }
  | {
      state: 'recording';
      tabId: number;
      startTimestamp: number;
      destination: Destination;
    }
  | {
      state: 'paused';
      tabId: number;
      startTimestamp: number;
      pausedTimestamp: number;
      destination: Destination;
      lastError: LastError;
    };

/** A recording or paused status: one tab has a recording in it. */
export type RunningStatus = Extract<
  RecorderStatus,
  { state: 'recording' | 'paused' }
>;

export function isRunning(status: RecorderStatus): status is RunningStatus {
  return status.state === 'recording' || status.state === 'paused';
}

/** What changed in the stored sessions, sent with `EventName.SessionUpdated`. */
export type SessionsChange =
  | { name: 'saved'; session: Session }
  | { name: 'removed' };

export type Session = {
  id: string;
  name: string;
  tags: string[];
  createTimestamp: number;
  modifyTimestamp: number;
  recorderVersion: string;
  /**
   * cloud: recorded in Cloud mode, so form fields were masked. offline:
   * recorded with rrweb's defaults. unknown, or no value from older versions:
   * possibly imported, so nothing is known about masking.
   */
  recordedAs?: SessionSource;
  /** How the recording treated sites' privacy markers; none means respect. */
  siteMarkers?: SiteMarkers;
};

// all service names for channel
export enum ServiceName {
  StartRecord = 'start-record',
  StopRecord = 'stop-record',
  // a page asks the background to upload an offline session
  ShareSession = 'share-session',
  // a page asks the background to delete offline sessions and their shares
  DeleteSessions = 'delete-sessions',
}

// all event names for channel
export enum EventName {
  SessionUpdated = 'session-updated',
  ContentScriptEmitEvent = 'content-script-emit-event',
  StartButtonClicked = 'start-recording-button-clicked',
  StopButtonClicked = 'stop-recording-button-clicked',
  PauseButtonClicked = 'pause-recording-button-clicked',
  ResumeButtonClicked = 'resume-recording-button-clicked',
}

// all message names for postMessage API
export enum MessageName {
  RecordScriptReady = 'rrweb-extension-record-script-ready',
  StartRecord = 'rrweb-extension-start-record',
  RecordStarted = 'rrweb-extension-record-started',
  StopRecord = 'rrweb-extension-stop-record',
  RecordStopped = 'rrweb-extension-record-stopped',
  EmitEvent = 'rrweb-extension-emit-event',
}

/**
 * `token` identifies this request to record. The page script echoes it on every
 * event, so the background can drop events from an earlier one.
 */
export type StartRecordPayload = {
  config: recordOptions<eventWithTime>;
  token: string;
  /** The recording's origin; a page on another one refuses to start. */
  origin?: string;
};

export type RecordStartedMessage = {
  message: MessageName.RecordStarted;
  /** The start this answers. */
  token: string;
  startTimestamp: number;
};

export type RecordStoppedMessage = {
  message: MessageName.RecordStopped;
  endTimestamp: number;
};

export type EmitEventMessage = {
  message: MessageName.EmitEvent;
  event: eventWithTime;
  token: string;
};

/** What the content script forwards to the background for each event. */
export type RecordedEvent = { event: eventWithTime; token: string };
