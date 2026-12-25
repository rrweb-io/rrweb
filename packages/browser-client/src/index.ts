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

type HighEntropyHints = Partial<{
  model: string;
  platformVersion: string;
  architecture: string;
}>;

type UserAgentData = {
  brands?: readonly { brand: string; version: string }[];
  mobile?: boolean;
  platform?: string;
  getHighEntropyValues?: (
    hints: (keyof HighEntropyHints)[],
  ) => Promise<HighEntropyHints>;
};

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
const webdriverStoragePrefix = 'rrweb-browser-client-webdriver:';
// A new start() can reuse the recording ID before the previous POST settles.
type WebdriverUpload = { pending: number; retry?: () => void };
const pendingWebdriverUploads = new Map<string, WebdriverUpload>();
const hintKeys = ['model', 'platformVersion', 'architecture'] as const;
const overriddenHints = new Set<keyof HighEntropyHints>();
const wsLimit = 10e5; // this is approximate and depends on the browser, also on how unicode is encoded (we are comparing against the length of a javascript string)
const wsReadyStateOpen = 1; // WebSocket.OPEN
const fallbackPostDelay = 5 * 1000;
const fallbackPostMaxDelay = 60 * 1000;
// How long a fallback POST may run before the next tick is scheduled anyway.
// The slow request is left running; later events go out in a new POST.
const fallbackPostStallTimeout = 30 * 1000;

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
  overriddenHints.clear();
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
      sessionStorage.removeItem(webdriverStoragePrefix + recordingId);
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

