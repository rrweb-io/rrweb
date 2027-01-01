import type { eventWithTime } from '@rrweb/types';
import { isRunning, OTHER_SITE_ERROR, ServiceName } from '~/types';
import type {
  StartRecordPayload,
  Connection,
  SiteMarkers,
  LastError,
  RecordedEvent,
  RecorderStatus,
  RecordStoppedMessage,
  SessionsChange,
  SharedSessions,
  StartRequest,
} from '~/types';
import {
  INVALID_START_ERROR,
  parseStartMessage,
  startRecording,
} from './sinks';
import type { RecordingSink, SinkTarget } from './sinks';

/** How long the page may take to confirm a start before it is given up. */
export const START_TIMEOUT_MS = 15_000;
export const START_TIMEOUT_ERROR =
  'The page did not start recording. Reload the tab and try again.';
/**
 * How long a navigation may take to load the next page before the recording
 * finishes without it.
 */
export const NAVIGATION_TIMEOUT_MS = 30_000;
/** How long a page may take to answer StopRecord before Stop goes on. */
export const STOP_TIMEOUT_MS = 10_000;

export type RecorderDeps = {
  /** Called with the status after every change, for the toolbar badge. */
  onStatus: (status: RecorderStatus) => void;
  getConnection: () => Promise<Connection>;
  /** The person's choice under Configuration about sites' privacy markers. */
  getSiteMarkers: () => Promise<SiteMarkers>;
  getTabUrl: (tabId: number) => Promise<string | undefined>;
  getTabTitle: (tabId: number) => Promise<string | undefined>;
  /** The tab's load status, such as 'loading' or 'complete'. */
  getTabStatus: (tabId: number) => Promise<string | undefined>;
  /**
   * Load the recorder into the tab's top frame. Safe to call again for the
   * same document: the content script loads once and the page script once
   * per recording run.
   */
  injectRecorder: (tabId: number) => Promise<void>;
  requestToTab: (
    tabId: number,
    service: ServiceName,
    params: unknown,
  ) => Promise<unknown>;
  saveStatus: (status: RecorderStatus) => Promise<void>;
  /** Not `active`: opened behind the tab the person is on. */
  openTab: (url: string, options: { active: boolean }) => Promise<unknown>;
  onSessionsChanged: (change: SessionsChange) => void;
  createSink: (target: SinkTarget) => RecordingSink;
  /** Keep the service worker running until the returned function is called. */
  keepAlive: () => () => void;
  /** Resolves after `ms`. */
  after: (ms: number) => Promise<void>;
  now: () => number;
  /** A fresh, unguessable token for each request to a page to record. */
  newToken: () => string;
};

/** What the popup shows when a cloud recording could not upload on Stop. */
export const uploadFailedMessage = (reason: string) =>
  `The recording did not upload (${reason}). It is saved in Offline sessions, where Share tries again.`;

export const INTERRUPTED_ERROR =
  'The last recording was interrupted and may not be saved. Check Offline sessions.';

export const UPLOAD_UNFINISHED_ERROR =
  'A recording did not finish uploading. It is saved in Offline sessions, where Share finishes it.';

/**
 * What the popup still has to hear from the worker before this one. A
 * recording that was running kept its events in that worker's memory. An
 * upload that was running left its session pending in `shared`.
 */
export async function errorAfterRestart(
  stored: RecorderStatus,
  shared: SharedSessions,
  hasSession: (sessionId: string) => Promise<boolean>,
): Promise<LastError> {
  if (isRunning(stored)) return failed(INTERRUPTED_ERROR);
  if (stored.state === 'idle' && stored.lastError.name !== 'none') {
    const { lastError } = stored;
    // A failed upload was dealt with if its session was shared or deleted since.
    const dealtWith =
      lastError.name === 'upload-failed' &&
      (shared[lastError.sessionId]?.state === 'shared' ||
        !(await hasSession(lastError.sessionId).catch(() => true)));
    if (!dealtWith) return lastError;
  }
  const unfinished = Object.keys(shared).find(
    (sessionId) => shared[sessionId].state === 'pending',
  );
  return unfinished === undefined
    ? NO_ERROR
    : {
        name: 'upload-failed',
        message: UPLOAD_UNFINISHED_ERROR,
        sessionId: unfinished,
      };
}

