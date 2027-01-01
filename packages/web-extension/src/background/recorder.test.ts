import { describe, expect, it, vi } from 'vitest';
import type { eventWithTime } from '@rrweb/types';
import {
  createRecorder,
  NAVIGATION_TIMEOUT_MS,
  START_TIMEOUT_ERROR,
  START_TIMEOUT_MS,
  INTERRUPTED_ERROR,
  UPLOAD_UNFINISHED_ERROR,
  errorAfterRestart,
  STOP_TIMEOUT_MS,
  uploadFailedMessage,
} from './recorder';
import { createBadge, BADGE_COLORS } from './badge';
import type { RecorderDeps } from './recorder';
import {
  ACCOUNT_CHANGED_ERROR,
  INVALID_START_ERROR,
  createSink,
} from './sinks';
import { NO_MARKER_CLASS } from '~/utils/settings';
import type { SinkTarget } from './sinks';
import { watchRecordedPages, RECORDED_PAGE_PORT } from './pageWatch';
import { OTHER_SITE_ERROR, ServiceName } from '~/types';
import type {
  CloudAccount,
  SiteMarkers,
  RecorderStatus,
  Session,
  ShareResult,
  StartRequest,
} from '~/types';

const account: CloudAccount = {
  orgId: 'org_1',
  orgName: 'Acme',
  publicKey: 'pk_acme',
};
const event = (timestamp: number) => ({ timestamp } as eventWithTime);
const typed = (type: number, timestamp: number) =>
  ({ type, timestamp } as eventWithTime);

const recordingIn = (
  tabId: number,
): Extract<RecorderStatus, { state: 'recording' }> => ({
  state: 'recording',
  tabId,
  startTimestamp: 1,
  destination: { name: 'stored-only' },
});

const SESSION_URL = 'chrome-extension://abc/pages/index.html#/session/sess-1';
const DASHBOARD_URL = 'https://app.rrweb.com/recordings/rec-1';
const SHARED: ShareResult = { name: 'shared', recordingId: 'rec-1' };

function setup(initial: CloudAccount | null) {
  const addSession = vi.fn((_session: Session, _events: eventWithTime[]) =>
    Promise.resolve(),
  );
  const uploadSession = vi.fn(
    (_sessionId: string, _account: CloudAccount): Promise<ShareResult> =>
      Promise.resolve(SHARED),
  );
  const deleteSession = vi.fn((_sessionId: string) => Promise.resolve());
  const sinkDeps = {
    addSession,
    // The real one stores the upload as pending first.
    uploadSession: (
      id: string,
      uploadTo: CloudAccount,
      onPending: () => void,
    ) => {
      if (state.pendingReply) void state.pendingReply.then(onPending);
      else onPending();
      return uploadSession(id, uploadTo);
    },
    deleteSession,
    randomId: () => 'sess-1',
    getURL: (path: string) => `chrome-extension://abc${path}`,
    recorderVersion: '2.2.2',
  };
  /** Every sink the recorder made, and every event it was given. */
  const sinks: SinkTarget[] = [];
  const added = vi.fn((sent: eventWithTime) => void sent);
  const state = {
    account: initial,
    now: 1000,
    refuse: false,
    /** Resolves when the upload is stored as pending; immediately if unset. */
    pendingReply: undefined as Promise<void> | undefined,
    currentTab: 1,
    /** Resolves when the tab answers StopRecord; immediately if unset. */
    stopReply: undefined as Promise<void> | undefined,
    /** The page never confirms StartRecord, and the start limit runs out. */
    startHangs: false,
    /** Resolves when the tab confirms StartRecord; immediately if unset. */
    startReply: undefined as Promise<void> | undefined,
    /** The next save of this state waits for `until`; then it is used up. */
    holdSave: undefined as
      | { state: RecorderStatus['state']; until: Promise<void> }
      | undefined,
    /** Every `after(ms)` the recorder asked for, in milliseconds. */
    waits: [] as number[],
    /** Each limit still running, to run out by hand with `expire`. */
    timers: [] as { ms: number; runOut: () => void }[],
    /** The next page never loads, and the navigation limit runs out. */
    navigationHangs: false,
    /** The page never answers Stop, and the stop limit runs out. */
    stopHangs: false,
    /** Reading the connected account fails. */
    failAccount: false,
    /** Saving the status in this state fails. */
    failSave: undefined as RecorderStatus['state'] | undefined,
    /** The browser refuses to inject into the tab's next document. */
    refuseNextPage: false,
    /** The tab navigates again while the recorder is injected, which fails. */
    navigateDuringInject: false,
    /** The Options page's choice about sites' privacy markers. */
    siteMarkers: 'respect' as SiteMarkers,
    /** The page stalls the injection, which never finishes. */
    injectHangs: false,
    /** Resolves when the injection finishes; immediately if unset. */
    injectReply: undefined as Promise<void> | undefined,
    titles: { 1: 'Page title' } as Record<number, string | undefined>,
    /** Resolves when the tab answers for its title; immediately if unset. */
    titleReply: undefined as Promise<void> | undefined,
    /** Each tab's load status; a tab not listed has loaded. */
    tabStatus: {} as Record<number, 'loading' | 'complete'>,
    /** Resolves when the tab answers for its status; immediately if unset. */
    statusReply: undefined as Promise<void> | undefined,
    /** Runs inside the tab's StartRecord reply, like rrweb's first events. */
    emitOnStart: undefined as (() => void) | undefined,
    tabs: { 1: 'https://example.com/a', 2: 'https://example.org/b' } as Record<
      number,
      string
    >,
    /** The tab and token of the last StartRecord: where the page records. */
    page: { tabId: -1, token: 'no-start-yet' },
    tokens: 0,
  };
  /** Calls in order, to check that injection comes before the start request. */
  const log: string[] = [];
  const injectRecorder = vi.fn((tabId: number) => {
    log.push(`inject:${tabId}`);
    if (state.refuseNextPage)
      return Promise.reject(new Error('Cannot access contents of the page'));
    if (state.injectHangs) return new Promise<void>(() => undefined);
    if (state.injectReply) return state.injectReply;
    if (state.navigateDuringInject) {
      state.tabStatus[tabId] = 'loading';
      return Promise.reject(new Error('Frame with ID 0 was removed.'));
    }
    return Promise.resolve();
  });
  const requestToTab = vi.fn(
    (tabId: number, service: ServiceName, params?: unknown) => {
      log.push(`${service}:${tabId}`);
      if (service === ServiceName.StartRecord) {
        state.page = { tabId, token: (params as { token: string }).token };
        state.emitOnStart?.();
      }
      if (state.refuse) return Promise.reject(new Error('cannot record here'));
      if (state.startHangs && service === ServiceName.StartRecord)
        return new Promise(() => undefined);
      if (service === ServiceName.StopRecord)
        return (state.stopReply ?? Promise.resolve()).then(() => ({
          endTimestamp: state.now,
        }));
      if (state.startReply)
        return state.startReply.then(() => ({ startTimestamp: state.now }));
      return Promise.resolve({ startTimestamp: state.now });
    },
  );
  const opened: string[] = [];
  /** Those of `opened` that left the current tab in front. */
  const openedBehind: string[] = [];
  const saved: RecorderStatus['state'][] = [];
  const keepalive = {
    started: 0,
    /** Called with the index of the keepalive it ends. */
    cancel: vi.fn((index: number) => void index),
  };
  const badgeCalls: string[] = [];
  const badgeFailure = { set: false };
  const badge = createBadge({
    setBadge: (tabId, { text, color }) => {
      badgeCalls.push(`set:${tabId}:${text}:${color}`);
      if (badgeFailure.set) return Promise.reject(new Error('badge broke'));
      return Promise.resolve();
    },
    clearBadge: (tabId) => {
      badgeCalls.push(`clear:${tabId}`);
      return Promise.resolve();
    },
  });
  const deps: RecorderDeps = {
    onStatus: badge.sync,
    getConnection: () =>
      state.failAccount
        ? Promise.reject(new Error('storage unavailable'))
        : Promise.resolve(
            state.account
              ? { name: 'connected', account: state.account }
              : { name: 'not-connected' },
          ),
    getTabUrl: (tabId) => Promise.resolve(state.tabs[tabId]),
    getSiteMarkers: () => Promise.resolve(state.siteMarkers),
    injectRecorder,
    requestToTab,
    saveStatus: (s) => {
      saved.push(s.state);
      if (state.failSave === s.state)
        return Promise.reject(new Error('storage is full'));
      const hold = state.holdSave;
      if (hold?.state !== s.state) return Promise.resolve();
      state.holdSave = undefined;
      return hold.until;
    },
    getTabTitle: (tabId) =>
      (state.titleReply ?? Promise.resolve()).then(() => state.titles[tabId]),
    getTabStatus: (tabId) => {
      const status = state.tabStatus[tabId] ?? 'complete';
      return (state.statusReply ?? Promise.resolve()).then(() => status);
    },
    openTab: (url, { active }) => {
      opened.push(url);
      if (!active) openedBehind.push(url);
      return Promise.resolve();
    },
    onSessionsChanged: vi.fn(),
    createSink: (target) => {
      sinks.push(target);
      const sink = createSink(target, sinkDeps);
      const add = sink.add;
      sink.add = (e) => {
        added(e);
        add(e);
      };
      return sink;
    },
    keepAlive: () => {
      const index = keepalive.started++;
      return () => keepalive.cancel(index);
    },
    now: () => state.now,
    newToken: () => `token-${++state.tokens}`,
    // A limit runs out only in tests that make the page hang.
    after: (ms) => {
      state.waits.push(ms);
      const expires =
        ms === NAVIGATION_TIMEOUT_MS
          ? state.navigationHangs
          : ms === STOP_TIMEOUT_MS
          ? state.stopHangs
          : state.startHangs;
      if (expires) return Promise.resolve();
      return new Promise<void>((runOut) => state.timers.push({ ms, runOut }));
    },
  };
  const real = createRecorder(deps);
  /**
   * By default the popup asks for the destination it would show for the
   * current account, and events come from the page last asked to record,
   * with the token it was given.
   */
  const recorder = {
    ...real,
    start: (
      request: StartRequest = state.account
        ? { mode: 'cloud', orgId: state.account.orgId }
        : { mode: 'offline' },
    ) => real.start({ ...request, tabId: state.currentTab }),
    add: (
      e: eventWithTime,
      from: { tabId?: number; frameId?: number; token?: string } = {},
    ) =>
      real.add(
        { event: e, token: from.token ?? state.page.token },
        {
          tabId: 'tabId' in from ? from.tabId : state.page.tabId,
          frameId: 'frameId' in from ? from.frameId : 0,
        },
      ),
  };
  // The browser side of the page watch: one port per recorded document.
  const connectListeners: ((port: never) => void)[] = [];
  const updatedListeners: ((
    tabId: number,
    change: { status?: string },
  ) => void)[] = [];
  const removedListeners: ((tabId: number) => void)[] = [];
  watchRecordedPages(
    {
      onConnect: { addListener: (cb) => connectListeners.push(cb as never) },
      onTabUpdated: { addListener: (cb) => updatedListeners.push(cb) },
      onTabRemoved: { addListener: (cb) => removedListeners.push(cb) },
    },
    {
      documentGone: (tabId) => recorder.documentGone(tabId),
      documentLoaded: (tabId) => void recorder.documentLoaded(tabId),
      tabClosed: (tabId) => void recorder.tabClosed(tabId),
    },
  );
  const browser = {
    /** A content script in `tabId` opens its page port. */
    openPage(tabId: number, frameId = 0) {
      const disconnects: (() => void)[] = [];
      const port = {
        name: RECORDED_PAGE_PORT,
        sender: { tab: { id: tabId }, frameId },
        onDisconnect: { addListener: (cb: () => void) => disconnects.push(cb) },
      };
      connectListeners.forEach((cb) => cb(port as never));
      /**
       * The document went away: a navigation or a reload, which starts the
       * tab loading its next document, or the tab closing.
       */
      return ({ nextLoaded = false } = {}) => {
        // The next page's load event can arrive before this port closes.
        state.tabStatus[tabId] = nextLoaded ? 'complete' : 'loading';
        disconnects.forEach((cb) => cb());
      };
    },
    /** `tabId` started loading its next top-frame document. */
    startLoading(tabId: number) {
      state.tabStatus[tabId] = 'loading';
      updatedListeners.forEach((cb) => cb(tabId, { status: 'loading' }));
    },
    /** A hash change or `pushState`: an update without a load status. */
    changeUrl(tabId: number) {
      updatedListeners.forEach((cb) => cb(tabId, {}));
    },
    /** `tabId` finished loading its top-frame document. */
    loadPage(tabId: number) {
      this.startLoading(tabId);
      state.tabStatus[tabId] = 'complete';
      updatedListeners.forEach((cb) => cb(tabId, { status: 'complete' }));
    },
    closeTab(tabId: number) {
      removedListeners.forEach((cb) => cb(tabId));
    },
  };
  /** Let the finish triggered by a browser event run to completion. */
  const settle = () => new Promise((r) => setTimeout(r, 0));
  /** Run out every `ms` limit the recorder started so far. */
  const expire = async (ms: number) => {
    state.timers.filter((t) => t.ms === ms).forEach((t) => t.runOut());
    await settle();
  };
  return {
    openedBehind,
    recorder,
    browser,
    settle,
    expire,
    log,
    injectRecorder,
    state,
    sinks,
    added,
    addSession,
    uploadSession,
    deleteSession,
    onSessionsChanged: deps.onSessionsChanged as ReturnType<typeof vi.fn>,
    opened,
    keepalive,
    requestToTab,
    saved,
    badgeCalls,
    badgeFailure,
  };
}

