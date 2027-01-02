import { record } from '@rrweb/record';
import { getRecordSequentialIdPlugin } from '@rrweb/rrweb-plugin-sequential-id-record';

import { EventType } from '@rrweb/types';
import type {
  RecordPlugin,
  annotationData,
  annotationEvent,
  customEvent,
  eventWithTime,
  listenerHandler,
} from '@rrweb/types';
import { nowTimestamp } from '@rrweb/utils';
import type { recordOptions } from 'rrweb';

import {
  ArrayQueue,
  ExponentialBackoff,
  Websocket,
  WebsocketBuilder,
  WebsocketEvent,
} from 'websocket-ts';

declare const __RRWEB_BROWSER_CLIENT_VERSION__: string;
declare const __RRWEB_BROWSER_CLIENT_COMMIT_HASH__: string;

export type clientConfig = {
  serverUrl?: string;
  publicApiKey: string;
  autostart?: boolean;
  includePii?: boolean;
  jsSource?: string;
  jsEntrypoint?: string;
  meta?: nameValues;
};

export type nameValues = Record<string, string | boolean | number>;

export type browserClientRecordOptions = Omit<
  recordOptions<eventWithTime>,
  'emit'
> &
  clientConfig & {
    emit?: recordOptions<eventWithTime>['emit'] | string;
  };

type ServerMessage =
  | { type: 'error' }
  | { type: 'upstream-result'; ok?: boolean }
  | { type?: unknown; ok?: unknown };

export type customEventWithTime = customEvent & {
  timestamp: number;
};

type ClientEvent = customEvent | annotationEvent;

const defaultServerUrl =
  'https://api.rrweb.com/recordings/{recordingId}/events/ws';
let defaultClientConfig: clientConfig = {
  serverUrl: defaultServerUrl,
  publicApiKey: '',
  autostart: false,
  includePii: false,
};
const sessionStorageName = 'rrweb-browser-client-recording-id';
const sequenceStoragePrefix = 'rrweb-browser-client-sequence-id:';
const wsLimit = 1_000_000; // UTF-8 bytes per WebSocket message
// Bound the tail held behind one oversized request, independent of its size.
const maxPendingBytes = 10 * wsLimit;
const wsReadyStateOpen = 1; // WebSocket.OPEN
const fallbackPostDelay = 5 * 1000;
const fallbackPostMaxDelay = 60 * 1000;
// How long a fallback POST may run before the next tick is scheduled anyway.
// The slow request is left running; later events go out in a new POST.
const fallbackPostStallTimeout = 30 * 1000;
// A large upload may be slow but working: 2.5 MB at 60 kB/s takes over 40 s.
// Past this limit it is cancelled before its retry, so uploads never overlap.
const oversizedPostTimeout = 5 * 60 * 1000;
// Browsers cap the bodies of in-flight keepalive requests at 64 KiB in total.
const keepaliveLimit = 65000;

let activeStop: ((resetRecordingId: boolean) => void) | undefined;

let rrwebStopFn: listenerHandler | undefined;
let recorderReady = false;
const pendingEvents: (ClientEvent & { timestamp: number })[] = [];
let cancelRecordingStartListener: listenerHandler | undefined;

function resetRecordingState() {
  recorderReady = false;
  cancelRecordingStartListener?.();
  cancelRecordingStartListener = undefined;
}

function hasDocument(): boolean {
  return typeof document !== 'undefined';
}

function isServerMessage(value: unknown): value is ServerMessage {
  return typeof value === 'object' && value !== null;
}

function sanitizeScriptSource(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    url.search = '';
    url.hash = '';
    return url.href;
  } catch {
    return value;
  }
}

function scriptSourceFromElement(
  script: HTMLScriptElement,
): string | undefined {
  return sanitizeScriptSource(script.src);
}

export function stop(resetRecordingId: boolean) {
  // reset all state so that start() can start afresh
  resetRecordingState();
  pendingEvents.length = 0;
  if (rrwebStopFn !== undefined) {
    rrwebStopFn();
    rrwebStopFn = undefined;
  }
  const teardown = activeStop;
  activeStop = undefined;
  teardown?.(resetRecordingId);
  if (resetRecordingId) {
    removeRecordingId();
  }
}