/** Where an event came from, as the browser reports the message sender. */
export type EventSource = { tabId?: number; frameId?: number };

/** One recording, from the tab's confirmed start until it finishes. */
type Recording = {
  tabId: number;
  /**
   * Handed to the page script with the latest StartRecord and echoed on each
   * event. Every start, resume and next page gets its own, so events from an
   * earlier recording, or from a page paused before it confirmed, are dropped.
   */
  token: string;
  sink: RecordingSink;
  /**
   * The origin the record click was made on. A resume or a next page is
   * recorded only on this origin, even where the browser grants access
   * elsewhere, as it does after the popup opens on another site.
   */
  origin: string | undefined;
  /**
   * The step that last asked a page to record: the start, a resume or a next
   * page. A step that lost the recording stops its page only if nothing newer
   * asked a page to record since.
   */
  startedBy: object;
  /**
   * The tab's title when the recording started, or 'new session' if it had
   * none: the session name if the tab is gone by the time it finishes.
   */
  startTitle: string;
  /**
   * Ends the keepalive. It runs until the recording's events are stored and
   * any upload has settled: Chrome could stop the worker part way otherwise.
   */
  stopKeepalive: () => void;
};

/**
 * Where the recorder is, with exactly the data of that state. The status the
 * popup and badge see is derived from it.
 * starting: `tabId` is asked to record. The page emits Meta and FullSnapshot
 * before it confirms, so they are held in order until the sink exists.
 * `pageGone` records that the page went away meanwhile.
 * recording, pausing, paused, resuming: `recording` runs. pausing waits for
 * the page to stop, since the click at `clickedAt`; resuming waits for it to
 * record again; `pageGone` records that the page went away meanwhile, since
 * its reply and its port can arrive in either order.
 * navigating: the recorded document went away while recording, and the tab
 * is loading the next one. reattaching: the next document loaded, and the
 * recorder is injected into it to record under a new token.
 * finishing: a finish took the recording. It still accepts the page's last
 * events, and nothing else can take or follow the recording any more.
 * Each in-flight step owns its phase object, so its reply is applied only
 * while the phase is still that object, and a second click on the same button
 * does nothing.
 */
type Phase =
  | { name: 'idle'; lastError: LastError }
  | {
      name: 'starting';
      tabId: number;
      token: string;
      held: eventWithTime[];
      pageGone: boolean;
      /** StartRecord was sent to the tab. */
      asked: boolean;
    }
  | { name: 'recording'; recording: Recording; startTimestamp: number }
  | {
      name: 'pausing';
      recording: Recording;
      startTimestamp: number;
      clickedAt: number;
      /** The page's answer to the pause's StopRecord, or its failure. */
      stopped: Promise<unknown>;
    }
  | {
      name: 'paused';
      recording: Recording;
      startTimestamp: number;
      pausedTimestamp: number;
      lastError: LastError;
    }
  | {
      name: 'resuming';
      recording: Recording;
      startTimestamp: number;
      pausedTimestamp: number;
      pageGone: boolean;
      /** The resumed page's first events, kept until it confirms. */
      held: eventWithTime[];
    }
  | { name: 'navigating'; recording: Recording; startTimestamp: number }
  | {
      name: 'reattaching';
      recording: Recording;
      startTimestamp: number;
      /** The tab finished loading a page since this began. */
      loadedAgain: boolean;
    }
  | { name: 'finishing'; of: Running };