describe('createRecorder', () => {
  it('injects the recorder into the current tab on start', async () => {
    const { recorder, log, injectRecorder, state } = setup(account);
    state.currentTab = 2;
    state.tabs[2] = 'https://example.org/b';
    await recorder.start();
    expect(injectRecorder).toHaveBeenCalledOnce();
    expect(injectRecorder).toHaveBeenCalledWith(2);
    expect(log).toEqual(['inject:2', `${ServiceName.StartRecord}:2`]);
    expect(recorder.getStatus()).toMatchObject({
      state: 'recording',
      tabId: 2,
    });
  });

  it('gives up a start the page never confirms, and frees the record button', async () => {
    const { recorder, state, requestToTab, sinks, keepalive, settle, expire } =
      setup(account);
    state.startReply = new Promise(() => undefined);
    const starting = recorder.start();
    await settle();
    expect(requestToTab.mock.calls.map((c) => c[1])).toEqual([
      ServiceName.StartRecord,
    ]);
    // The page gets 15 seconds to confirm.
    expect(state.waits).toEqual([15_000]);
    await expire(START_TIMEOUT_MS);
    await starting;
    expect(sinks).toEqual([]);
    expect(keepalive.started).toBe(0);
    expect(recorder.getStatus()).toMatchObject({
      state: 'idle',
      lastError: { name: 'failed', message: START_TIMEOUT_ERROR },
    });
    // the page is told to stop in case it starts late
    expect(
      requestToTab.mock.calls.some((c) => c[1] === ServiceName.StopRecord),
    ).toBe(true);
    state.startReply = undefined;
    await recorder.start();
    expect(recorder.getStatus().state).toBe('recording');
  });

  it('keeps the organization a cloud recording started with in its status', async () => {
    const cloudRun = setup(account);
    await cloudRun.recorder.start();
    expect(cloudRun.recorder.getStatus()).toMatchObject({
      destination: { name: 'organization', orgName: 'Acme' },
    });
    const offlineRun = setup(null);
    await offlineRun.recorder.start();
    expect(offlineRun.recorder.getStatus()).toMatchObject({
      destination: { name: 'stored-only' },
    });
  });

  it('starts nothing and reports the error when the tab cannot be injected', async () => {
    const { recorder, injectRecorder, requestToTab, sinks, keepalive } =
      setup(account);
    injectRecorder.mockRejectedValueOnce(new Error('Cannot access this page'));
    await recorder.start();
    expect(requestToTab).not.toHaveBeenCalled();
    expect(sinks).toEqual([]);
    expect(keepalive.started).toBe(0);
    expect(recorder.getStatus()).toMatchObject({
      state: 'idle',
      lastError: { name: 'failed', message: 'Cannot access this page' },
    });
    // the next start on a page that can be recorded works
    await recorder.start();
    expect(recorder.getStatus().state).toBe('recording');
  });

  it('leaves the recording alone when another tab loads, leaves or closes', async () => {
    const { recorder, added, browser, settle, log, opened } = setup(account);
    browser.openPage(1);
    await recorder.start();
    recorder.add(event(1));
    // tab 2 has its own page port
    const leaveTab2 = browser.openPage(2);
    browser.loadPage(2);
    await recorder.pauseClicked();
    await recorder.resumeClicked();
    recorder.add(event(2));
    // tab 2 navigating or closing is not the recording's business
    leaveTab2();
    browser.closeTab(2);
    await settle();
    expect(log.filter((l) => l.endsWith(':2'))).toEqual([]);
    expect(recorder.getStatus()).toMatchObject({
      state: 'recording',
      tabId: 1,
    });
    expect(added.mock.calls.map((c) => c[0].timestamp)).toEqual([1, 2]);
    expect(opened).toEqual([]);
  });

  it('follows a reload or same-site navigation into the next page', async () => {
    const {
      recorder,
      state,
      browser,
      settle,
      added,
      log,
      opened,
      uploadSession,
      requestToTab,
    } = setup(account);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    recorder.add(event(1));
    navigateAway();
    await settle();
    // Waiting for the next page still reads as recording.
    expect(recorder.getStatus()).toMatchObject({
      state: 'recording',
      tabId: 1,
    });
    state.tabs[1] = 'https://example.com/checkout';
    log.length = 0;
    browser.openPage(1);
    browser.loadPage(1);
    await settle();
    // The next page records under a token of its own, from its own snapshot.
    expect(log).toEqual(['inject:1', `${ServiceName.StartRecord}:1`]);
    expect(state.page).toEqual({ tabId: 1, token: 'token-2' });
    recorder.add(typed(4, 2));
    recorder.add(typed(2, 2));
    expect(recorder.getStatus()).toMatchObject({
      state: 'recording',
      tabId: 1,
    });
    expect(uploadSession).not.toHaveBeenCalled();
    // Stop then stops the page the recording is in now, and uploads one
    // recording with both pages.
    await recorder.stop();
    expect(
      requestToTab.mock.calls.filter((c) => c[1] === ServiceName.StopRecord),
    ).toHaveLength(1);
    expect(added.mock.calls.map((c) => c[0])).toEqual([
      event(1),
      typed(4, 2),
      typed(2, 2),
    ]);
    expect(uploadSession).toHaveBeenCalledOnce();
    expect(opened).toEqual([DASHBOARD_URL]);
  });

  it('waits for the next page to finish loading before recording it', async () => {
    const { recorder, browser, settle, injectRecorder } = setup(null);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    navigateAway();
    browser.startLoading(1);
    await settle();
    expect(injectRecorder).toHaveBeenCalledOnce();
    browser.loadPage(1);
    await settle();
    expect(injectRecorder).toHaveBeenCalledTimes(2);
  });

  it('keeps recording on the next page when the navigation limit runs out later', async () => {
    const { recorder, browser, settle, expire, addSession, badgeCalls } =
      setup(null);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    navigateAway();
    await settle();
    badgeCalls.length = 0;
    browser.openPage(1);
    browser.loadPage(1);
    await settle();
    // The badge is set again on the new page.
    expect(badgeCalls).toEqual([`set:1:REC:${BADGE_COLORS.RECORDING}`]);
    await expire(NAVIGATION_TIMEOUT_MS);
    expect(recorder.getStatus().state).toBe('recording');
    expect(addSession).not.toHaveBeenCalled();
  });

  it('ignores another tab loading or leaving a page', async () => {
    const { recorder, browser, settle, injectRecorder, addSession } =
      setup(null);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    // Another tab leaving a page leaves the recording on its page.
    browser.openPage(2)();
    await settle();
    browser.loadPage(1);
    await settle();
    expect(injectRecorder).toHaveBeenCalledOnce();
    // While the recorded tab loads its next page, another tab's load is not it.
    navigateAway();
    browser.loadPage(2);
    await settle();
    expect(injectRecorder).toHaveBeenCalledOnce();
    browser.openPage(1);
    browser.loadPage(1);
    await settle();
    expect(injectRecorder).toHaveBeenCalledTimes(2);
    expect(recorder.getStatus()).toMatchObject({
      state: 'recording',
      tabId: 1,
    });
    expect(addSession).not.toHaveBeenCalled();
  });

  it('finishes when the next page never answers, and tells it to stop', async () => {
    const {
      recorder,
      state,
      browser,
      settle,
      expire,
      addSession,
      requestToTab,
    } = setup(null);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    recorder.add(event(1));
    navigateAway();
    await settle();
    state.startReply = new Promise(() => undefined); // its script is blocked
    browser.loadPage(1);
    await settle();
    expect(
      requestToTab.mock.calls.filter((c) => c[1] === ServiceName.StartRecord),
    ).toHaveLength(2);
    expect(addSession).not.toHaveBeenCalled();
    await expire(START_TIMEOUT_MS);
    await settle();
    expect(addSession).toHaveBeenCalledOnce();
    expect(
      requestToTab.mock.calls.filter((c) => c[1] === ServiceName.StopRecord),
    ).toHaveLength(1);
    expect(recorder.getStatus().state).toBe('idle');
  });

  it.each([
    ['Stop', (run: ReturnType<typeof setup>) => run.recorder.stop()],
    [
      'the tab closing',
      async (run: ReturnType<typeof setup>) => run.browser.closeTab(1),
    ],
  ])(
    'a next page that confirms after %s is told to stop, once',
    async (_ending, end) => {
      const run = setup(null);
      const { recorder, state, browser, settle, addSession, requestToTab } =
        run;
      const navigateAway = browser.openPage(1);
      await recorder.start();
      navigateAway();
      await settle();
      let confirm = () => undefined as void;
      state.startReply = new Promise<void>((r) => (confirm = r));
      browser.loadPage(1);
      await settle();
      await end(run);
      await settle();
      // Nothing records yet, so the finish asks no page to stop.
      expect(
        requestToTab.mock.calls.filter((c) => c[1] === ServiceName.StopRecord),
      ).toHaveLength(0);
      confirm();
      await settle();
      expect(
        requestToTab.mock.calls.filter((c) => c[1] === ServiceName.StopRecord),
      ).toHaveLength(1);
      expect(addSession).toHaveBeenCalledOnce();
      expect(recorder.getStatus().state).toBe('idle');
    },
  );

  it('a resume whose page leaves as it confirms follows the tab', async () => {
    const { recorder, state, browser, settle, injectRecorder } = setup(null);
    const first = browser.openPage(1);
    await recorder.start();
    await recorder.pauseClicked();
    let confirm = () => undefined as void;
    state.startReply = new Promise<void>((r) => (confirm = r));
    const resuming = recorder.resumeClicked();
    await settle();
    first(); // the port closes before the confirmation arrives
    confirm();
    await resuming;
    state.startReply = undefined;
    browser.openPage(1);
    browser.loadPage(1);
    await settle();
    // start, resume, and the next page
    expect(injectRecorder).toHaveBeenCalledTimes(3);
    expect(recorder.getStatus().state).toBe('recording');
  });

  it('a page that leaves before the resume asks one does not restart the next', async () => {
    const { recorder, state, browser, settle, injectRecorder } = setup(null);
    const first = browser.openPage(1);
    await recorder.start();
    await recorder.pauseClicked();
    let injected = () => undefined as void;
    state.injectReply = new Promise<void>((r) => (injected = r));
    const resuming = recorder.resumeClicked();
    await settle();
    first({ nextLoaded: true }); // the injection lands in the next page
    injected();
    await resuming;
    await settle();
    expect(injectRecorder).toHaveBeenCalledTimes(2);
    expect(recorder.getStatus().state).toBe('recording');
  });

  it('records a next page whose load arrived before the old page closed', async () => {
    const { recorder, browser, settle, injectRecorder } = setup(null);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    browser.openPage(1);
    navigateAway({ nextLoaded: true });
    await settle();
    expect(injectRecorder).toHaveBeenCalledTimes(2);
    expect(recorder.getStatus().state).toBe('recording');
  });

  it('a load found after Stop records nothing', async () => {
    const { recorder, state, browser, settle, injectRecorder, addSession } =
      setup(null);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    let answerStatus = () => undefined as void;
    state.statusReply = new Promise<void>((r) => (answerStatus = r));
    browser.openPage(1);
    navigateAway({ nextLoaded: true });
    await recorder.stop();
    answerStatus();
    await settle();
    expect(injectRecorder).toHaveBeenCalledOnce();
    expect(addSession).toHaveBeenCalledOnce();
    expect(recorder.getStatus().state).toBe('idle');
  });

  it('Stop while it waits keeps the recording from following the tab', async () => {
    const {
      recorder,
      state,
      browser,
      settle,
      injectRecorder,
      addSession,
      requestToTab,
    } = setup(null);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    let answerTitle = () => undefined as void;
    state.titleReply = new Promise<void>((r) => (answerTitle = r));
    const stopping = recorder.stop(); // stops the page, then waits for the title
    await settle();
    navigateAway();
    browser.openPage(1);
    browser.loadPage(1);
    await settle();
    answerTitle();
    await stopping;
    expect(injectRecorder).toHaveBeenCalledOnce();
    expect(
      requestToTab.mock.calls.filter((c) => c[1] === ServiceName.StopRecord),
    ).toHaveLength(1);
    expect(addSession).toHaveBeenCalledOnce();
    expect(recorder.getStatus().state).toBe('idle');
  });

  it('a resume injected after its page left records the next page once', async () => {
    const { recorder, state, browser, settle, injectRecorder } = setup(null);
    const first = browser.openPage(1);
    await recorder.start();
    await recorder.pauseClicked();
    let saved = () => undefined as void;
    state.holdSave = {
      state: 'paused',
      until: new Promise<void>((r) => (saved = r)),
    };
    const resuming = recorder.resumeClicked(); // waits for its status to save
    first();
    browser.openPage(1);
    browser.loadPage(1);
    saved();
    await resuming;
    await settle();
    // start, and the resume into the page the tab has now
    expect(injectRecorder).toHaveBeenCalledTimes(2);
    expect(recorder.getStatus().state).toBe('recording');
  });

  it('records a next page that loaded while a resume waited for its reply', async () => {
    const { recorder, state, browser, settle, injectRecorder } = setup(null);
    const first = browser.openPage(1);
    await recorder.start();
    await recorder.pauseClicked();
    let confirm = () => undefined as void;
    state.startReply = new Promise<void>((r) => (confirm = r));
    const resuming = recorder.resumeClicked();
    await settle();
    first();
    browser.openPage(1);
    browser.loadPage(1); // ignored while the resume waits
    await settle();
    state.startReply = undefined;
    confirm();
    await resuming;
    await settle();
    // start, resume, and the next page, with no second load event
    expect(injectRecorder).toHaveBeenCalledTimes(3);
    expect(recorder.getStatus().state).toBe('recording');
  });

  it('Stop tells a next page that confirms while Stop runs to stop', async () => {
    const { recorder, state, browser, settle, addSession, requestToTab } =
      setup(null);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    navigateAway();
    await settle();
    let confirm = () => undefined as void;
    state.startReply = new Promise<void>((r) => (confirm = r));
    browser.loadPage(1);
    await settle();
    let stored = () => undefined as void;
    addSession.mockReturnValueOnce(new Promise<void>((r) => (stored = r)));
    const stopping = recorder.stop();
    await settle();
    confirm(); // the next page records while Stop is still storing
    await settle();
    const stops = () =>
      requestToTab.mock.calls.filter((c) => c[1] === ServiceName.StopRecord);
    expect(recorder.getStatus().state).toBe('recording');
    expect(stops()).toHaveLength(1);
    stored();
    await stopping;
    await settle();
    expect(stops()).toHaveLength(1);
    expect(addSession).toHaveBeenCalledOnce();
    expect(recorder.getStatus().state).toBe('idle');
  });

  it('sets the paused badge again when the paused tab loads a page', async () => {
    const { recorder, browser, settle, badgeCalls } = setup(null);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    await recorder.pauseClicked();
    navigateAway();
    badgeCalls.length = 0;
    browser.openPage(1);
    browser.loadPage(1);
    await settle();
    expect(badgeCalls).toEqual([`set:1:||:${BADGE_COLORS.PAUSED}`]);
  });

  it('pauses at once while the next page loads, and records nothing until resumed', async () => {
    const { recorder, state, browser, settle, injectRecorder } = setup(null);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    navigateAway();
    await settle();
    state.now = 5000;
    await recorder.pauseClicked();
    expect(recorder.getStatus()).toMatchObject({
      state: 'paused',
      pausedTimestamp: 5000,
    });
    browser.openPage(1);
    browser.loadPage(1);
    await settle();
    expect(injectRecorder).toHaveBeenCalledOnce();
    await recorder.resumeClicked();
    expect(injectRecorder).toHaveBeenCalledTimes(2);
    expect(recorder.getStatus().state).toBe('recording');
  });

  it('a next page that confirms after a pause is told to stop', async () => {
    const { recorder, state, browser, settle, requestToTab } = setup(null);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    navigateAway();
    await settle();
    let confirm = () => undefined as void;
    state.startReply = new Promise<void>((r) => (confirm = r));
    browser.loadPage(1);
    await settle();
    await recorder.pauseClicked();
    confirm();
    await settle();
    expect(
      requestToTab.mock.calls.filter((c) => c[1] === ServiceName.StopRecord),
    ).toHaveLength(1);
    expect(recorder.getStatus().state).toBe('paused');
  });

  it('waits for the next load when a navigation interrupts the injection', async () => {
    const { recorder, state, browser, settle, injectRecorder, addSession } =
      setup(null);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    navigateAway();
    state.navigateDuringInject = true;
    browser.loadPage(1);
    await settle();
    expect(recorder.getStatus().state).toBe('recording');
    state.navigateDuringInject = false;
    browser.openPage(1);
    browser.loadPage(1);
    await settle();
    expect(injectRecorder).toHaveBeenCalledTimes(3);
    expect(recorder.getStatus().state).toBe('recording');
    expect(addSession).not.toHaveBeenCalled();
  });

  it('records the page a fast redirect ends on, and a refused one only ends it', async () => {
    const { recorder, state, browser, settle, injectRecorder, addSession } =
      setup(null);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    navigateAway();
    let interrupt = () => undefined as void;
    state.injectReply = new Promise<void>((_, reject) => {
      interrupt = () => reject(new Error('Frame with ID 0 was removed.'));
    });
    browser.loadPage(1);
    await settle();
    browser.loadPage(1); // the redirect's target, already complete
    state.injectReply = undefined;
    interrupt();
    await settle();
    expect(injectRecorder).toHaveBeenCalledTimes(3);
    expect(recorder.getStatus().state).toBe('recording');
    expect(addSession).not.toHaveBeenCalled();

    browser.openPage(1)();
    state.refuseNextPage = true;
    browser.loadPage(1);
    await settle();
    expect(addSession).toHaveBeenCalledOnce();
  });

  it('does not resume on another site the popup was opened on', async () => {
    const { recorder, state, browser, settle, injectRecorder, addSession } =
      setup(null);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    await recorder.pauseClicked();
    navigateAway();
    // Opening the popup there grants access to the other site.
    state.tabs[1] = 'https://other.example/';
    browser.openPage(1);
    browser.loadPage(1);
    await settle();
    await recorder.resumeClicked();
    expect(recorder.getStatus()).toMatchObject({
      state: 'paused',
      lastError: { name: 'failed', message: OTHER_SITE_ERROR },
    });
    expect(injectRecorder).toHaveBeenCalledOnce();
    expect(addSession).not.toHaveBeenCalled();
  });

  it('finishes when the next page is on another site, without injecting', async () => {
    const { recorder, state, browser, settle, injectRecorder, addSession } =
      setup(null);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    recorder.add(event(1));
    navigateAway();
    state.tabs[1] = 'https://other.example/';
    browser.loadPage(1);
    await settle();
    expect(injectRecorder).toHaveBeenCalledOnce();
    expect(addSession).toHaveBeenCalledOnce();
    expect(recorder.getStatus().state).toBe('idle');
  });

  it('a next page that confirms after a pause and a resume leaves the resumed page recording', async () => {
    const { recorder, state, browser, settle, requestToTab } = setup(null);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    navigateAway();
    await settle();
    let confirm = () => undefined as void;
    state.startReply = new Promise<void>((r) => (confirm = r));
    browser.openPage(1);
    browser.loadPage(1);
    await settle();
    await recorder.pauseClicked();
    state.startReply = undefined;
    await recorder.resumeClicked();
    expect(recorder.getStatus().state).toBe('recording');
    confirm(); // the next page's late answer
    await settle();
    expect(
      requestToTab.mock.calls.filter((c) => c[1] === ServiceName.StopRecord),
    ).toHaveLength(0);
    expect(recorder.getStatus().state).toBe('recording');
  });

  it('a resume the page never confirms stays paused and can be resumed again', async () => {
    const { recorder, state, requestToTab, settle, expire } = setup(null);
    await recorder.start();
    await recorder.pauseClicked();
    state.startReply = new Promise(() => undefined); // its script is blocked
    const resuming = recorder.resumeClicked();
    await settle();
    expect(
      requestToTab.mock.calls.filter((c) => c[1] === ServiceName.StartRecord),
    ).toHaveLength(2);
    await expire(START_TIMEOUT_MS);
    await resuming;
    expect(recorder.getStatus()).toMatchObject({
      state: 'paused',
      lastError: { name: 'failed', message: START_TIMEOUT_ERROR },
    });
    expect(
      requestToTab.mock.calls.filter((c) => c[1] === ServiceName.StopRecord),
    ).toHaveLength(2); // the pause's, and the unconfirmed resume's
    state.startReply = undefined;
    await recorder.resumeClicked();
    expect(recorder.getStatus().state).toBe('recording');
  });

  it('Stop saves the recording when the page never answers', async () => {
    const { recorder, state, addSession } = setup(null);
    await recorder.start();
    recorder.add(event(1));
    state.stopReply = new Promise(() => undefined);
    state.stopHangs = true;
    await recorder.stop();
    expect(state.waits).toContain(STOP_TIMEOUT_MS);
    expect(addSession).toHaveBeenCalledOnce();
    expect(recorder.getStatus().state).toBe('idle');
  });

  it('stores the recording even when its status cannot be saved', async () => {
    const { recorder, state, addSession, opened } = setup(null);
    await recorder.start();
    recorder.add(event(1));
    state.failSave = 'idle';
    await recorder.stop();
    expect(addSession).toHaveBeenCalledOnce();
    expect(opened).toEqual([SESSION_URL]);
  });

  it('keeps nothing a page sends while paused', async () => {
    const { recorder, addSession } = setup(null);
    await recorder.start();
    recorder.add(event(1));
    await recorder.pauseClicked();
    // A page restored from the back/forward cache, still recording.
    recorder.add(event(2));
    await recorder.stop();
    const [, events] = addSession.mock.calls[0] as unknown as [
      unknown,
      eventWithTime[],
    ];
    expect(events).toEqual([event(1)]);
  });

  it('a resume that confirms after Stop is stopped while a newer start has not asked the page yet', async () => {
    const { recorder, state, settle, requestToTab } = setup(null);
    await recorder.start();
    await recorder.pauseClicked();
    let confirm = () => undefined as void;
    state.startReply = new Promise<void>((r) => (confirm = r));
    const resuming = recorder.resumeClicked();
    await settle();
    await recorder.stop();
    // The next start waits for the tab's title, and is refused afterwards.
    let answerTitle = () => undefined as void;
    state.titleReply = new Promise<void>((r) => (answerTitle = r));
    const starting = recorder.start({ mode: 'cloud', orgId: 'org_gone' });
    await settle();
    confirm();
    await resuming;
    await settle();
    answerTitle();
    await starting;
    expect(
      requestToTab.mock.calls.filter((c) => c[1] === ServiceName.StopRecord),
    ).toHaveLength(2); // the pause's, and the late resume's
    expect(recorder.getStatus().state).toBe('idle');
  });

  it('resumes even when clearing the last error cannot be saved', async () => {
    const { recorder, state } = setup(null);
    await recorder.start();
    await recorder.pauseClicked();
    state.failSave = 'paused';
    await recorder.resumeClicked();
    state.failSave = undefined;
    expect(recorder.getStatus().state).toBe('recording');
  });

  it('an injection that finishes after the start gave up asks the page nothing', async () => {
    const { recorder, state, settle, requestToTab } = setup(null);
    let injected = () => undefined as void;
    state.injectReply = new Promise<void>((r) => (injected = r));
    state.startHangs = true; // the limit runs out first
    await recorder.start();
    expect(recorder.getStatus().state).toBe('idle');
    injected();
    await settle();
    expect(requestToTab).not.toHaveBeenCalled();
  });

  it('gives up a start whose injection never finishes, and asks the page nothing', async () => {
    const { recorder, state, requestToTab } = setup(null);
    state.injectHangs = true;
    state.startHangs = true;
    await recorder.start();
    expect(recorder.getStatus()).toEqual({
      state: 'idle',
      lastError: { name: 'failed', message: START_TIMEOUT_ERROR },
    });
    expect(requestToTab).not.toHaveBeenCalled();
  });

  it('tells each page the recording’s site, and pauses when the page says it moved', async () => {
    const { recorder, requestToTab } = setup(null);
    await recorder.start();
    await recorder.pauseClicked();
    // The content script refuses a start on a page of another site.
    requestToTab.mockImplementationOnce(() =>
      Promise.reject(new Error(OTHER_SITE_ERROR)),
    );
    await recorder.resumeClicked();
    const starts = requestToTab.mock.calls.filter(
      (c) => c[1] === ServiceName.StartRecord,
    );
    expect(starts.map((c) => (c[2] as { origin?: string }).origin)).toEqual([
      'https://example.com',
      'https://example.com',
    ]);
    expect(recorder.getStatus()).toMatchObject({
      state: 'paused',
      lastError: { name: 'failed', message: OTHER_SITE_ERROR },
    });
  });

  it('a next page given up while its injection runs is never asked to record', async () => {
    const { recorder, state, browser, settle, requestToTab } = setup(null);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    navigateAway();
    await settle();
    let injected = () => undefined as void;
    state.injectReply = new Promise<void>((r) => (injected = r));
    let answerStatus = () => undefined as void;
    state.statusReply = new Promise<void>((r) => (answerStatus = r));
    state.startHangs = true; // the start limit runs out first
    browser.loadPage(1);
    await settle();
    injected(); // finishes while the recorder checks the tab's status
    await settle();
    answerStatus();
    await settle();
    expect(
      requestToTab.mock.calls.filter((c) => c[1] === ServiceName.StartRecord),
    ).toHaveLength(1); // only the first page's
  });

  it('pauses at the click when the page never answers', async () => {
    const { recorder, state } = setup(null);
    await recorder.start();
    state.stopReply = new Promise(() => undefined);
    state.stopHangs = true;
    state.now = 4000;
    await recorder.pauseClicked();
    expect(recorder.getStatus()).toMatchObject({
      state: 'paused',
      pausedTimestamp: 4000,
    });
  });

  it('keeps a resumed page’s first events only once it confirms', async () => {
    const { recorder, state, added, addSession, settle, expire } = setup(null);
    await recorder.start();
    state.now = 2000;
    recorder.add(event(2000));
    await recorder.pauseClicked();
    state.now = 5000; // paused for three seconds
    // The resume the page never confirms sends its snapshot first.
    state.startReply = new Promise(() => undefined);
    const unconfirmed = vi.fn(() => recorder.add(typed(2, 5000)));
    state.emitOnStart = unconfirmed;
    const resuming = recorder.resumeClicked();
    await settle();
    expect(unconfirmed).toHaveBeenCalledOnce();
    await expire(START_TIMEOUT_MS);
    await resuming;
    expect(added).toHaveBeenCalledTimes(1);
    state.startReply = undefined;
    state.now = 6000;
    state.emitOnStart = () => recorder.add(typed(2, 6000));
    await recorder.resumeClicked();
    await recorder.stop();
    const [, events] = addSession.mock.calls[0] as unknown as [
      unknown,
      eventWithTime[],
    ];
    // The first event moves up by the pause; the confirmed page's snapshot
    // keeps its own time, and the unconfirmed one is gone.
    expect(events).toEqual([event(6000), typed(2, 6000)]);
  });

  it('the pause lasts until the page records again, not until the click', async () => {
    const { recorder, state, settle } = setup(null);
    await recorder.start(); // at 1000
    state.now = 3000;
    await recorder.pauseClicked();
    state.now = 5000;
    let injected = () => undefined as void;
    state.injectReply = new Promise<void>((r) => (injected = r));
    const resuming = recorder.resumeClicked();
    await settle();
    state.now = 11_000; // the page took six seconds to load
    state.emitOnStart = () => {
      recorder.add(event(11_000));
      state.now = 11_500;
    };
    injected();
    await resuming;
    // two seconds were recorded before the pause
    expect(recorder.getStatus()).toMatchObject({ startTimestamp: 9000 });
  });

  it('names a recording stopped while paused after its first page', async () => {
    const { recorder, state, addSession } = setup(null);
    await recorder.start();
    await recorder.pauseClicked();
    // The tab shows another site by now.
    state.titles[1] = 'Another site';
    await recorder.stop();
    const [session] = addSession.mock.calls[0] as unknown as [{ name: string }];
    expect(session.name).toBe('Page title');
  });

  it('finishes like Stop when the browser refuses the next page (cloud)', async () => {
    const {
      recorder,
      state,
      added,
      uploadSession,
      browser,
      settle,
      opened,
      keepalive,
      requestToTab,
    } = setup(account);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    recorder.add(event(1));
    // Another site, or any navigation in Firefox, ends activeTab access.
    state.refuseNextPage = true;
    navigateAway();
    browser.loadPage(1);
    await settle();
    expect(added).toHaveBeenCalledOnce();
    expect(uploadSession).toHaveBeenCalledWith('sess-1', account);
    expect(opened).toEqual([DASHBOARD_URL]);
    expect(keepalive.cancel).toHaveBeenCalledOnce();
    expect(recorder.getStatus()).toMatchObject({
      state: 'idle',
      lastError: { name: 'none' },
    });
    // the old document is gone and the new one has no recorder to ask
    expect(
      requestToTab.mock.calls.filter((c) => c[1] === ServiceName.StopRecord),
    ).toHaveLength(0);
  });

  it('finishes like Stop when the browser refuses the next page (offline)', async () => {
    const { recorder, state, browser, settle, opened, addSession, keepalive } =
      setup(null);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    recorder.add(event(1));
    state.refuseNextPage = true;
    navigateAway();
    browser.loadPage(1);
    await settle();
    expect(addSession).toHaveBeenCalledOnce();
    const [session, events] = addSession.mock.calls[0] as unknown as [
      { name: string },
      eventWithTime[],
    ];
    expect(session.name).toBe('Page title');
    expect(events).toEqual([event(1)]);
    expect(opened).toEqual([SESSION_URL]);
    expect(keepalive.cancel).toHaveBeenCalledOnce();
  });

  it('finishes when the next page does not load in time', async () => {
    const { recorder, state, browser, settle, addSession, opened } =
      setup(null);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    recorder.add(event(1));
    state.navigationHangs = true;
    navigateAway();
    await settle();
    expect(state.waits).toContain(NAVIGATION_TIMEOUT_MS);
    expect(addSession).toHaveBeenCalledOnce();
    expect(opened).toEqual([SESSION_URL]);
    expect(recorder.getStatus().state).toBe('idle');
  });

  it('Stop while the next page loads finishes without asking any page', async () => {
    const {
      recorder,
      browser,
      settle,
      addSession,
      injectRecorder,
      requestToTab,
    } = setup(null);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    recorder.add(event(1));
    navigateAway();
    await settle();
    await recorder.stop();
    browser.loadPage(1); // too late: the recording is finished
    await settle();
    expect(addSession).toHaveBeenCalledOnce();
    expect(injectRecorder).toHaveBeenCalledOnce();
    expect(
      requestToTab.mock.calls.filter((c) => c[1] === ServiceName.StopRecord),
    ).toHaveLength(0);
    expect(recorder.getStatus().state).toBe('idle');
  });

  it('a page that goes away while it is being recorded waits for the next one', async () => {
    const {
      recorder,
      state,
      browser,
      settle,
      added,
      uploadSession,
      injectRecorder,
      requestToTab,
    } = setup(account);
    const first = browser.openPage(1);
    await recorder.start();
    first();
    await settle();
    // A redirect: the page that loaded goes away before it confirms.
    let confirm = () => undefined as void;
    state.startReply = new Promise<void>((r) => (confirm = r));
    const redirected = browser.openPage(1);
    browser.loadPage(1);
    await settle();
    redirected();
    confirm();
    await settle();
    expect(recorder.getStatus()).toMatchObject({ state: 'recording' });
    state.startReply = undefined;
    browser.openPage(1);
    browser.loadPage(1);
    await settle();
    // The page that stayed is the one recorded: start, redirect, final page.
    expect(injectRecorder).toHaveBeenCalledTimes(3);
    // The tab's newer page replaced the redirect's, so nothing is stopped.
    expect(
      requestToTab.mock.calls.filter((c) => c[1] === ServiceName.StopRecord),
    ).toHaveLength(0);
    recorder.add(event(3));
    expect(added.mock.calls.map((c) => c[0])).toEqual([event(3)]);
    expect(recorder.getStatus()).toMatchObject({ state: 'recording' });
    expect(uploadSession).not.toHaveBeenCalled();
  });

  it('keeps a paused recording paused across a navigation, and resumes on the next page', async () => {
    const { recorder, browser, settle, addSession, log } = setup(null);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    await recorder.pauseClicked();
    navigateAway();
    browser.openPage(1);
    browser.loadPage(1);
    await settle();
    expect(recorder.getStatus().state).toBe('paused');
    expect(addSession).not.toHaveBeenCalled();
    log.length = 0;
    await recorder.resumeClicked();
    expect(log).toEqual(['inject:1', `${ServiceName.StartRecord}:1`]);
    expect(recorder.getStatus().state).toBe('recording');
  });

  it('finishes a recording waiting for its next page when the tab closes', async () => {
    const { recorder, browser, settle, addSession, opened } = setup(null);
    const navigateAway = browser.openPage(1);
    await recorder.start();
    navigateAway();
    await settle();
    browser.closeTab(1);
    await settle();
    expect(addSession).toHaveBeenCalledOnce();
    expect(opened).toEqual([SESSION_URL]);
    expect(recorder.getStatus().state).toBe('idle');
  });

  it('finishes like Stop when the recorded tab closes', async () => {
    const {
      recorder,
      added,
      uploadSession,
      browser,
      settle,
      opened,
      keepalive,
    } = setup(account);
    const pageGone = browser.openPage(1);
    await recorder.start();
    recorder.add(event(1));
    // closing a tab removes it and also drops its page port
    browser.closeTab(1);
    pageGone();
    await settle();
    expect(added).toHaveBeenCalledOnce();
    expect(uploadSession).toHaveBeenCalledOnce();
    expect(uploadSession).toHaveBeenCalledWith('sess-1', account);
    expect(opened).toEqual([DASHBOARD_URL]);
    expect(keepalive.cancel).toHaveBeenCalledOnce();
    expect(recorder.getStatus().state).toBe('idle');
  });

  it('finishes a paused recording when the recorded tab closes', async () => {
    const { recorder, browser, settle, opened, addSession } = setup(null);
    browser.openPage(1);
    await recorder.start();
    recorder.add(event(1));
    await recorder.pauseClicked();
    browser.closeTab(1);
    await settle();
    expect(addSession).toHaveBeenCalledOnce();
    expect(opened).toEqual([SESSION_URL]);
  });

  it('ignores same-document navigation', async () => {
    const {
      recorder,
      state,
      added,
      uploadSession,
      browser,
      settle,
      opened,
      injectRecorder,
      requestToTab,
    } = setup(account);
    // a hash change or pushState keeps the document, so its port stays open
    browser.openPage(1);
    await recorder.start();
    recorder.add(event(1));
    state.tabs[1] = 'https://example.com/a#section';
    state.titles[1] = 'Another title';
    browser.changeUrl(1);
    // a subframe of the recorded tab navigating drops only that frame's port
    browser.openPage(1, 3)();
    await settle();
    recorder.add(event(2));
    expect(recorder.getStatus()).toMatchObject({
      state: 'recording',
      tabId: 1,
    });
    expect(opened).toEqual([]);
    expect(uploadSession).not.toHaveBeenCalled();
    expect(added.mock.calls.map((c) => c[0].timestamp)).toEqual([1, 2]);
    expect(injectRecorder).toHaveBeenCalledTimes(1);
    expect(requestToTab).toHaveBeenCalledTimes(1);
  });

  it('finishes once when the recorded tab closes while Stop is running', async () => {
    const {
      recorder,
      state,
      uploadSession,
      browser,
      settle,
      opened,
      addSession,
    } = setup(null);
    let answerStop = () => undefined as void;
    state.stopReply = new Promise<void>((r) => (answerStop = r));
    browser.openPage(1);
    await recorder.start();
    recorder.add(event(1));
    const stopping = recorder.stop();
    browser.closeTab(1);
    await settle();
    answerStop();
    await stopping;
    await settle();
    expect(addSession).toHaveBeenCalledOnce();
    expect(opened).toHaveLength(1);
    expect(uploadSession).not.toHaveBeenCalled();
    expect(recorder.getStatus().state).toBe('idle');
  });

  it('a Stop that a tab close overlaps delivers the recording, and the next one starts clean', async () => {
    const { recorder, state, added, uploadSession, browser, settle } =
      setup(account);
    let answerStop = () => undefined as void;
    state.stopReply = new Promise<void>((r) => (answerStop = r));
    browser.openPage(1);
    await recorder.start();
    recorder.add(event(1));
    const stopping = recorder.stop(); // waits for the tab to answer StopRecord
    browser.closeTab(1); // Stop took the recording, so this finishes nothing
    await settle();
    expect(uploadSession).not.toHaveBeenCalled();
    // The page's last event before it answers Stop is kept.
    recorder.add(event(2));
    answerStop();
    await stopping;
    expect(uploadSession).toHaveBeenCalledOnce();
    state.stopReply = undefined;
    browser.openPage(1);
    await recorder.start();
    recorder.add(event(3));
    expect(recorder.getStatus()).toMatchObject({
      state: 'recording',
      tabId: 1,
    });
    expect(uploadSession).toHaveBeenCalledOnce();
    expect(added.mock.calls.map((c) => c[0].timestamp)).toEqual([1, 2, 3]);
  });

  it('ignores a pause reply that arrives after the recorded tab closed', async () => {
    const { recorder, state, browser, settle, saved } = setup(account);
    let answerStop = () => undefined as void;
    state.stopReply = new Promise<void>((r) => (answerStop = r));
    browser.openPage(1);
    await recorder.start();
    const pausing = recorder.pauseClicked(); // waits for the tab to answer StopRecord
    browser.closeTab(1); // finishes the recording meanwhile
    await settle();
    answerStop();
    await pausing;
    expect(recorder.getStatus()).toMatchObject({
      state: 'idle',
      lastError: { name: 'none' },
    });
    expect(saved[saved.length - 1]).toBe('idle');
  });

  it('finishes a start whose page went away before the tab confirmed', async () => {
    const {
      recorder,
      state,
      browser,
      added,
      uploadSession,
      opened,
      keepalive,
      settle,
    } = setup(account);
    const navigateAway = browser.openPage(1);
    state.emitOnStart = () => {
      recorder.add(typed(4, 10));
      navigateAway();
    };
    await recorder.start();
    await settle();
    expect(added.mock.calls.map((c) => c[0])).toEqual([typed(4, 10)]);
    expect(uploadSession).toHaveBeenCalledWith('sess-1', account);
    expect(opened).toEqual([DASHBOARD_URL]);
    expect(keepalive.cancel).toHaveBeenCalledOnce();
    expect(recorder.getStatus().state).toBe('idle');
  });

  it('closes the pause gap in a cloud recording too', async () => {
    const { recorder, state, addSession } = setup(account);
    await recorder.start();
    const first = event(100);
    recorder.add(first);
    state.now = 5000;
    await recorder.pauseClicked(); // paused at 5000
    state.now = 8000; // 3000ms paused
    await recorder.resumeClicked();
    await recorder.stop();
    expect(addSession.mock.calls[0][1].map((e) => e.timestamp)).toEqual([
      100 + 3000,
    ]);
  });

  it('keeps the offline pause timestamp shift', async () => {
    const { recorder, state, addSession } = setup(null);
    await recorder.start();
    const first = event(100);
    recorder.add(first);
    state.now = 5000;
    await recorder.pauseClicked(); // paused at 5000
    state.now = 8000;
    await recorder.resumeClicked();
    expect(first.timestamp).toBe(100 + 3000);
    await recorder.stop();
    expect(addSession).toHaveBeenCalledOnce();
  });

  it('uploads to the account it started with when the account changes mid-recording', async () => {
    const { recorder, state, uploadSession } = setup(account);
    await recorder.start();
    state.account = { ...account, publicKey: 'pk_other' };
    await recorder.pauseClicked();
    await recorder.resumeClicked();
    recorder.add(event(1));
    await recorder.stop();
    expect(uploadSession).toHaveBeenCalledWith('sess-1', account);
  });

  it('makes no sink and records the error when the tab refuses', async () => {
    const { recorder, state, sinks } = setup(account);
    state.refuse = true;
    await recorder.start();
    expect(sinks).toEqual([]);
    expect(recorder.getStatus()).toMatchObject({
      state: 'idle',
      lastError: { name: 'failed', message: 'cannot record here' },
    });
  });

  it('ignores a second start while the first is starting', async () => {
    const { recorder, requestToTab, sinks, keepalive, saved } = setup(account);
    const first = recorder.start();
    expect(recorder.getStatus().state).toBe('starting');
    const second = recorder.start();
    await Promise.all([first, second]);
    expect(
      requestToTab.mock.calls.filter((c) => c[1] === ServiceName.StartRecord),
    ).toHaveLength(1);
    expect(sinks).toHaveLength(1);
    expect(keepalive.started).toBe(1);
    expect(saved).toContain('starting');
    expect(recorder.getStatus().state).toBe('recording');
    await recorder.stop();
    expect(keepalive.cancel).toHaveBeenCalledOnce();
  });

  it('returns to IDLE from STARTING when the tab refuses', async () => {
    const { recorder, state, saved } = setup(account);
    state.refuse = true;
    const starting = recorder.start();
    expect(recorder.getStatus().state).toBe('starting');
    await starting;
    expect(recorder.getStatus()).toMatchObject({
      state: 'idle',
      lastError: { name: 'failed', message: 'cannot record here' },
    });
    expect(saved[saved.length - 1]).toBe('idle');
    // a later start is accepted again
    state.refuse = false;
    await recorder.start();
    expect(recorder.getStatus().state).toBe('recording');
  });

  it('stores a cloud recording, uploads it and opens it in the dashboard', async () => {
    const {
      recorder,
      addSession,
      uploadSession,
      deleteSession,
      opened,
      onSessionsChanged,
    } = setup(account);
    await recorder.start();
    recorder.add(event(1));
    await recorder.stop();
    expect(addSession.mock.calls[0][1]).toEqual([event(1)]);
    expect(uploadSession).toHaveBeenCalledWith('sess-1', account);
    expect(deleteSession).toHaveBeenCalledWith('sess-1');
    // Open session lists drop the local copy the upload replaced.
    expect(onSessionsChanged).toHaveBeenCalledWith({ name: 'removed' });
    expect(opened).toEqual([DASHBOARD_URL]);
    expect(recorder.getStatus()).toEqual({
      state: 'idle',
      lastError: { name: 'none' },
    });
  });

  it('keeps a cloud recording that did not upload in Offline sessions and says so', async () => {
    const {
      recorder,
      uploadSession,
      deleteSession,
      opened,
      onSessionsChanged,
    } = setup(account);
    uploadSession.mockResolvedValueOnce({
      name: 'share-failed',
      errorMessage: 'Could not reach rrweb: Failed to fetch',
    });
    await recorder.start();
    recorder.add(event(1));
    await recorder.stop();
    expect(deleteSession).not.toHaveBeenCalled();
    expect(opened).toEqual([SESSION_URL]);
    expect(onSessionsChanged).toHaveBeenCalledWith({
      name: 'saved',
      session: expect.objectContaining({ id: 'sess-1', name: 'Page title' }),
    });
    expect(recorder.getStatus()).toMatchObject({
      state: 'idle',
      lastError: {
        name: 'upload-failed',
        sessionId: 'sess-1',
        message: uploadFailedMessage('Could not reach rrweb: Failed to fetch'),
      },
    });
  });

  it('records offline when the popup asked for offline, even with an account stored', async () => {
    const { recorder, uploadSession, addSession } = setup(account);
    await recorder.start({ mode: 'offline' });
    recorder.add(event(1));
    await recorder.stop();
    expect(uploadSession).not.toHaveBeenCalled();
    expect(addSession).toHaveBeenCalledOnce();
  });

  it('refuses a cloud start for an organization that is no longer stored', async () => {
    const { recorder, injectRecorder, sinks } = setup(account);
    await recorder.start({ mode: 'cloud', orgId: 'org_2' });
    expect(injectRecorder).not.toHaveBeenCalled();
    expect(sinks).toEqual([]);
    expect(recorder.getStatus()).toMatchObject({
      state: 'idle',
      lastError: { name: 'failed', message: ACCOUNT_CHANGED_ERROR },
    });

    // A start for the organization that is stored records.
    await recorder.start({ mode: 'cloud', orgId: 'org_1' });
    expect(recorder.getStatus()).toMatchObject({
      state: 'recording',
      destination: { name: 'organization', orgName: 'Acme' },
    });
  });

  it('accepts events only from the recorded tab, top frame and recording', async () => {
    const { recorder, added, state } = setup(account);
    await recorder.start();
    const token = state.page.token;
    recorder.add(event(1)); // the recorded page
    recorder.add(event(2), { tabId: 2 }); // another tab
    recorder.add(event(3), { frameId: 5 }); // a frame inside the recorded tab
    recorder.add(event(4), { token: 'other-recording' });
    recorder.add(event(5), { tabId: undefined }); // not sent from a tab
    recorder.add(event(6), { token });
    expect(added.mock.calls.map((c) => c[0].timestamp)).toEqual([1, 6]);
  });

  it("drops a late event from the previous recording's page", async () => {
    const { recorder, added, state } = setup(account);
    await recorder.start();
    const firstToken = state.page.token;
    await recorder.stop();
    added.mockClear();
    await recorder.start(); // same tab, new recording
    expect(state.page.token).not.toBe(firstToken);
    recorder.add(event(1), { token: firstToken });
    recorder.add(event(2));
    expect(added.mock.calls.map((c) => c[0].timestamp)).toEqual([2]);
  });

  it('keeps the starting organization through a pause and resume', async () => {
    const { recorder } = setup(account);
    await recorder.start();
    await recorder.pauseClicked();
    await recorder.resumeClicked();
    expect(recorder.getStatus()).toMatchObject({
      state: 'recording',
      destination: { name: 'organization', orgName: 'Acme' },
    });
  });

  it('records with the marker choice made when it started, through a resume', async () => {
    const { recorder, state, requestToTab } = setup(null);
    state.siteMarkers = 'ignore';
    await recorder.start();
    await recorder.pauseClicked();
    // Changed on the Options page mid-recording: the next recording uses it.
    state.siteMarkers = 'respect';
    await recorder.resumeClicked();
    const configs = requestToTab.mock.calls
      .filter((c) => c[1] === ServiceName.StartRecord)
      .map((c) => (c[2] as { config: { blockClass?: string } }).config);
    expect(configs.map((c) => c.blockClass)).toEqual([
      NO_MARKER_CLASS,
      NO_MARKER_CLASS,
    ]);
  });

  it('keeps events of a next page paused before it confirmed out of a resume', async () => {
    const { recorder, state, browser, settle, added } = setup(null);
    const leave = browser.openPage(1);
    await recorder.start();
    leave();
    state.startReply = new Promise<void>(() => undefined);
    browser.loadPage(1);
    await settle();
    const { token } = state.page;
    await recorder.pauseClicked();
    let confirm = () => undefined as void;
    state.startReply = new Promise<void>((r) => (confirm = r));
    const resuming = recorder.resumeClicked();
    await settle();
    recorder.add(event(1), { token }); // taken while paused, arriving late
    recorder.add(event(2));
    confirm();
    await resuming;
    expect(recorder.getStatus()).toMatchObject({ state: 'recording' });
    expect(added.mock.calls.map((c) => c[0].timestamp)).toEqual([2]);
  });

  it('stores nothing of a resume that Stop cut off before it confirmed', async () => {
    const { recorder, state, settle, addSession } = setup(null);
    await recorder.start();
    recorder.add(event(1));
    await recorder.pauseClicked();
    state.startReply = new Promise<void>(() => undefined);
    void recorder.resumeClicked();
    await settle();
    recorder.add(typed(4, 2));
    const stopping = recorder.stop();
    recorder.add(typed(2, 3)); // still on its way when Stop was pressed
    await stopping;
    const stored = (addSession.mock.calls[0] as unknown[])[1];
    expect(stored).toEqual([event(1)]);
  });

  it('stops and keeps a recording whose running state cannot be shown', async () => {
    const { recorder, state, addSession, opened, requestToTab, keepalive } =
      setup(null);
    state.failSave = 'recording';
    state.emitOnStart = () => recorder.add(event(1));
    await recorder.start();
    expect(requestToTab).toHaveBeenCalledWith(1, ServiceName.StopRecord, {});
    expect((addSession.mock.calls[0] as unknown[])[1]).toEqual([event(1)]);
    expect(opened).toEqual([SESSION_URL]);
    expect(keepalive.cancel).toHaveBeenCalledOnce();
    expect(recorder.getStatus()).toMatchObject({ state: 'idle' });
  });

  it('stops and keeps a recording whose resume cannot be shown', async () => {
    const { recorder, state, addSession, requestToTab } = setup(null);
    await recorder.start();
    recorder.add(event(1));
    await recorder.pauseClicked();
    requestToTab.mockClear();
    state.failSave = 'recording';
    await recorder.resumeClicked();
    expect(requestToTab).toHaveBeenLastCalledWith(
      1,
      ServiceName.StopRecord,
      {},
    );
    expect(addSession).toHaveBeenCalledOnce();
    expect(recorder.getStatus()).toMatchObject({ state: 'idle' });
  });

  it('Stop while the next page loads keeps the last events of the page before it', async () => {
    const { recorder, browser, settle, addSession } = setup(null);
    const leave = browser.openPage(1);
    await recorder.start();
    recorder.add(event(1));
    leave();
    browser.startLoading(1);
    await settle();
    const stopping = recorder.stop();
    recorder.add(event(2)); // sent before the page left, arriving late
    await stopping;
    const stored = (addSession.mock.calls[0] as unknown[])[1];
    expect(stored).toEqual([event(1), event(2)]);
  });

  it('stores nothing of a next page that Stop cut off before it confirmed', async () => {
    const { recorder, state, browser, settle, addSession } = setup(null);
    const leave = browser.openPage(1);
    await recorder.start();
    recorder.add(event(1));
    leave();
    state.startReply = new Promise<void>(() => undefined);
    browser.loadPage(1);
    await settle();
    const stopping = recorder.stop();
    recorder.add(typed(4, 2));
    await stopping;
    const stored = (addSession.mock.calls[0] as unknown[])[1];
    expect(stored).toEqual([event(1)]);
  });

  it('says why a start failed when the account cannot be read, and can start again', async () => {
    const { recorder, state } = setup(account);
    state.failAccount = true;
    await recorder.start();
    expect(recorder.getStatus()).toEqual({
      state: 'idle',
      lastError: { name: 'failed', message: 'storage unavailable' },
    });
    state.failAccount = false;
    await recorder.start();
    expect(recorder.getStatus()).toMatchObject({ state: 'recording' });
  });

  it('opens the offline player when an offline recording stops', async () => {
    const { recorder, opened, uploadSession } = setup(null);
    await recorder.start();
    await recorder.stop();
    expect(uploadSession).not.toHaveBeenCalled();
    expect(opened).toEqual([SESSION_URL]);
  });
  it('keeps the worker alive while recording', async () => {
    const { recorder, added, uploadSession, keepalive } = setup(account);
    await recorder.start();
    expect(keepalive.started).toBe(1);
    // the recording itself keeps working
    recorder.add(event(1));
    expect(added).toHaveBeenCalledOnce();
    expect(keepalive.cancel).not.toHaveBeenCalled();
    await recorder.stop();
    expect(keepalive.cancel).toHaveBeenCalledOnce();
    expect(uploadSession).toHaveBeenCalledOnce();
  });

  it('keeps an offline recording alive and uploads nothing', async () => {
    const { recorder, keepalive, uploadSession, addSession } = setup(null);
    await recorder.start();
    expect(keepalive.started).toBe(1);
    await recorder.stop();
    expect(keepalive.cancel).toHaveBeenCalledOnce();
    expect(addSession).toHaveBeenCalledOnce();
    expect(uploadSession).not.toHaveBeenCalled();
  });

  it('keeps the worker alive until a slow upload after Stop settles', async () => {
    for (const outcome of [
      SHARED,
      { name: 'share-failed', errorMessage: 'rrweb refused the upload (503)' },
    ] as ShareResult[]) {
      const { recorder, uploadSession, keepalive, opened, settle } =
        setup(account);
      let settleUpload: (result: ShareResult) => void = () => undefined;
      uploadSession.mockReturnValueOnce(
        new Promise<ShareResult>((resolve) => (settleUpload = resolve)),
      );
      await recorder.start();
      const stopping = recorder.stop();
      await settle();
      expect(uploadSession).toHaveBeenCalledOnce();
      expect(recorder.getStatus().state).toBe('idle');
      expect(keepalive.cancel).not.toHaveBeenCalled();
      settleUpload(outcome);
      await stopping;
      expect(opened).toEqual([
        outcome.name === 'shared' ? DASHBOARD_URL : SESSION_URL,
      ]);
      expect(keepalive.cancel).toHaveBeenCalledOnce();
    }
  });

  it('keeps the worker alive until the stopped recording is stored', async () => {
    const { recorder, keepalive, addSession, uploadSession, settle } =
      setup(account);
    let stored: () => void = () => undefined;
    addSession.mockReturnValueOnce(
      new Promise<void>((resolve) => (stored = resolve)),
    );
    await recorder.start();
    const stopping = recorder.stop();
    await settle();
    expect(addSession).toHaveBeenCalledOnce();
    expect(uploadSession).not.toHaveBeenCalled();
    expect(keepalive.cancel).not.toHaveBeenCalled();
    stored();
    await stopping;
    expect(uploadSession).toHaveBeenCalledOnce();
    expect(keepalive.cancel).toHaveBeenCalledOnce();
  });

  it('stops the keepalive and reports the error when storing the recording fails', async () => {
    const { recorder, keepalive, addSession, uploadSession } = setup(account);
    addSession.mockRejectedValueOnce(new Error('quota exceeded'));
    await recorder.start();
    await recorder.stop();
    expect(recorder.getStatus()).toEqual({
      state: 'idle',
      lastError: { name: 'failed', message: 'quota exceeded' },
    });
    expect(uploadSession).not.toHaveBeenCalled();
    expect(keepalive.cancel).toHaveBeenCalledOnce();
  });

  it("leaves a new recording's keepalive and status alone while the last one uploads", async () => {
    const { recorder, uploadSession, keepalive, settle } = setup(account);
    let settleUpload: (result: ShareResult) => void = () => undefined;
    uploadSession.mockReturnValueOnce(
      new Promise<ShareResult>((resolve) => (settleUpload = resolve)),
    );
    await recorder.start();
    const stopping = recorder.stop();
    await settle();
    await recorder.start();
    expect(recorder.getStatus().state).toBe('recording');
    expect(keepalive.started).toBe(2);
    expect(keepalive.cancel).not.toHaveBeenCalled();
    settleUpload({ name: 'share-failed', errorMessage: 'offline' });
    await stopping;
    expect(keepalive.cancel.mock.calls).toEqual([[0]]);
    // the failed upload's message does not land on the new recording
    expect(recorder.getStatus()).toMatchObject({ state: 'recording' });
    expect(recorder.getStatus()).not.toHaveProperty('lastError');
    await recorder.stop();
    expect(keepalive.cancel.mock.calls).toEqual([[0], [1]]);
  });

  it('starts no keepalive when the tab refuses', async () => {
    const { recorder, state, keepalive } = setup(account);
    state.refuse = true;
    await recorder.start();
    expect(keepalive.started).toBe(0);
  });

  it("keeps the first page's Meta and FullSnapshot emitted before the tab confirms (cloud)", async () => {
    const { recorder, state, added } = setup(account);
    const meta = typed(4, 10);
    const snapshot = typed(2, 11);
    state.emitOnStart = () => {
      recorder.add(meta);
      recorder.add(snapshot);
    };
    await recorder.start();
    recorder.add(typed(3, 12));
    expect(added.mock.calls.map((c) => c[0])).toEqual([
      meta,
      snapshot,
      typed(3, 12),
    ]);
  });

  it("keeps the first page's Meta and FullSnapshot emitted before the tab confirms (offline)", async () => {
    const { recorder, state, addSession } = setup(null);
    const meta = typed(4, 10);
    const snapshot = typed(2, 11);
    state.emitOnStart = () => {
      recorder.add(meta);
      recorder.add(snapshot);
    };
    await recorder.start();
    recorder.add(typed(3, 12));
    await recorder.stop();
    const stored = (addSession.mock.calls[0] as unknown[])[1];
    expect(stored).toEqual([meta, snapshot, typed(3, 12)]);
  });

  it('drops events buffered during a refused start', async () => {
    const { recorder, state, added, sinks, addSession } = setup(account);
    state.refuse = true;
    state.emitOnStart = () => recorder.add(typed(4, 10));
    await recorder.start();
    expect(sinks).toEqual([]);
    expect(added).not.toHaveBeenCalled();
    // the next successful start does not replay the old event
    state.refuse = false;
    state.emitOnStart = undefined;
    await recorder.start();
    recorder.add(typed(3, 20));
    expect(added.mock.calls.map((c) => c[0])).toEqual([typed(3, 20)]);
    expect(addSession).not.toHaveBeenCalled();
  });

  it('records the tab the popup named, or none at all', async () => {
    const { recorder, state, injectRecorder } = setup(null);
    state.currentTab = -1;
    await recorder.start();
    expect(recorder.getStatus()).toEqual({
      state: 'idle',
      lastError: { name: 'failed', message: INVALID_START_ERROR },
    });
    expect(injectRecorder).not.toHaveBeenCalled();
    state.currentTab = 1;
    await recorder.start();
    expect(recorder.getStatus()).toMatchObject({ state: 'recording' });
  });

  it('an earlier document that leaves during a start does not end the recording', async () => {
    const { recorder, state, browser, settle } = setup(null);
    const earlier = browser.openPage(1);
    let titled = () => undefined as void;
    state.titleReply = new Promise<void>((r) => (titled = r));
    const starting = recorder.start();
    await settle();
    earlier(); // it was recorded before, and the tab is reloading
    state.tabStatus[1] = 'complete';
    titled();
    await starting;
    await settle();
    expect(recorder.getStatus()).toMatchObject({ state: 'recording' });
  });

  it('holds only the recorded tab’s top-frame events for this start', async () => {
    const { recorder, state, added } = setup(null);
    state.emitOnStart = () => {
      recorder.add(event(1), { token: 'other-recording' });
      recorder.add(event(2), { tabId: 2 });
      recorder.add(event(3), { frameId: 3 });
      recorder.add(event(4));
    };
    await recorder.start();
    expect(added.mock.calls.map((c) => c[0].timestamp)).toEqual([4]);
  });

  it('keeps a start going when another tab’s page goes away', async () => {
    const { recorder, state, browser, opened, settle } = setup(null);
    browser.openPage(1);
    const otherPageGoes = browser.openPage(2);
    state.emitOnStart = () => otherPageGoes();
    await recorder.start();
    await settle();
    expect(recorder.getStatus()).toMatchObject({ state: 'recording' });
    expect(opened).toEqual([]);
  });

  it('a departed start finishes only its own recording', async () => {
    const { recorder, state, browser, addSession, settle } = setup(null);
    let release: () => void = () => undefined;
    state.holdSave = {
      state: 'recording',
      until: new Promise((r) => (release = r)),
    };
    const navigateAway = browser.openPage(1);
    state.emitOnStart = () => {
      state.emitOnStart = undefined;
      navigateAway(); // the page goes away before the tab confirms
    };
    const first = recorder.start();
    await settle(); // the start now waits on its recording save
    await recorder.stop();
    await recorder.start();
    release();
    await first;
    await settle();
    expect(recorder.getStatus()).toMatchObject({ state: 'recording' });
    expect(addSession).toHaveBeenCalledOnce();
  });

  it('a finished start’s cleanup leaves a newer start in flight alone', async () => {
    const { recorder, state, settle } = setup(null);
    let release: () => void = () => undefined;
    state.holdSave = {
      state: 'recording',
      until: new Promise((r) => (release = r)),
    };
    const first = recorder.start();
    await settle();
    await recorder.stop();
    let confirm: () => void = () => undefined;
    state.startReply = new Promise((r) => (confirm = r));
    const second = recorder.start();
    await settle();
    release();
    await first;
    expect(recorder.getStatus()).toEqual({ state: 'starting' });
    confirm();
    await second;
    expect(recorder.getStatus()).toMatchObject({ state: 'recording' });
  });

  it('a recording that could not be stored says so, and none starts before that', async () => {
    const { recorder, addSession, settle } = setup(account);
    let fail: (e: Error) => void = () => undefined;
    addSession.mockReturnValueOnce(
      new Promise<void>((_, reject) => (fail = reject)),
    );
    await recorder.start();
    const stopping = recorder.stop();
    await settle();
    await recorder.start(); // ignored: the last one is still being stored
    fail(new Error('quota exceeded'));
    await stopping;
    expect(recorder.getStatus()).toEqual({
      state: 'idle',
      lastError: { name: 'failed', message: 'quota exceeded' },
    });
    await recorder.start();
    expect(recorder.getStatus().state).toBe('recording');
  });

  it('ignores a second pause click while the page has not answered the first', async () => {
    const { recorder, state, requestToTab } = setup(null);
    await recorder.start();
    let answer: () => void = () => undefined;
    state.stopReply = new Promise((r) => (answer = r));
    const first = recorder.pauseClicked();
    const second = recorder.pauseClicked();
    // the popup keeps showing the recording until the page answers
    expect(recorder.getStatus()).toMatchObject({ state: 'recording' });
    answer();
    await Promise.all([first, second]);
    const stops = requestToTab.mock.calls.filter(
      (c) => c[1] === ServiceName.StopRecord,
    );
    expect(stops).toHaveLength(1);
    expect(recorder.getStatus()).toMatchObject({ state: 'paused' });
  });

  it('a late pause reply from a finished recording leaves the next one’s pause alone', async () => {
    const { recorder, state, browser, settle } = setup(null);
    let answer: () => void = () => undefined;
    state.stopReply = new Promise((r) => (answer = r));
    browser.openPage(1);
    await recorder.start(); // started at 1000
    const firstPause = recorder.pauseClicked();
    browser.closeTab(1); // finishes the first recording meanwhile
    await settle();
    state.now = 2000;
    await recorder.start();
    const secondPause = recorder.pauseClicked();
    answer(); // both pages answer now
    await Promise.all([firstPause, secondPause]);
    expect(recorder.getStatus()).toMatchObject({
      state: 'paused',
      startTimestamp: 2000,
    });
  });

  it('ignores a second resume click while the page has not answered the first', async () => {
    const { recorder, state, injectRecorder, addSession, settle } = setup(null);
    await recorder.start();
    recorder.add(event(100));
    state.now = 5000;
    await recorder.pauseClicked();
    state.now = 8000;
    let injected: () => void = () => undefined;
    injectRecorder.mockReturnValueOnce(new Promise((r) => (injected = r)));
    const first = recorder.resumeClicked();
    await settle(); // the first resume now waits on the page
    const second = recorder.resumeClicked();
    injected();
    await Promise.all([first, second]);
    expect(injectRecorder).toHaveBeenCalledTimes(2); // the start and one resume
    expect(recorder.getStatus()).toMatchObject({ state: 'recording' });
    await recorder.stop();
    expect(addSession.mock.calls[0][1].map((e) => e.timestamp)).toEqual([
      100 + 3000,
    ]);
  });

  it('a resume that settles after the tab closed leaves the recorder idle', async () => {
    for (const settles of ['fails', 'succeeds'] as const) {
      const { recorder, injectRecorder, browser, settle } = setup(null);
      browser.openPage(1);
      await recorder.start();
      await recorder.pauseClicked();
      let answer: () => void = () => undefined;
      injectRecorder.mockReturnValueOnce(
        new Promise<void>((resolve, reject) => {
          answer = () =>
            settles === 'fails'
              ? reject(new Error('Cannot access this page'))
              : resolve();
        }),
      );
      const resuming = recorder.resumeClicked();
      await settle();
      browser.closeTab(1);
      await settle();
      answer();
      await resuming;
      expect(recorder.getStatus(), settles).toEqual({
        state: 'idle',
        lastError: { name: 'none' },
      });
    }
  });

  it('undoes a failed resume’s shift, so the next resume shifts once', async () => {
    const { recorder, state, injectRecorder, addSession } = setup(null);
    await recorder.start();
    recorder.add(event(100));
    state.now = 5000;
    await recorder.pauseClicked();
    state.now = 8000;
    injectRecorder.mockRejectedValueOnce(new Error('Cannot access this page'));
    await recorder.resumeClicked();
    state.now = 9000;
    await recorder.resumeClicked();
    await recorder.stop();
    expect(addSession.mock.calls[0][1].map((e) => e.timestamp)).toEqual([
      100 + 4000,
    ]);
  });

  it('a resume stopped while the page script loads never restarts that recording', async () => {
    const { recorder, injectRecorder, requestToTab, addSession, settle } =
      setup(null);
    await recorder.start(); // token-1
    await recorder.pauseClicked();
    let injected: () => void = () => undefined;
    injectRecorder.mockReturnValueOnce(new Promise((r) => (injected = r)));
    const resuming = recorder.resumeClicked();
    await settle(); // the resume waits on the injection
    await recorder.stop();
    await recorder.start(); // in the same tab
    injected();
    await resuming;
    const startTokens = requestToTab.mock.calls
      .filter((c) => c[1] === ServiceName.StartRecord)
      .map((c) => (c[2] as { token: string }).token);
    // token-2 was the resume's, which never asked the page.
    expect(startTokens).toEqual(['token-1', 'token-3']);
    recorder.add(event(7)); // the page records under its latest token
    await recorder.stop();
    expect(addSession.mock.calls[1][1]).toEqual([event(7)]);
  });

  it('a resume the page confirms after Stop tells that page to stop', async () => {
    const { recorder, state, requestToTab, settle } = setup(null);
    await recorder.start();
    await recorder.pauseClicked();
    let confirm: () => void = () => undefined;
    state.startReply = new Promise((r) => (confirm = r));
    const resuming = recorder.resumeClicked();
    await settle(); // StartRecord is with the page
    await recorder.stop();
    const stops = () =>
      requestToTab.mock.calls.filter(
        (c) => c[0] === 1 && c[1] === ServiceName.StopRecord,
      ).length;
    expect(stops()).toBe(1); // the pause's
    confirm();
    await resuming;
    await settle();
    expect(stops()).toBe(2);
    expect(recorder.getStatus()).toMatchObject({ state: 'idle' });
  });

  it('a late resume confirmation leaves a newer recording in that tab recording', async () => {
    const { recorder, state, requestToTab, addSession, settle } = setup(null);
    await recorder.start();
    await recorder.pauseClicked();
    let confirm: () => void = () => undefined;
    state.startReply = new Promise((r) => (confirm = r));
    const resuming = recorder.resumeClicked();
    await settle();
    await recorder.stop();
    const starting = recorder.start(); // the newer start waits on the same page
    await settle();
    confirm(); // the page confirms the old resume, then the newer start
    await Promise.all([resuming, starting]);
    await settle();
    const stops = requestToTab.mock.calls.filter(
      (c) => c[1] === ServiceName.StopRecord,
    );
    expect(stops).toHaveLength(1); // only the pause's
    expect(recorder.getStatus()).toMatchObject({ state: 'recording' });
    recorder.add(event(9));
    await recorder.stop();
    expect(addSession.mock.calls[1][1]).toEqual([event(9)]);
  });

  it('Stop while a pause waits for the page waits for that answer, and keeps its last events', async () => {
    const { recorder, state, requestToTab, addSession, settle } = setup(null);
    await recorder.start();
    let answer: () => void = () => undefined;
    requestToTab.mockReturnValueOnce(
      new Promise((r) => (answer = () => r({ endTimestamp: state.now }))),
    );
    const pausing = recorder.pauseClicked(); // the page has not answered yet
    // A page that already stopped for the pause never answers a second
    // StopRecord, so Stop waits for the pause's answer instead.
    const stopping = recorder.stop();
    await settle();
    recorder.add(event(7)); // sent by the page before it answers the pause
    expect(addSession).not.toHaveBeenCalled();
    answer();
    await stopping;
    await pausing;
    const [, events] = addSession.mock.calls[0] as unknown as [
      unknown,
      eventWithTime[],
    ];
    expect(events).toContainEqual(event(7));
    const stops = requestToTab.mock.calls.filter(
      (c) => c[1] === ServiceName.StopRecord,
    );
    expect(stops).toHaveLength(1); // the pause's
    expect(recorder.getStatus()).toEqual({
      state: 'idle',
      lastError: { name: 'none' },
    });
  });

  it('gives each status exactly the data of its state', async () => {
    const { recorder, state, saved } = setup(account);
    expect(recorder.getStatus()).toEqual({
      state: 'idle',
      lastError: { name: 'none' },
    });
    const starting = recorder.start();
    expect(recorder.getStatus()).toEqual({ state: 'starting' });
    await starting;
    const destination = { name: 'organization', orgName: 'Acme' };
    expect(recorder.getStatus()).toEqual({
      state: 'recording',
      tabId: 1,
      startTimestamp: 1000,
      destination,
    });
    state.now = 5000;
    await recorder.pauseClicked();
    expect(recorder.getStatus()).toEqual({
      state: 'paused',
      tabId: 1,
      startTimestamp: 1000,
      pausedTimestamp: 5000,
      destination,
      lastError: { name: 'none' },
    });
    state.now = 7000;
    await recorder.resumeClicked();
    // the 2 s pause moves the start later
    expect(recorder.getStatus()).toEqual({
      state: 'recording',
      tabId: 1,
      startTimestamp: 3000,
      destination,
    });
    await recorder.stop();
    expect(recorder.getStatus()).toEqual({
      state: 'idle',
      lastError: { name: 'none' },
    });
    expect(saved).toEqual([
      'starting',
      'recording',
      'paused',
      'paused',
      'recording',
      'idle',
    ]);
  });

  it('dates a pause the page did not answer from the click', async () => {
    const { recorder, state, requestToTab } = setup(null);
    await recorder.start();
    state.now = 4000;
    let refuse: (e: Error) => void = () => undefined;
    requestToTab.mockReturnValueOnce(
      new Promise((_, reject) => (refuse = reject)),
    );
    const pausing = recorder.pauseClicked();
    state.now = 4500; // the page takes a while to fail
    refuse(new Error('page gone quiet'));
    await pausing;
    expect(recorder.getStatus()).toMatchObject({
      state: 'paused',
      pausedTimestamp: 4000,
    });
    state.now = 6000;
    await recorder.resumeClicked();
    expect(recorder.getStatus()).toMatchObject({
      state: 'recording',
      startTimestamp: 3000,
    });
  });

  it('shows a failed resume on the paused status and clears it on the next resume', async () => {
    const { recorder, injectRecorder } = setup(null);
    await recorder.start();
    await recorder.pauseClicked();
    injectRecorder.mockRejectedValueOnce(new Error('Cannot access this page'));
    await recorder.resumeClicked();
    expect(recorder.getStatus()).toMatchObject({
      state: 'paused',
      lastError: { name: 'failed', message: 'Cannot access this page' },
    });
    let injected: () => void = () => undefined;
    injectRecorder.mockReturnValueOnce(new Promise((r) => (injected = r)));
    const resuming = recorder.resumeClicked();
    expect(recorder.getStatus()).toMatchObject({
      state: 'paused',
      lastError: { name: 'none' },
    });
    injected();
    await resuming;
    expect(recorder.getStatus()).toMatchObject({ state: 'recording' });
  });
});