// Numbers a recording's events from 0. The next number is stored under the
// recording's id, so a page load in the same tab carries on from where the
// last page stopped, and a different recording in the tab counts from 0.
//
// Recording metadata takes no number: the server keeps it apart from the
// recording's events, so numbering it would leave a gap among them.
let sequence: { recordingId: string; plugin: RecordPlugin } | undefined;

function sequenceFor(recordingId: string): RecordPlugin {
  if (sequence?.recordingId !== recordingId) {
    sequence = {
      recordingId,
      plugin: getRecordSequentialIdPlugin({
        key: 'sequenceId',
        start: 0,
        storageKey: sequenceStoragePrefix + recordingId,
        skip: (event) =>
          event.type === EventType.Custom &&
          event.data.tag === 'recording-meta',
      }),
    };
  }
  return sequence.plugin;
}

/**
 * Gives an event its number unless it has one. The recorder runs the sequence
 * plugin, so its events arrive numbered in the order the recording's events
 * are sent. Timestamps cannot give that order: events share them, and a
 * retried upload can reach the server after newer events.
 *
 * The close event and events queued before the recorder was ready never pass
 * through the recorder, so they take their number from the same plugin here.
 *
 * A recorder given a `packFn` emits a packed string, numbered before packing.
 */
function numbered<T extends eventWithTime | customEventWithTime>(event: T): T {
  if (typeof event !== 'object' || 'sequenceId' in event) {
    return event;
  }
  sequence?.plugin.eventProcessor?.(event as eventWithTime);
  return event;
}

function removeRecordingId(): void {
  sequence = undefined;
  try {
    const recordingId = sessionStorage.getItem(sessionStorageName);
    if (recordingId) {
      sessionStorage.removeItem(sequenceStoragePrefix + recordingId);
    }
    sessionStorage.removeItem(sessionStorageName);
  } catch {
    // Ignore environments without sessionStorage, such as SSR.
  }
}

function getSetVisitorId() {
  const nameEQ = 'rrweb-browser-client-visitor-id=';
  let value: string | null = null;
  if (document.cookie) {
    document.cookie.split(';').forEach((cp) => {
      if (cp.trim().startsWith(nameEQ)) {
        value = cp.trim();
        // we could `break` (if not in a forEach) as we're not setting multiple cookies against different subdomains/paths
      }
    });
  }
  if (!value) {
    // eslint-disable-next-line compat/compat -- @rrweb/browser-client targets modern browsers with crypto UUID support for recording/session identity.
    value = self.crypto.randomUUID();
    const date = new Date();
    date.setTime(date.getTime() + 366 * 86400000); // 1 year
    const expires = 'expires=' + date.toUTCString();

    // SameSite=Lax to cross subdomains
    const secure = window.location.protocol === 'https:' ? ';Secure' : '';
    const domain = `;domain=${document.location.host.replace(/^www\./, '')}`;
    document.cookie = `${nameEQ}${value};${expires}${domain};path=/;SameSite=Lax${secure}`;
  }
  return value;
}

function getSetRecordingId(): string | null {
  let value: string | null = null;
  try {
    value = sessionStorage.getItem(sessionStorageName);
    if (!value) {
      // eslint-disable-next-line compat/compat -- @rrweb/browser-client targets modern browsers with crypto UUID support for recording/session identity.
      value = self.crypto.randomUUID();
      try {
        sessionStorage.setItem(sessionStorageName, value);
      } catch (e) {
        value = null;
      }
    }
  } catch (e) {
    value = null;
  }
  return value;
}

// if API client requests the recording ID prior to start,
// set it immediately so that it will be the eventual id used
export const getRecordingId = getSetRecordingId;

function drain(buffer: ArrayQueue<string>): string[] {
  const events: string[] = [];
  for (
    let eventStr = buffer.read();
    eventStr !== undefined;
    eventStr = buffer.read()
  ) {
    events.push(eventStr);
  }
  return events;
}

function requeue(buffer: ArrayQueue<string>, taken: string[]) {
  [...taken, ...drain(buffer)].forEach((eventStr) => buffer.add(eventStr));
}