type Starting = Extract<Phase, { name: 'starting' }>;
/** A phase with a recording in it that is still running. */
type Running = Extract<Phase, { recording: Recording }>;
const isRunningPhase = (phase: Phase): phase is Running => 'recording' in phase;

/** How a start ended, for the finish a departed page asks for. */
type StartOutcome =
  | { name: 'not-started' }
  | { name: 'started'; recording: Recording; next: AfterStart };

/**
 * What a confirmed start does next.
 * record: nothing; the recording runs.
 * page-gone: the page left before the tab confirmed, so it finishes.
 * not-shown: its status could not be saved. The popup would offer no Stop, so
 * it stops and keeps what was recorded.
 */
type AfterStart = 'record' | 'page-gone' | 'not-shown';

/**
 * How a request to record again, on resume or after a navigation, ended.
 * abandoned: the phase moved on before StartRecord was sent, so the page was
 * never asked to record again.
 */
type RecordAgainAnswer =
  | { name: 'started' }
  | { name: 'other-site' }
  | { name: 'no-answer' }
  | { name: 'failed'; message: string }
  | { name: 'abandoned' };

const NO_ERROR: LastError = { name: 'none' };
const failed = (message: string): LastError => ({ name: 'failed', message });

/** The origin of `url`, or undefined when there is none to compare. */
function originOf(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  try {
    const { origin } = new URL(url);
    return origin === 'null' ? undefined : origin;
  } catch {
    return undefined;
  }
}

/**
 * pausing, navigating and reattaching still show as recording, and resuming
 * as paused, so the popup keeps its controls. Stop works in all of them, and
 * Pause works while the next page loads. Other clicks are ignored.
 */
function statusOf(phase: Phase): RecorderStatus {
  switch (phase.name) {
    case 'finishing':
      // Shown as it was until the recording is stored.
      return statusOf(phase.of);
    case 'idle':
      return { state: 'idle', lastError: phase.lastError };
    case 'starting':
      return { state: 'starting' };
    case 'recording':
    case 'pausing':
    case 'navigating':
    case 'reattaching':
      return {
        state: 'recording',
        tabId: phase.recording.tabId,
        startTimestamp: phase.startTimestamp,
        destination: phase.recording.sink.destination,
      };
    case 'paused':
    case 'resuming':
      return {
        state: 'paused',
        tabId: phase.recording.tabId,
        startTimestamp: phase.startTimestamp,
        pausedTimestamp: phase.pausedTimestamp,
        destination: phase.recording.sink.destination,
        lastError: phase.name === 'paused' ? phase.lastError : NO_ERROR,
      };
  }
}

/**
 * The recording state machine: start, pause, resume and stop. One recording
 * is one tab: it starts in the current tab and stays there. A reload or a
 * navigation within the site is followed: the next page is recorded under the
 * same settings, starting with its own FullSnapshot. The browser decides which
 * pages that is. Chrome keeps `activeTab` access within the origin the record
 * click granted, and Firefox drops it on any navigation; where the injection
 * is refused, the recording finishes the same way Stop does. Closing the tab
 * finishes it too. The sink lives for the whole recording, so the account is
 * read once at start and later account changes are ignored. A cloud
 * recording uploads when it finishes.
 */
