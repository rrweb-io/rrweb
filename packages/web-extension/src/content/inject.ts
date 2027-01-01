import { record } from 'rrweb';
import type { recordOptions } from 'rrweb';
import type { eventWithTime } from '@rrweb/types';
import {
  MessageName,
  type EmitEventMessage,
  type RecordStartedMessage,
} from '~/types';

/**
 * This script runs rrweb in the page world of the recorded tab's top frame.
 * Chrome injects it with chrome.scripting; on Firefox the content script adds
 * it as a <script> tag. A fresh copy runs for every start, resume and next page, and
 * stops listening once it stops recording.
 */

// Marks a copy that is still listening, so a second copy defers to it.
const LISTENING = Symbol.for('rrweb-extension-recorder');
type MarkedWindow = Window & { [LISTENING]?: true };

let stopFn: (() => void) | null = null;
// The run that may send events. rrweb keeps listening to same-origin iframes
// after it stops, and a stopped run must not add to the recording.
let liveRun: object | null = null;

function stopRecording() {
  if (stopFn) {
    try {
      stopFn();
    } catch (e) {
      //
    }
  }
  stopFn = null;
  liveRun = null;
}

/**
 * `token` names this request to record; every event carries it back. A newer start
 * replaces a recording still running here, so the page records one at most.
 */
function startRecord(config: recordOptions<eventWithTime>, token: string) {
  stopRecording();
  const run = {};
  liveRun = run;
  stopFn =
    record({
      emit: (event) => {
        if (liveRun !== run) return;
        postMessage({
          message: MessageName.EmitEvent,
          event,
          token,
        } as EmitEventMessage);
      },
      ...config,
    }) || null;
  // rrweb could not start, and logged why: the start runs out unconfirmed.
  if (!stopFn) return;
  postMessage({
    message: MessageName.RecordStarted,
    token,
    startTimestamp: Date.now(),
  } as RecordStartedMessage);
}

const messageHandler = (
  event: MessageEvent<{
    message: MessageName;
    config?: recordOptions<eventWithTime>;
    token?: string;
  }>,
) => {
  if (event.source !== window) return;
  const data = event.data;
  const eventHandler = {
    [MessageName.StartRecord]: () => {
      // Only this version's content script sends a token. One left in the page
      // by 2.4.2 also answers, with its own config that masks only password fields.
      if (data.token) startRecord(data.config || {}, data.token);
    },
    [MessageName.StopRecord]: () => {
      stopRecording();
      postMessage({
        message: MessageName.RecordStopped,
        endTimestamp: Date.now(),
      });
      stopListening();
    },
  } as Record<MessageName, () => void>;
  if (eventHandler[data.message]) eventHandler[data.message]();
};

function postMessage(message: unknown) {
  window.postMessage(message, location.origin);
}

function stopListening() {
  window.removeEventListener('message', messageHandler);
  window.removeEventListener('pagehide', onPageHide);
  delete (window as MarkedWindow)[LISTENING];
}

/**
 * Leaving the page, maybe into the back/forward cache, stops recording at
 * once: a message posted now could wait until the page is restored.
 */
function onPageHide() {
  stopRecording();
  stopListening();
}

if (!(window as MarkedWindow)[LISTENING]) {
  (window as MarkedWindow)[LISTENING] = true;
  window.addEventListener('message', messageHandler);
  window.addEventListener('pagehide', onPageHide);
}

window.postMessage(
  {
    message: MessageName.RecordScriptReady,
  },
  location.origin,
);