async function describePostFailure(response: Response): Promise<Error> {
  let info = `${response.status} ${response.statusText}`;
  if (!response.bodyUsed) {
    let bodyTimer: ReturnType<typeof setTimeout> | undefined;
    const body = await Promise.race([
      response.text().catch(() => ''),
      new Promise<string>((resolve) => {
        bodyTimer = setTimeout(() => resolve(''), 2000);
      }),
    ]);
    clearTimeout(bodyTimer);
    if (body) info += '\nresponse body:' + body;
  }
  return new Error(`Bad response from POST: ${info}`);
}

function postBatch(
  postUrl: string,
  publicApiKey: string,
  body: string,
  keepalive: boolean,
  signal?: AbortSignal,
) {
  // eslint-disable-next-line compat/compat -- fetch is the runtime transport for POST fallback in supported browsers.
  return fetch(postUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-ndjson',
      Authorization: `Bearer ${publicApiKey}`,
    },
    body,
    keepalive,
    signal,
  });
}

async function postData(
  postUrl: string,
  publicApiKey: string,
  buffer: ArrayQueue<string>,
  unloading = false,
) {
  // eslint-disable-next-line compat/compat -- browser-client targets modern browsers with UTF-8 encoding support.
  const encoder = new TextEncoder();
  let done = false;
  do {
    const toSend: string[] = [];
    let bodySize = 0;
    done = true;
    for (
      let eventStr = buffer.read();
      eventStr !== undefined;
      eventStr = buffer.read()
    ) {
      const eventSize = encoder.encode(eventStr).byteLength;
      const separatorSize = toSend.length ? 1 : 0;
      if (
        toSend.length &&
        bodySize + separatorSize + eventSize >= keepaliveLimit
      ) {
        requeue(buffer, [eventStr]);
        done = false;
        break;
      }
      toSend.push(eventStr);
      bodySize += separatorSize + eventSize;
      // A single oversized event cannot be split; send it without keepalive.
      if (bodySize >= keepaliveLimit) {
        done = false;
        break;
      }
    }
    if (toSend.length === 0) {
      break;
    }
    let response: Response;
    try {
      response = await postBatch(
        postUrl,
        publicApiKey,
        toSend.join('\n'),
        unloading && bodySize < keepaliveLimit,
      );
    } catch (error) {
      requeue(buffer, toSend);
      throw error;
    }
    if (!response.ok) {
      requeue(buffer, toSend);
      throw await describePostFailure(response);
    }
  } while (!done);
}