describe('recording badge', () => {
  const { RECORDING, PAUSED } = BADGE_COLORS;
  const last = (calls: string[]) => calls[calls.length - 1];

  it('shows REC on the recorded tab only, steady red', async () => {
    const { recorder, badgeCalls, state } = setup(account);
    state.currentTab = 2;
    await recorder.start();
    expect(badgeCalls).toEqual([`set:2:REC:${RECORDING}`]);
  });

  it('shows the muted red while paused and red again on resume', async () => {
    const { recorder, badgeCalls } = setup(account);
    await recorder.start();
    await recorder.pauseClicked();
    expect(last(badgeCalls)).toBe(`set:1:||:${PAUSED}`);
    await recorder.resumeClicked();
    expect(last(badgeCalls)).toBe(`set:1:REC:${RECORDING}`);
  });

  it('clears the badge however the recording finishes', async () => {
    const endings: [
      string,
      (run: ReturnType<typeof setup>) => Promise<void>,
    ][] = [
      ['stop', (run) => run.recorder.stop()],
      [
        'next page refused',
        async (run) => {
          run.state.refuseNextPage = true;
          run.browser.openPage(1)();
          run.browser.loadPage(1);
        },
      ],
      ['tab closed', (run) => Promise.resolve(run.browser.closeTab(1))],
      [
        'upload failed',
        async (run) => {
          run.uploadSession.mockResolvedValueOnce({
            name: 'share-failed',
            errorMessage: 'offline',
          });
          await run.recorder.stop();
        },
      ],
    ];
    for (const [ending, finish] of endings) {
      const run = setup(account);
      await run.recorder.start();
      expect(last(run.badgeCalls), ending).toBe(`set:1:REC:${RECORDING}`);
      await finish(run);
      await run.settle();
      expect(last(run.badgeCalls), ending).toBe('clear:1');
    }
  });

  it('leaves no badge when the start is refused', async () => {
    const { recorder, badgeCalls, state } = setup(account);
    state.refuse = true;
    await recorder.start();
    expect(badgeCalls.filter((c) => c.startsWith('set'))).toEqual([]);
  });

  it('keeps recording when the badge API fails', async () => {
    const { recorder, badgeFailure, saved } = setup(account);
    badgeFailure.set = true;
    await recorder.start();
    await new Promise((r) => setTimeout(r, 0));
    expect(recorder.getStatus().state).toBe('recording');
    expect(saved).toContain('recording');
    await recorder.stop();
    expect(recorder.getStatus().state).toBe('idle');
  });

  it('contains a badge API that throws synchronously', () => {
    const badge = createBadge({
      setBadge: () => {
        throw new Error('sync boom');
      },
      clearBadge: () => Promise.resolve(),
    });
    expect(() => badge.sync(recordingIn(1))).not.toThrow();
  });

  it('registers no timer', () => {
    vi.useFakeTimers();
    try {
      const badge = createBadge({
        setBadge: () => Promise.resolve(),
        clearBadge: () => Promise.resolve(),
      });
      badge.sync(recordingIn(1));
      badge.sync({
        ...recordingIn(1),
        state: 'paused',
        pausedTimestamp: 2,
        lastError: { name: 'none' },
      });
      badge.sync({ state: 'idle', lastError: { name: 'none' } });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('errorAfterRestart', () => {
  const failure = { name: 'failed', message: 'It did not upload.' } as const;

  const stored = () => Promise.resolve(true);

  it('keeps an unread failure, and reports a recording that was running', async () => {
    const idle = { state: 'idle', lastError: failure } as const;
    await expect(errorAfterRestart(idle, {}, stored)).resolves.toEqual(failure);
    await expect(
      errorAfterRestart({ state: 'starting' }, {}, stored),
    ).resolves.toEqual({
      name: 'none',
    });
    await expect(
      errorAfterRestart(recordingIn(1), {}, stored),
    ).resolves.toEqual({
      name: 'failed',
      message: INTERRUPTED_ERROR,
    });
  });

  it('reports an upload the last worker did not finish', async () => {
    const idle = { state: 'idle', lastError: { name: 'none' } } as const;
    const shared = { state: 'shared', recordingId: 'rec-1' } as const;
    const pending = {
      state: 'pending',
      recordingId: 'rec-2',
      orgId: 'org_1',
      orgName: 'Acme',
    } as const;
    await expect(
      errorAfterRestart(idle, { done: shared }, stored),
    ).resolves.toEqual({ name: 'none' });
    await expect(
      errorAfterRestart(idle, { done: shared, cut: pending }, stored),
    ).resolves.toEqual({
      name: 'upload-failed',
      message: UPLOAD_UNFINISHED_ERROR,
      sessionId: 'cut',
    });
  });

  it('drops a failed upload whose session was shared or deleted, and reports another', async () => {
    const gone = (id: string) => Promise.resolve(id !== 'gone');
    const lastError = {
      name: 'upload-failed',
      message: 'It did not upload.',
      sessionId: 'gone',
    } as const;
    const idle = { state: 'idle', lastError } as const;
    const pending = {
      state: 'pending',
      recordingId: 'rec-2',
      orgId: 'org_1',
      orgName: 'Acme',
    } as const;
    await expect(errorAfterRestart(idle, {}, stored)).resolves.toEqual(
      lastError,
    );
    // Still pending: the reason it failed is kept.
    await expect(
      errorAfterRestart(idle, { gone: pending }, stored),
    ).resolves.toEqual(lastError);
    await expect(errorAfterRestart(idle, {}, gone)).resolves.toEqual({
      name: 'none',
    });
    await expect(
      errorAfterRestart(idle, { cut: pending }, gone),
    ).resolves.toMatchObject({ sessionId: 'cut' });
    const done = { state: 'shared', recordingId: 'rec-1' } as const;
    await expect(
      errorAfterRestart(idle, { gone: done, cut: pending }, stored),
    ).resolves.toMatchObject({ sessionId: 'cut' });
    // Not known to be gone, so still shown.
    const unreadable = () => Promise.reject(new Error('IndexedDB is busy'));
    await expect(errorAfterRestart(idle, {}, unreadable)).resolves.toEqual(
      lastError,
    );
  });

  it('a failed upload is shown until it is cleared, never over a recording', async () => {
    const { recorder, uploadSession, saved } = setup(account);
    uploadSession.mockResolvedValueOnce({
      name: 'share-failed',
      errorMessage: 'offline',
    });
    await recorder.start();
    await recorder.clearUploadError(['sess-1']);
    expect(recorder.getStatus().state).toBe('recording');
    await recorder.stop();
    expect(recorder.getStatus()).toMatchObject({
      lastError: { name: 'upload-failed' },
    });
    await recorder.clearUploadError(['another-session']);
    expect(recorder.getStatus()).toMatchObject({
      lastError: { name: 'upload-failed' },
    });
    await recorder.clearUploadError(['sess-1']);
    expect(recorder.getStatus()).toMatchObject({ lastError: { name: 'none' } });
    const saves = saved.length;
    await recorder.clearUploadError(['sess-1']);
    expect(saved).toHaveLength(saves);
  });

  it('Stop is done once the recording is stored, and uploads meanwhile', async () => {
    const { recorder, addSession, uploadSession, settle, openedBehind } =
      setup(account);
    let stored = () => undefined as void;
    addSession.mockReturnValueOnce(new Promise<void>((r) => (stored = r)));
    let uploaded = () => undefined as void;
    uploadSession.mockReturnValueOnce(
      new Promise((r) => {
        uploaded = () => r({ name: 'share-failed', errorMessage: 'offline' });
      }),
    );
    await recorder.start();
    const stopping = recorder.stop();
    await settle();
    expect(addSession).toHaveBeenCalledOnce();
    // Closing the browser now would lose it, so it still shows as recording.
    expect(recorder.getStatus().state).toBe('recording');
    stored();
    await settle();
    expect(uploadSession).toHaveBeenCalledOnce();
    expect(recorder.getStatus().state).toBe('idle');
    await recorder.start();
    uploaded();
    await stopping;
    expect(recorder.getStatus().state).toBe('recording');
    expect(recorder.getStatus()).not.toHaveProperty('lastError');
    // The result does not cover the page being recorded now.
    expect(openedBehind).toEqual([SESSION_URL]);
    await recorder.stop();
    expect(openedBehind).toHaveLength(1);
  });

  it('a cloud recording is not done until its upload is stored as pending', async () => {
    const { recorder, state, uploadSession, settle } = setup(account);
    let keep = () => undefined as void;
    state.pendingReply = new Promise<void>((r) => (keep = r));
    let answer = () => undefined as void;
    uploadSession.mockReturnValueOnce(
      new Promise((r) => (answer = () => r(SHARED))),
    );
    await recorder.start();
    const stopping = recorder.stop();
    await settle();
    expect(uploadSession).toHaveBeenCalledOnce();
    expect(recorder.getStatus().state).toBe('recording');
    keep();
    await settle();
    expect(recorder.getStatus().state).toBe('idle');
    answer();
    await stopping;
  });
});