async function postData(
  postUrl: string,
  publicApiKey: string,
  buffer: ArrayQueue<string> | string,
  unloading = false,
  onBatchPosted?: (events: string[]) => void,
) {
  const keepaliveLimit = 65000;
  // eslint-disable-next-line compat/compat -- browser-client targets modern browsers with UTF-8 encoding support.
  const encoder = new TextEncoder();
  let done = false;
  do {
    const toSend: string[] = [];
    let body;
    let bodySize = 0;
    if (buffer instanceof ArrayQueue) {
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
      body = toSend.join('\n');
    } else {
      body = buffer;
      bodySize = encoder.encode(body).byteLength;
      done = true;
    }
    let response: Response;
    try {
      // eslint-disable-next-line compat/compat -- fetch is the runtime transport for POST fallback in supported browsers.
      response = await fetch(postUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-ndjson',
          Authorization: `Bearer ${publicApiKey}`,
        },
        body,
        keepalive: unloading && bodySize < keepaliveLimit,
      });
    } catch (error) {
      if (buffer instanceof ArrayQueue) {
        requeue(buffer, toSend);
      }
      throw error;
    }
    if (!response.ok) {
      if (buffer instanceof ArrayQueue) {
        requeue(buffer, toSend);
      }
      throw await describePostFailure(response);
    }
    onBatchPosted?.(toSend);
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

  const initialPayload: Record<
    string,
    nameValues[string] | UserAgentData['brands']
  > = {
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
  let recorderEmitted = false;
  const buffer = new ArrayQueue<string>();
  let cancelFallbackPosting: () => void = () => undefined;
  const webdriverStorageKey = webdriverStoragePrefix + recordingId;
  let webdriverEvent: string | undefined;
  const markWebdriverSent = (events: string[]) => {
    if (!webdriverEvent || !events.includes(webdriverEvent)) return;
    webdriverEvent = undefined;
    try {
      if (sessionStorage.getItem(sessionStorageName) === recordingId) {
        sessionStorage.setItem(webdriverStorageKey, 'true');
      }
    } catch {
      // Recording can continue if storage becomes unavailable.
    }
  };
  const flushSocketBuffer = (socket: Websocket) => {
    const events = drain(buffer);
    events.forEach((eventStr) => socket.send(eventStr));
    markWebdriverSent(events);
  };
  const postBuffer = async (unloading = false) => {
    const post = () =>
      postData(postUrl, publicApiKey, buffer, unloading, markWebdriverSent);
    if (!webdriverEvent) return post();
    // Concurrent POSTs drain the same queue. Any of them can pick up the
    // metadata after a failed batch puts it back.
    const upload = pendingWebdriverUploads.get(recordingId) ?? { pending: 0 };
    upload.pending++;
    pendingWebdriverUploads.set(recordingId, upload);
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      upload.pending--;
      if (upload.pending > 0) return;
      pendingWebdriverUploads.delete(recordingId);
      // A stopped recorder cannot drain its requeued events. Its replacement
      // can still report the flag without replaying the old metadata.
      if (webdriverEvent) upload.retry?.();
    };
    const timeout = setTimeout(finish, fallbackPostStallTimeout);
    try {
      await post();
    } finally {
      clearTimeout(timeout);
      finish();
    }
  };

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
        flushSocketBuffer(socket);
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
      postBuffer()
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
    // websocket-ts calls open listeners before its automatic buffer flush.
    socket.addEventListener(WebsocketEvent.open, flushSocketBuffer);
    socket.addEventListener(WebsocketEvent.message, handleMessage);
    cancelFallbackPosting();
    cancelFallbackPosting = startFallbackPosting(socket);
  };

  let userAgentData: UserAgentData | undefined;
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
    // browser, OS and device type are derived from these server side, so
    // that the parsing can improve without customers updating this script.
    // Chromium freezes the OS version in its user agent (Windows 11 reads
    // as 10), so only the OS family is reliable
    try {
      initialPayload.userAgent = navigator.userAgent;
    } catch (e) {
      initialPayload.userAgent = 'unknown';
    }
    try {
      userAgentData = (
        navigator as Navigator & { userAgentData?: UserAgentData }
      ).userAgentData;
      if (userAgentData) {
        const { brands, mobile, platform } = userAgentData;
        if (Array.isArray(brands)) {
          const validBrands = brands.flatMap((entry: unknown) =>
            entry &&
            typeof entry === 'object' &&
            'brand' in entry &&
            typeof entry.brand === 'string' &&
            'version' in entry &&
            typeof entry.version === 'string'
              ? [{ brand: entry.brand, version: entry.version }]
              : [],
          );
          if (validBrands.length) initialPayload.brands = validBrands;
        }
        if (typeof mobile === 'boolean') initialPayload.mobile = mobile;
        if (typeof platform === 'string' && platform) {
          initialPayload.platform = platform;
        }
      }
    } catch {
      // Client hints are optional.
    }
    try {
      // 0 without a touchscreen; also tells an iPad from the Mac it claims
      // to be in its user agent
      const maxTouchPoints = navigator.maxTouchPoints;
      if (typeof maxTouchPoints === 'number') {
        initialPayload.maxTouchPoints = maxTouchPoints;
      }
    } catch (e) {
      // leave unset rather than claim there's no touchscreen
    }
    try {
      // whether the main input is touch-like; a touchscreen laptop has
      // touch points but a 'fine' primary pointer
      initialPayload.primaryPointer =
        ['coarse', 'fine', 'none'].find(
          (accuracy) => window.matchMedia(`(pointer: ${accuracy})`).matches,
        ) ?? 'unknown';
    } catch (e) {
      initialPayload.primaryPointer = 'unknown';
    }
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
  delete initialPayload.webdriver;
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

  const sendEvent = (eventStr: string) => {
    if (eventStr.length > wsLimit) {
      void postData(postUrl, publicApiKey, eventStr).catch((error) => {
        console.error('Error POSTing oversized event:', error);
      });
    } else if (ws && !wsRejected) {
      ws.send(eventStr);
    } else {
      buffer.add(eventStr);
    }
  };

  const sendHighEntropyHints = async () => {
    const stopRecording = activeStop;
    let hints: HighEntropyHints | undefined;
    try {
      hints = await userAgentData?.getHighEntropyValues?.([...hintKeys]);
    } catch {
      // Browsers can refuse access to high-entropy client hints.
      return;
    }
    if (!hints || activeStop !== stopRecording) return;

    const payload: HighEntropyHints = {};
    for (const key of hintKeys) {
      const value = hints[key];
      if (
        typeof value === 'string' &&
        value &&
        !(key in initialPayload) &&
        !overriddenHints.has(key)
      ) {
        payload[key] = value;
      }
    }
    if (!Object.keys(payload).length) return;
    const update: customEventWithTime = {
      timestamp: nowTimestamp(),
      type: EventType.Custom,
      data: {
        tag: 'recording-meta',
        payload,
      },
    };
    sendEvent(JSON.stringify(update));
  };

  const retryWebdriver = () => {
    const update: customEventWithTime = {
      timestamp: nowTimestamp(),
      type: EventType.Custom,
      data: { tag: 'recording-meta', payload: { webdriver: true } },
    };
    webdriverEvent = JSON.stringify(update);
    buffer.add(webdriverEvent);
    if (ws?.readyState === wsReadyStateOpen && !wsRejected) {
      flushSocketBuffer(ws);
    }
  };

  const emitEvent = (event: eventWithTime) => {
    if (!recorderEmitted) {
      recorderEmitted = true;
      try {
        if (
          navigator.webdriver === true &&
          sessionStorage.getItem(webdriverStorageKey) === null
        ) {
          const pending = pendingWebdriverUploads.get(recordingId);
          if (pending) pending.retry = retryWebdriver;
          else initialPayload.webdriver = true;
        }
      } catch {
        // WebDriver detection is optional.
      }
      // Queue metadata before connecting, once the recorder has started.
      const serialized = JSON.stringify(numbered(metaEvent));
      if (initialPayload.webdriver === true) webdriverEvent = serialized;
      buffer.add(serialized);
      if (userAgentData) void sendHighEntropyHints();
    }
    // before the caller's emit, so it sees the number that is uploaded
    numbered(event);
    if (!ws) {
      // don't make a connection until rrweb starts (looks at document.readyState and waits for DOMContentLoaded or load)
      connect();
    }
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

    sendEvent(JSON.stringify(event));
  };

  recordOptions.emit = emitEvent;

  const markRecorderReady = () => {
    recorderReady = true;
    cancelRecordingStartListener = undefined;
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
    rrwebStopFn = record(recordOptions as recordOptions<eventWithTime>);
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

  activeStop = (resetRecordingId: boolean) => {
    const pending = pendingWebdriverUploads.get(recordingId);
    if (pending?.retry === retryWebdriver) delete pending.retry;
    cancelFallbackPosting();
    lifecycleListeners.forEach(([type, handler]) =>
      document.removeEventListener(type, handler, false),
    );
    if (!recorderEmitted) {
      ws?.close();
      ws = undefined;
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
    const closeStr = JSON.stringify(numbered(closeEvent));
    if (ws && ws.readyState === wsReadyStateOpen && !wsRejected) {
      const socket = ws;
      flushSocketBuffer(socket);
      socket.send(closeStr);
    } else {
      buffer.add(closeStr);
    }
    ws?.close();
    ws = undefined;
    if (buffer.length()) {
      void postBuffer(true).catch((error) => {
        console.error('Error flushing events on stop:', error);
      });
    }
  };

  let startWhenVisible = false;

  const onVisibilityChange = () => {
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
          void postBuffer(true).catch((error) => {
            console.error('Error POSTing events on page hide:', error);
          });
        }
      }
    } catch (e) {
      // ignore, recording may not be active yet
    }
  };

  const onFreeze = () => {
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
      startWhenVisible = true;
    }
  };

  if (!document.hidden) {
    startRrwebRecording();
  } else {
    startWhenVisible = true;
  }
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
  for (const key of hintKeys) {
    if (key in payload) overriddenHints.add(key);
  }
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