export function start(
  options: browserClientRecordOptions = defaultClientConfig,
) {
  if (!hasDocument()) {
    return;
  }

  const {
    includePii,
    publicApiKey,
    jsSource: rawJsSource,
    jsEntrypoint,
    ...recordOptions
  } = options;
  let { serverUrl = defaultServerUrl } = options;

  if (recordOptions.slimDOMOptions === undefined) {
    recordOptions.slimDOMOptions = 'all';
  }
  if (recordOptions.maskAllInputs === undefined) {
    recordOptions.maskAllInputs = true; // default to more privacy
  }
  // TODO: switch this back to captureAssets.stylesheets once rrweb pulls in
  // the captureAssets recording API from the assets branch.
  if (recordOptions.inlineStylesheet === undefined) {
    recordOptions.inlineStylesheet = true;
  }

  const configEmit = recordOptions.emit;

  const recordingId = getSetRecordingId();
  if (!recordingId) {
    // TODO: we could allow client to supply their own recordingId
    // however that would have implications on how we can handle
    // recordings server side (that a recording could mix events from
    // multiple browsing contexts)
    console.error(
      '@rrweb/browser-client: Unable to start(); sessionStorage unavailable',
    );
    return;
  }

  const initialPayload: nameValues = {
    domain: document.location.hostname || document.location.href.split('?')[0], // latter is for debugging (e.g. a file:// url)
    includePii: Boolean(includePii), // tell server not to store IP addresses or user agents
  };

  // the expected replacement of recording id
  serverUrl = serverUrl.replace('{recordingId}', recordingId);
  serverUrl = serverUrl.replace('%7BrecordingId%7D', recordingId); // as mangled by `new URL`

  const sURL = new URL(serverUrl);
  if (!serverUrl.includes(recordingId)) {
    // '{recordingId}' wasn't in the url;
    // pass as a query string param instead
    sURL.searchParams.set('recordingId', recordingId);
    serverUrl = sURL.href;
    // also include in initialPayload in case query string gets lost during upgrade or proxying
    initialPayload.recordingId = recordingId;
  }
  if (sURL.pathname.endsWith('/ws')) {
    sURL.pathname = sURL.pathname.slice(0, -3);
  }
  sURL.protocol = sURL.protocol.replace(/^ws/, 'http');
  const postUrl = sURL.href;

  if (activeStop) {
    stop(false);
  }
  // After the teardown above: a recording being replaced numbers its close
  // event from its own count.
  recordOptions.plugins = [
    ...(recordOptions.plugins ?? []),
    sequenceFor(recordingId),
  ];

  let ws: Websocket | undefined;
  let wsRejected = false;
  const buffer = new ArrayQueue<string>();
  let cancelFallbackPosting: () => void = () => undefined;

  const handleMessage = (_: Websocket, ev: MessageEvent) => {
    const parsedEvent: unknown = JSON.parse(String(ev.data));
    if (
      isServerMessage(parsedEvent) &&
      (parsedEvent.type === 'error' ||
        (parsedEvent.type === 'upstream-result' && !parsedEvent.ok))
    ) {
      console.warn('received error, pausing websockets:', parsedEvent);
      wsRejected = true;
    } else {
      console.log(`received message: ${String(ev.data)}`);
    }
  };

  const startFallbackPosting = (socket: Websocket) => {
    let fallbackDelay = fallbackPostDelay;
    let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
    let fallbackStallTimer: ReturnType<typeof setTimeout> | undefined;
    let fallbackCancelled = false;
    const fallbackPostTick = () => {
      if (!buffer.length()) {
        scheduleFallbackPost();
        return;
      }
      if (socket.readyState === wsReadyStateOpen && !wsRejected) {
        drain(buffer).forEach((eventStr) => socket.send(eventStr));
        scheduleFallbackPost();
        return;
      }
      // Once a POST has stalled, the loop has moved on: its late outcome
      // still requeues its events on failure, but no longer changes the
      // backoff or schedules a tick.
      let stalled = false;
      const stallTimer = setTimeout(() => {
        stalled = true;
        fallbackDelay = Math.min(fallbackDelay * 2, fallbackPostMaxDelay);
        if (!fallbackCancelled) scheduleFallbackPost();
      }, fallbackPostStallTimeout);
      fallbackStallTimer = stallTimer;
      postData(postUrl, publicApiKey, buffer)
        .then(() => {
          if (!stalled) fallbackDelay = fallbackPostDelay;
        })
        .catch((error) => {
          if (!stalled) {
            fallbackDelay = Math.min(fallbackDelay * 2, fallbackPostMaxDelay);
          }
          console.error('Error periodically POSTing events:', error);
        })
        .finally(() => {
          clearTimeout(stallTimer);
          if (!stalled && !fallbackCancelled) scheduleFallbackPost();
        });
    };
    const scheduleFallbackPost = () => {
      fallbackTimer = setTimeout(fallbackPostTick, fallbackDelay);
    };
    scheduleFallbackPost();
    return () => {
      fallbackCancelled = true;
      clearTimeout(fallbackTimer);
      clearTimeout(fallbackStallTimer);
    };
  };

  const connect = () => {
    const wsUrl = new URL(serverUrl);
    if (publicApiKey) {
      wsUrl.searchParams.set('token', publicApiKey);
    }
    wsUrl.protocol = wsUrl.protocol.replace('http', 'ws');

    const socket = new WebsocketBuilder(wsUrl.href)
      .withBuffer(buffer)
      .withBackoff(
        new ExponentialBackoff(500 + Math.round(1000 * Math.random()), 6),
      ) // retry around every 1s, 2s, 4s, 8s, maxing out at ~1 minute
      .build();
    ws = socket;
    socket.addEventListener(WebsocketEvent.message, handleMessage);
    cancelFallbackPosting();
    cancelFallbackPosting = startFallbackPosting(socket);
  };

  if (includePii) {
    initialPayload.visitor = getSetVisitorId();
    try {
      initialPayload.timezone =
        Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch (e) {
      initialPayload.timezone = 'unknown';
    }
    try {
      if (navigator.languages !== undefined) {
        initialPayload.language = navigator.languages[0];
      } else {
        initialPayload.language = navigator.language;
      }
    } catch (e) {
      initialPayload.language = 'unknown';
    }
    // initialPayload.userAgent = navigator.userAgent;  // we should be able to get this server side
    // the following is different to EventType.Meta width/height
    // which is used in replay; it's more about what size screen
    // the visitor has for analytics
    initialPayload.screenWidth = screen.width;
    initialPayload.screenHeight = screen.height;
    initialPayload.devicePixelRatio = window.devicePixelRatio;
  }
  if (options.meta) {
    Object.assign(initialPayload, options.meta);
  }
  initialPayload.recordVersion = __RRWEB_BROWSER_CLIENT_VERSION__;
  initialPayload.recordCommitHash = __RRWEB_BROWSER_CLIENT_COMMIT_HASH__;
  initialPayload.jsEntrypoint = jsEntrypoint ?? 'programmatic';

  const jsSource = sanitizeScriptSource(rawJsSource);
  if (jsSource) {
    initialPayload.jsSource = jsSource;
  }

  const metaEvent: customEventWithTime = {
    timestamp: nowTimestamp(),
    type: EventType.Custom,
    data: {
      tag: 'recording-meta',
      payload: initialPayload,
    },
  };
  // websocket-ts drains its buffer on open. Keep the initial events separate
  // until we know whether the first snapshot has to travel with them by POST.
  const pending = [JSON.stringify(numbered(metaEvent))];
  let awaitingSnapshot = true;

  // eslint-disable-next-line compat/compat -- browser-client targets modern browsers with UTF-8 encoding support.
  const encoder = new TextEncoder();
  // A UTF-16 code unit takes at most three UTF-8 bytes. Avoid encoding
  // high-frequency small events just to decide which transport to use.
  const oversized = (line: string) =>
    line.length > wsLimit ||
    (line.length * 3 > wsLimit && encoder.encode(line).byteLength > wsLimit);

  let pendingBytes = 0;
  // Set from the first attempt until the upload succeeds or is given up, so
  // also between retries.
  let posting: 'initial' | 'event' | undefined;
  // No more events are accepted. Uploads that have started still finish.
  let stopped = false;

  const hold = (line: string) => {
    const bytes = encoder.encode(line).byteLength;
    if (pendingBytes + bytes > maxPendingBytes) {
      // Later events can refer to nodes this one adds. End the recording here,
      // so that everything before the gap still uploads and plays.
      console.error(
        'Too many events waiting for oversized POST, ending the recording',
      );
      stopped = true; // also drops anything the recorder emits as it stops
      stop(false);
      return;
    }
    pendingBytes += bytes;
    pending.push(line);
  };

  // There is no socket after stop(), so what still waits goes out by POST, in
  // order: small events together, an oversized event on its own.
  const nextBody = () => {
    let bytes = 0;
    let count = 0;
    while (count < pending.length) {
      bytes += encoder.encode(pending[count]).byteLength + 1;
      if (count && bytes > wsLimit) break;
      count++;
    }
    return pending.splice(0, count).join('\n');
  };

  const postOversized = async (
    body: string,
    kind: 'initial' | 'event',
    attempt = 0,
  ) => {
    posting = kind;
    // eslint-disable-next-line compat/compat -- supported browsers provide abortable fetch.
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), oversizedPostTimeout);
    let retry = true;
    try {
      // Reuse the exact numbered lines. A lost response after a commit still
      // requires receiver-side deduplication within the recording.
      const response = await postBatch(
        postUrl,
        publicApiKey,
        body,
        stopped && encoder.encode(body).byteLength < keepaliveLimit,
        controller.signal,
      );
      if (!response.ok) {
        retry =
          response.status >= 500 ||
          response.status === 408 ||
          response.status === 429;
        throw await describePostFailure(response);
      }
      if (
        response.status === 202 &&
        response.headers
          .get('content-type')
          ?.toLowerCase()
          .includes('application/json')
      ) {
        const result = (await response.json().catch(() => undefined)) as
          | { quarantined_rows?: number }
          | undefined;
        if ((result?.quarantined_rows ?? 0) > 0) {
          retry = false;
          throw new Error('Oversized POST contained quarantined rows');
        }
      }
    } catch (error) {
      if (retry && attempt < 2) {
        setTimeout(
          () => void postOversized(body, kind, attempt + 1),
          fallbackPostDelay * 2 ** attempt,
        );
        return;
      }
      console.error('Error POSTing oversized event:', error);
      if (kind === 'initial') {
        // Later events cannot be replayed without the initial snapshot.
        if (!stopped) stop(false);
        pending.length = 0;
        return;
      }
    } finally {
      clearTimeout(timeout);
    }
    posting = undefined;
    if (stopped) {
      if (pending.length) void postOversized(nextBody(), 'event');
      return;
    }
    if (!ws && !startWhenVisible) connect();
    pendingBytes = 0;
    pending.splice(0).forEach(send);
  };

  function send(line: string) {
    // After startup, only other oversized events have to wait for the POST.
    if (posting === 'initial') {
      hold(line);
    } else if (oversized(line)) {
      if (posting) hold(line);
      else void postOversized(line, 'event');
    } else if (ws && !wsRejected) {
      ws.send(line);
    } else {
      buffer.add(line);
    }
  }

  const flushInitial = () => {
    awaitingSnapshot = false;
    pendingBytes = 0;
    const initial = pending.splice(0);
    if (initial.some(oversized)) {
      void postOversized(initial.join('\n'), 'initial');
    } else {
      buffer.add(initial[0]);
      connect();
      initial.slice(1).forEach((line) => ws?.send(line));
    }
  };

  const emitEvent = (event: eventWithTime) => {
    if (stopped) return;
    // before the caller's emit, so it sees the number that is uploaded
    numbered(event);
    if (configEmit !== undefined) {
      if (typeof configEmit === 'function') {
        configEmit(event);
      } else if (
        typeof (window as unknown as Record<string, unknown>)[configEmit] ===
        'function'
      ) {
        const emit = (window as unknown as Record<string, unknown>)[
          configEmit
        ] as (event: eventWithTime) => void;
        emit(event);
      } else {
        console.error('Could not understand emit config option:', configEmit);
      }
    }
    if (event.type === EventType.Meta && includePii) {
      const metaData = event.data as typeof event.data & {
        title?: string;
        referrer?: string;
      };
      metaData.title = document.title.substring(0, 500); // already recorded in rrweb as part of the <title> element
      metaData.referrer = document.referrer; // could potentially contain PII
    }

    if (stopped) return;
    const eventStr = JSON.stringify(event);
    // TODO: add browser native compression
    if (awaitingSnapshot) {
      if (
        recordOptions.recordDOM === false ||
        event.type === EventType.FullSnapshot
      ) {
        pending.push(eventStr);
        flushInitial();
      } else if (recordOptions.packFn) {
        // Packed startup events are opaque strings; keep the initial snapshot
        // out of the tail cap just like an unpacked FullSnapshot.
        pending.push(eventStr);
      } else {
        hold(eventStr);
      }
    } else {
      if (!ws && posting !== 'initial') connect();
      send(eventStr);
    }
  };

  recordOptions.emit = emitEvent;

  const markRecorderReady = () => {
    if (stopped) return;
    recorderReady = true;
    cancelRecordingStartListener = undefined;
    // With packFn, the initial events are opaque strings. The recorder takes
    // its first snapshot synchronously before signalling readiness.
    if (awaitingSnapshot && recordOptions.packFn && pending.length > 1) {
      flushInitial();
    }
    // Preserve call-time timestamps and use the same callback and transport as
    // recorder events. Remove each event before emitting to avoid redelivery.
    while (recorderReady && pendingEvents.length) {
      const event = pendingEvents.shift();
      if (event) emitEvent(event);
    }
  };

  const startRrwebRecording = () => {
    resetRecordingState();
    const startsImmediately =
      document.readyState === 'interactive' ||
      document.readyState === 'complete';
    const stopRecorder = record(recordOptions as recordOptions<eventWithTime>);
    if (stopped) {
      // An event emitted while record() was still running ended the recording.
      stopRecorder?.();
      return;
    }
    rrwebStopFn = stopRecorder;
    if (rrwebStopFn === undefined) {
      return;
    }
    if (startsImmediately) {
      markRecorderReady();
      return;
    }

    const startEvent =
      recordOptions.recordAfter === 'DOMContentLoaded'
        ? { target: document, type: 'DOMContentLoaded' }
        : { target: window, type: 'load' };
    const listenerOptions = { capture: true, once: true };
    // rrweb installs its capture listener during record(). Registering after it
    // waits for rrweb's initializer to set its internal recording flag.
    startEvent.target.addEventListener(
      startEvent.type,
      markRecorderReady,
      listenerOptions,
    );
    cancelRecordingStartListener = () =>
      startEvent.target.removeEventListener(
        startEvent.type,
        markRecorderReady,
        listenerOptions,
      );
  };

  const lifecycleListeners: [string, EventListener][] = [];

  const stopRecording = (resetRecordingId: boolean) => {
    cancelFallbackPosting();
    lifecycleListeners.forEach(([type, handler]) =>
      document.removeEventListener(type, handler, false),
    );
    lifecycleListeners.length = 0;
    stopped = true;
    startWhenVisible = false;
    if (awaitingSnapshot) {
      pending.length = 0;
      return;
    }
    const closeEvent: customEventWithTime = {
      timestamp: nowTimestamp(),
      type: EventType.Custom,
      data: {
        tag: 'close-' + (resetRecordingId ? 'permanent' : 'temporary'),
        payload: {},
      },
    };
    // Numbered now: a new recording may have started once an upload finishes.
    const closeStr = JSON.stringify(numbered(closeEvent));
    if (posting === 'initial') {
      // Goes out behind the snapshot and the events waiting for it.
      pending.push(closeStr);
      return;
    }
    if (ws && ws.readyState === wsReadyStateOpen && !wsRejected) {
      const socket = ws;
      drain(buffer).forEach((eventStr) => socket.send(eventStr));
      socket.send(closeStr);
    } else {
      buffer.add(closeStr);
    }
    ws?.close();
    ws = undefined;
    if (buffer.length()) {
      void postData(postUrl, publicApiKey, buffer, true).catch((error) => {
        console.error('Error flushing events on stop:', error);
      });
    }
  };
  activeStop = stopRecording;

  let startWhenVisible = false;

  const onVisibilityChange = () => {
    if (stopped) return;
    if (!document.hidden && startWhenVisible) {
      startRrwebRecording();
      startWhenVisible = false;
      return;
    }
    try {
      // either of 'page-hidden' or 'page-visible'
      record.addCustomEvent('page-' + document.visibilityState, {});
      if (document.hidden) {
        /*
            - a user navigates to a new page
            - switches tabs
            - closes the tab
            - minimizes or closes the browser
            - switches from the browser to a different app
          */
        // don't record background animations etc. while page isn't visible
        record.freezePage();

        // document.hidden is better than beforeunload, see:
        // https://developer.chrome.com/docs/web-platform/page-lifecycle-api
        if (
          (!ws || wsRejected || ws.readyState !== wsReadyStateOpen) &&
          buffer.length()
        ) {
          void postData(postUrl, publicApiKey, buffer, true).catch((error) => {
            console.error('Error POSTing events on page hide:', error);
          });
        }
      }
    } catch (e) {
      // ignore, recording may not be active yet
    }
  };

  const onFreeze = () => {
    if (stopped) return;
    // https://developer.chrome.com/docs/web-platform/page-lifecycle-api
    // "In particular, it's important that you ... close any open Web Socket connections
    if (ws) {
      ws.close();
      cancelFallbackPosting();
      wsRejected = false;
      ws = undefined; // so `emit` can restart it again if page is unfrozen
    }
    if (rrwebStopFn !== undefined) {
      resetRecordingState();
      rrwebStopFn();
      rrwebStopFn = undefined;
      startWhenVisible = true;
    }
  };

  if (!document.hidden) {
    startRrwebRecording();
  } else {
    startWhenVisible = true;
  }
  if (stopped) return;
  if (typeof document.hidden !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange, false);
    lifecycleListeners.push(['visibilitychange', onVisibilityChange]);
  }
  document.addEventListener('freeze', onFreeze);
  lifecycleListeners.push(['freeze', onFreeze]);
}