export function createRecorder(
  deps: RecorderDeps,
  lastError: LastError = NO_ERROR,
) {
  let phase: Phase = { name: 'idle', lastError };

  /** Whether `recording` is the one running now, in any running phase. */
  const isCurrent = (recording: Recording) =>
    isRunningPhase(phase) && phase.recording === recording;

  const save = () => {
    const status = statusOf(phase);
    try {
      deps.onStatus(status);
    } catch (e) {
      console.warn('rrweb: status listener failed', e);
    }
    return deps.saveStatus(status);
  };

  /** Save that it records, and say whether the popup can show it. */
  const showRecording = () =>
    save().then(
      () => true,
      (e) => {
        console.warn('rrweb: status not saved', e);
        return false;
      },
    );

  /** `message` is untrusted: it is the popup's runtime message. */
  async function start(message: unknown) {
    if (phase.name !== 'idle') return;
    const request = parseStartMessage(message);
    if (request === 'invalid') {
      phase = { name: 'idle', lastError: failed(INVALID_START_ERROR) };
      await save();
      return;
    }
    // Claim the start before the first await, so a second click is ignored.
    const starting: Starting = {
      name: 'starting',
      tabId: request.tabId,
      token: deps.newToken(),
      held: [],
      pageGone: false,
      asked: false,
    };
    phase = starting;
    let outcome: StartOutcome = { name: 'not-started' };
    try {
      outcome = await startClaimed(request, starting);
    } catch (e) {
      // A failed start releases the claim, drops the events it held and says
      // why. A newer start's phase is never touched.
      if (phase !== starting) throw e;
      phase = {
        name: 'idle',
        lastError: failed((e as { message: string }).message),
      };
      await save();
    }
    // Finish as Stop does, unless the recording already finished another way.
    if (
      outcome.name === 'started' &&
      outcome.next !== 'record' &&
      isCurrent(outcome.recording)
    )
      await finish({ pageGone: outcome.next === 'page-gone' });
  }

  async function startClaimed(
    request: StartRequest,
    starting: Starting,
  ): Promise<StartOutcome> {
    await save();
    const { tabId } = starting;
    const startTitle =
      (await deps.getTabTitle(tabId).catch(() => undefined)) ?? 'new session';
    const origin = originOf(await deps.getTabUrl(tabId).catch(() => undefined));

    const result = await startRecording({
      request,
      getConnection: deps.getConnection,
      getSiteMarkers: deps.getSiteMarkers,
      getTabUrl: () => deps.getTabUrl(tabId),
      requestStart: async (config) => {
        // A page that stalls the injection, or a page script blocked by the
        // site, never confirms; without a limit the start would hold the
        // record button forever.
        const confirmed = (async () => {
          await deps.injectRecorder(tabId);
          // Given up while injecting: the page is never asked to record.
          if (phase !== starting) throw new Error(START_TIMEOUT_ERROR);
          starting.asked = true;
          return (await deps.requestToTab(tabId, ServiceName.StartRecord, {
            config,
            token: starting.token,
            origin,
          } satisfies StartRecordPayload)) as { startTimestamp: number };
        })();
        const timedOut = deps
          .after(START_TIMEOUT_MS)
          .then(() => 'timed-out' as const);
        const first = await Promise.race([confirmed, timedOut]);
        if (first === 'timed-out') {
          // A late injection finds the start given up, and sends nothing.
          confirmed.catch(() => undefined);
          if (starting.asked) stopPage(tabId);
          throw new Error(START_TIMEOUT_ERROR);
        }
        return first;
      },
      createSink: deps.createSink,
    });
    if (result.state === 'refused') {
      phase = { name: 'idle', lastError: failed(result.errorMessage) };
      await save();
      return { name: 'not-started' };
    }
    const recording: Recording = {
      tabId,
      token: starting.token,
      sink: result.sink,
      origin,
      startedBy: starting,
      startTitle,
      // Keep the service worker, and with it the sink's events, alive while
      // recording, even when the page sends no events.
      stopKeepalive: deps.keepAlive(),
    };
    for (const held of starting.held) recording.sink.add(held);
    phase = {
      name: 'recording',
      recording,
      startTimestamp: result.startTimestamp,
    };
    const shown = await showRecording();
    return {
      name: 'started',
      recording,
      next: starting.pageGone ? 'page-gone' : shown ? 'record' : 'not-shown',
    };
  }

  /**
   * Stop, a navigation and a tab close can all ask to finish, even at once.
   * Whichever takes the recording first delivers it; the others leave the
   * state alone, including any recording started since.
   */
  async function finish({ pageGone }: { pageGone: boolean }) {
    // A start in flight finishes first; the popup disables the button meanwhile.
    if (!isRunningPhase(phase)) return;
    const running = phase;
    const { recording } = running;
    // Claimed before any await: a later finish, navigation or load finds the
    // recording taken, and a resume or next page still starting sees that it
    // lost the recording and stops its page itself.
    const finishing: Phase = { name: 'finishing', of: running };
    phase = finishing;
    // A document that is gone cannot be asked to stop, and events it sent
    // before going away have already arrived. A paused page is not recording,
    // and neither is one the recorder is still being injected into.
    // A pausing page was already asked to stop, and a second request would
    // wait for an answer it never sends. A page that does not answer at all
    // holds Stop up only so long.
    // A pause's answer is waited for too, so its last events are kept.
    const pageStopped =
      pageGone || running.name === 'paused'
        ? undefined
        : running.name === 'pausing'
        ? running.stopped
        : running.name === 'recording'
        ? deps.requestToTab(recording.tabId, ServiceName.StopRecord, {})
        : undefined;
    if (pageStopped)
      await Promise.race([
        pageStopped.catch(() => undefined),
        deps.after(STOP_TIMEOUT_MS),
      ]);
    // Only a page this recording is on names it: a paused tab may show
    // another site by now.
    const onRecordedPage =
      running.name === 'recording' || running.name === 'pausing';
    const title =
      (pageGone || !onRecordedPage
        ? undefined
        : await deps.getTabTitle(recording.tabId).catch(() => undefined)) ??
      recording.startTitle;
    let left: Phase = finishing;
    /** A recording started meanwhile keeps its own status. */
    const becomeIdle = (lastError: LastError) => {
      if (phase !== left) return;
      phase = left = { name: 'idle', lastError };
      save().catch((e) => console.warn('rrweb: status not saved', e));
    };
    try {
      // The next recording can start once this one is stored. An upload goes
      // on meanwhile.
      const result = await recording.sink.finish(title, () =>
        becomeIdle(NO_ERROR),
      );
      // An uploaded recording's local copy is gone, so open lists drop it.
      deps.onSessionsChanged(
        result.state === 'uploaded'
          ? { name: 'removed' }
          : { name: 'saved', session: result.session },
      );
      if (result.state === 'upload-failed')
        becomeIdle({
          name: 'upload-failed',
          message: uploadFailedMessage(result.errorMessage),
          sessionId: result.session.id,
        });
      // A newer recording's tab stays in front.
      await deps.openTab(result.openUrl, { active: phase === left });
    } catch (e) {
      becomeIdle(failed((e as { message: string }).message));
    } finally {
      recording.stopKeepalive();
    }
  }

  async function pause() {
    if (phase.name === 'navigating' || phase.name === 'reattaching') {
      // No page records while the next one loads, so the pause is immediate.
      // A next page still starting sees it lost the recording and stops.
      phase = {
        name: 'paused',
        recording: phase.recording,
        startTimestamp: phase.startTimestamp,
        pausedTimestamp: deps.now(),
        lastError: NO_ERROR,
      };
      await save();
      return;
    }
    if (phase.name !== 'recording') return;
    const { recording } = phase;
    const pausing: Phase = {
      name: 'pausing',
      recording,
      startTimestamp: phase.startTimestamp,
      // A page that does not answer stopped no later than the click.
      clickedAt: deps.now(),
      // A page that never answers is paused at the click, after a while.
      stopped: Promise.race([
        deps.requestToTab(recording.tabId, ServiceName.StopRecord, {}),
        deps.after(STOP_TIMEOUT_MS),
      ]),
    };
    phase = pausing;
    const { clickedAt } = pausing;
    const pausedTimestamp = await pausing.stopped.then(
      (reply) =>
        (reply as RecordStoppedMessage | undefined)?.endTimestamp ?? clickedAt,
      () => clickedAt,
    );
    if (phase !== pausing) return; // the recording finished meanwhile
    phase = {
      name: 'paused',
      recording,
      startTimestamp: pausing.startTimestamp,
      pausedTimestamp,
      lastError: NO_ERROR,
    };
    await save();
  }

  /**
   * Whether the page `owner` asked to record must stop, now that `owner` lost
   * the recording. Not when a newer resume or next page asked a page to
   * record since, when the recording follows the tab to another page (the
   * asked page is gone), or when a newer recording took the tab: each
   * replaced this StartRecord in the page.
   */
  const pageMustStop = (owner: Running) => {
    const { recording } = owner;
    if (recording.startedBy !== owner) return false;
    // A newer start in the tab replaces this one once it asks the page.
    if (phase.name === 'starting')
      return phase.tabId !== recording.tabId || !phase.asked;
    if (!isRunningPhase(phase)) return true;
    if (phase.recording !== recording)
      return phase.recording.tabId !== recording.tabId;
    return phase.name !== 'navigating' && phase.name !== 'reattaching';
  };
  const stopPage = (tabId: number) =>
    void deps
      .requestToTab(tabId, ServiceName.StopRecord, {})
      .catch(() => undefined);

  /**
   * Load the page script again and ask it to record under the current token,
   * while `owner` is the phase.
   */
  async function recordAgain(
    owner: Running,
    live: () => boolean,
  ): Promise<RecordAgainAnswer> {
    const { recording } = owner;
    try {
      const url = await deps.getTabUrl(recording.tabId).catch(() => undefined);
      if (phase !== owner) return { name: 'abandoned' };
      // A tab the extension cannot read, or on another origin, is not this
      // recording's site.
      const origin = originOf(url);
      if (origin === undefined || origin !== recording.origin)
        return { name: 'other-site' };
      await deps.injectRecorder(recording.tabId);
      // Stopped, or given up, while injecting: the page must not record
      // under this token.
      if (phase !== owner || !live()) return { name: 'abandoned' };
      recording.startedBy = owner;
      const reply = await deps.requestToTab(
        recording.tabId,
        ServiceName.StartRecord,
        {
          config: recording.sink.recordConfig,
          token: recording.token,
          origin: recording.origin,
        } satisfies StartRecordPayload,
      );
      return reply ? { name: 'started' } : { name: 'no-answer' };
    } catch (e) {
      // A page on another site refuses with OTHER_SITE_ERROR, shown as is.
      return { name: 'failed', message: (e as { message: string }).message };
    }
  }

  /**
   * Record again for `owner`, given up after the start limit. A page script
   * blocked by the site never confirms; one that is still being injected
   * when the limit runs out is never asked to record.
   */
  async function recordAgainInTime(owner: Running): Promise<RecordAgainAnswer> {
    let live = true;
    return Promise.race([
      recordAgain(owner, () => live),
      deps.after(START_TIMEOUT_MS).then(() => {
        live = false;
        return { name: 'no-answer' } as const;
      }),
    ]);
  }

  /**
   * Whether `owner` lost the recording while the page was asked to record
   * again: it was stopped, paused, closed or navigated. Stops a page that is
   * not wanted any more, or never answered. Called right after the answer,
   * with no await between, so nothing can take the recording unseen.
   */
  function lostWhileAsking(owner: Running, answer: RecordAgainAnswer) {
    const lost = phase !== owner;
    const mayRecord =
      answer.name === 'no-answer' || (lost && answer.name === 'started');
    if (mayRecord && (!lost || pageMustStop(owner)))
      stopPage(owner.recording.tabId);
    return lost;
  }

  /** Continue in the recorded tab, whichever tab is current now. */
  async function resume() {
    if (phase.name !== 'paused') return;
    const resuming: Phase = {
      name: 'resuming',
      recording: phase.recording,
      startTimestamp: phase.startTimestamp,
      pausedTimestamp: phase.pausedTimestamp,
      pageGone: false,
      held: [],
    };
    phase = resuming;
    resuming.recording.token = deps.newToken();
    // Clears the last resume's error; a failed save must not leave the
    // recording stuck in resuming.
    await save().catch((e) => console.warn('rrweb: status not saved', e));
    if (phase !== resuming) return; // the recording finished meanwhile
    const { recording } = resuming;
    // A page script that never confirms leaves the recording paused, so
    // Resume can be pressed again. Its first events stay held meanwhile.
    const answer = await recordAgainInTime(resuming);
    if (lostWhileAsking(resuming, answer)) return;
    if (answer.name !== 'started') {
      phase = {
        name: 'paused',
        recording,
        startTimestamp: resuming.startTimestamp,
        pausedTimestamp: resuming.pausedTimestamp,
        lastError:
          answer.name === 'failed'
            ? answer
            : answer.name === 'other-site'
            ? failed(OTHER_SITE_ERROR)
            : failed(START_TIMEOUT_ERROR),
      };
      await save();
      return;
    }
    // Decrease the time spent in the pause state and make the recording look
    // continuous, then add what the resumed page sent while confirming.
    // The pause lasted until then: the injection can wait for the page to load.
    const resumedAt = resuming.held[0]?.timestamp ?? deps.now();
    const pausedTime = resumedAt - resuming.pausedTimestamp;
    recording.sink.shiftEvents(pausedTime);
    for (const held of resuming.held) recording.sink.add(held);
    const recordingPhase: Running = {
      name: 'recording',
      recording,
      startTimestamp: resuming.startTimestamp + pausedTime,
    };
    // The page that confirmed is already gone: follow the tab to its next one.
    if (resuming.pageGone) navigate(recordingPhase);
    else phase = recordingPhase;
    // The popup would still say paused, so it stops and keeps what it has.
    if (!(await showRecording()) && isCurrent(recording))
      await finish({ pageGone: false });
  }

  /**
   * The recorded document went away. Wait for the tab to load the next one,
   * and finish the recording if it does not in time.
   */
  function navigate(running: Running) {
    const navigating: Phase = {
      name: 'navigating',
      recording: running.recording,
      startTimestamp: running.startTimestamp,
    };
    phase = navigating;
    void deps.after(NAVIGATION_TIMEOUT_MS).then(async () => {
      if (phase === navigating) await finish({ pageGone: true });
    });
    // The next page may have loaded already: its load event and the old
    // page's port can arrive in either order, and a resume waiting on its
    // reply ignores loads.
    void deps
      .getTabStatus(navigating.recording.tabId)
      .then(async (status) => {
        if (status === 'complete' && phase === navigating)
          await reattach(navigating);
      })
      .catch(() => undefined);
  }

  /** Record the document the tab loaded after a navigation. */
  async function reattach(navigating: Extract<Phase, { name: 'navigating' }>) {
    const reattaching: Extract<Phase, { name: 'reattaching' }> = {
      ...navigating,
      name: 'reattaching',
      loadedAgain: false,
    };
    phase = reattaching;
    const { recording } = reattaching;
    recording.token = deps.newToken();
    const answer = await recordAgainInTime(reattaching);
    if (lostWhileAsking(reattaching, answer)) return;
    if (answer.name === 'started') {
      phase = { ...reattaching, name: 'recording' };
      // Saved again, which sets the badge on the new page too.
      await save();
      return;
    }
    // Another site: the recording ends where its site ends.
    if (answer.name === 'other-site') return finish({ pageGone: true });
    // A tab loading again was navigated before this page took the recorder,
    // which interrupts the injection: wait for that load instead. A fast
    // redirect may have finished loading by now; then that page is tried.
    const status = await deps
      .getTabStatus(recording.tabId)
      .catch(() => undefined);
    if (phase !== reattaching) return;
    if (status === 'loading' || reattaching.loadedAgain)
      return navigate(reattaching);
    // The browser refused the injection (another site, or Firefox after any
    // navigation), or the page never answered: finish with what was recorded.
    await finish({ pageGone: true });
  }

  return {
    getStatus: () => statusOf(phase),
    start,
    stop: () => finish({ pageGone: false }),
    /** These sessions were shared or deleted: a failed upload is dealt with. */
    async clearUploadError(sessionIds: string[]) {
      if (phase.name !== 'idle' || phase.lastError.name !== 'upload-failed')
        return;
      if (!sessionIds.includes(phase.lastError.sessionId)) return;
      phase = { name: 'idle', lastError: NO_ERROR };
      await save();
    },
    pauseClicked: pause,
    resumeClicked: resume,
    /**
     * An event from a page script. Only the recorded tab's top frame, running
     * this recording, may add to it; anything else is dropped.
     */
    add(message: RecordedEvent, from: EventSource) {
      const accepts = (owner: { tabId: number; token: string }) =>
        from.tabId === owner.tabId &&
        from.frameId === 0 &&
        message.token === owner.token;
      if (phase.name === 'starting') {
        if (accepts(phase)) phase.held.push(message.event);
      } else if (phase.name === 'resuming') {
        if (accepts(phase.recording)) phase.held.push(message.event);
      } else if (phase.name === 'paused') {
        // Nothing records while paused; a page restored from the
        // back/forward cache is not let in.
      } else if (isRunningPhase(phase)) {
        if (accepts(phase.recording)) phase.recording.sink.add(message.event);
      } else if (phase.name === 'finishing') {
        // The page's last events, sent before it answers StopRecord. A page
        // that had not confirmed yet adds nothing after Stop.
        const { name, recording } = phase.of;
        const confirmed =
          name === 'recording' || name === 'pausing' || name === 'navigating';
        if (confirmed && accepts(recording)) recording.sink.add(message.event);
      }
    },
    /**
     * The recorded top-frame document of `tabId` went away. A recording
     * follows the tab to its next document; a paused one stays paused, and
     * resume records the document the tab has then.
     */
    documentGone(tabId: number) {
      if (phase.name === 'starting') {
        // The start finishes the recording once the tab confirms it. Before
        // the page is asked, an earlier document left: this start gets the
        // next one.
        if (tabId === phase.tabId && phase.asked) phase.pageGone = true;
      } else if (phase.name === 'resuming') {
        // A resume the page confirms follows the tab instead. As in a start,
        // a page that left before the resume asked one was an earlier one.
        const { recording } = phase;
        if (tabId === recording.tabId && recording.startedBy === phase)
          phase.pageGone = true;
      } else if (
        (phase.name === 'recording' ||
          phase.name === 'navigating' ||
          phase.name === 'reattaching') &&
        tabId === phase.recording.tabId
      )
        // Gone again before it was recorded, as in a redirect: wait anew.
        navigate(phase);
    },
    /**
     * `tabId` loaded a document. Record it if the recording is waiting; a
     * paused recording saves its status again, since Firefox clears a tab's
     * badge when it loads a new page.
     */
    async documentLoaded(tabId: number) {
      if (phase.name === 'navigating' && tabId === phase.recording.tabId)
        await reattach(phase);
      else if (phase.name === 'reattaching' && tabId === phase.recording.tabId)
        phase.loadedAgain = true;
      else if (phase.name === 'paused' && tabId === phase.recording.tabId)
        await save();
    },
    /** The tab closed: finish its recording as Stop does. */
    async tabClosed(tabId: number) {
      if (phase.name === 'starting') {
        if (tabId === phase.tabId) phase.pageGone = true;
      } else if (isRunningPhase(phase) && tabId === phase.recording.tabId)
        await finish({ pageGone: true });
    },
  };
}