function addClientEvent(event: ClientEvent) {
  if (!recorderReady) {
    const timestamp = nowTimestamp();
    // Snapshot queued data at call time, as the transport buffer did before.
    if (event.type === EventType.Custom) {
      const serialized = JSON.stringify(event.data.payload);
      const payload: unknown =
        serialized === undefined ? undefined : JSON.parse(serialized);
      pendingEvents.push({
        type: event.type,
        timestamp,
        data: { tag: event.data.tag, payload },
      });
    } else {
      pendingEvents.push({
        type: event.type,
        timestamp,
        data: { ...event.data },
      });
    }
    return;
  }
  switch (event.type) {
    case EventType.Custom:
      record.addCustomEvent(event.data.tag, event.data.payload);
      break;
    case EventType.Annotation:
      record.addAnnotation(event.data);
      break;
  }
}

export const addCustomEvent = <T>(tag: string, payload: T) => {
  addClientEvent({ type: EventType.Custom, data: { tag, payload } });
};

export const addAnnotation = (annotation: annotationData) => {
  addClientEvent({ type: EventType.Annotation, data: annotation });
};

export function addMeta(payload: nameValues) {
  addCustomEvent('recording-meta', payload);
}

export function addPageviewMeta(payload: nameValues) {
  // could alter timestamp to match Meta/FullSnapshot event
  addCustomEvent('pageview-meta', payload);
}

if (hasDocument() && document.currentScript) {
  let config = defaultClientConfig;
  const truthyAttr: readonly (string | null)[] = ['', 'yes', 'on', 'true', '1']; // empty string allows setting plain html5 attributes without values
  const self = document.currentScript as HTMLScriptElement;
  if (self.innerText && self.innerText.trim()) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- script tag config is an external payload.
      config = JSON.parse(
        self.innerText
          .replace(/^\s*\/\/.*/gm, '') // remove comment lines
          .replace(/,(\s*[\]}])/g, '$1'), // allow trailing commas
      );
    } catch (error) {
      console.error(
        '@rrweb/browser-client: Could not parse script tag config as JSON',
        error,
      );
    }
  }
  config.jsSource ??= scriptSourceFromElement(self);
  config.jsEntrypoint ??= self.dataset.rrwebEntrypoint || 'script-tag';
  if (truthyAttr.includes(self.getAttribute('includepii'))) {
    config.includePii = true;
  }
  if (self.src) {
    try {
      if (config.serverUrl) {
        // transform provided relative URLs into absolute based on where we are served from
        config.serverUrl = new URL(config.serverUrl, self.src).href;
      } else {
        // generate a default server url
        const srcUrl = new URL(self.src);
        if (srcUrl.hostname) {
          let apiHost = srcUrl.hostname;
          if (
            apiHost === 'rrweb.com' ||
            apiHost === 'www.rrweb.com' ||
            apiHost === 'cdn.rrweb.com' ||
            apiHost === 'rrweb.io' ||
            apiHost.endsWith('.rrweb.io')
          ) {
            apiHost = 'api.rrweb.com';
          }
          config.serverUrl = `https://${apiHost}/recordings/{recordingId}/events/ws`;
        }
      }
    } catch {
      // maybe we are in a weird environment, we're likely gonna fail when we next call new URL on serverurl
    }
  }
  // if start later (no autostart), or manually stop and (re)start() later
  defaultClientConfig = config;
  if (config.autostart || truthyAttr.includes(self.getAttribute('autostart'))) {
    start(config);
  }
}

export default {
  start,
  stop,
  addMeta,
  addPageviewMeta,
  addCustomEvent,
  addAnnotation,
  getRecordingId,
};
