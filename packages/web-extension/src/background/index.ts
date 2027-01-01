import Browser from 'webextension-polyfill';
import Channel from '~/utils/channel';
import { EventName, LocalDataKey, SyncDataKey } from '~/types';
import type { CloudAccount, LocalData, SyncData } from '~/types';
import { readSiteMarkers } from '~/utils/settings';
import { config, uninstallSurveyUrl } from '~/config';
import { parseConnection } from '~/utils/connection';
import { parseRecorderStatus } from '~/utils/recorderStatus';
import {
  addSession,
  deleteSessions,
  deleteUnsentEvents,
  getEvents,
  getSession,
  getUnsentEvents,
  putUnsentEvents,
} from '~/utils/storage';
import { createExternalListener } from './external';
import { registerHandlers, type BackgroundServices } from './handlers';
import { watchRecordedPages } from './pageWatch';
import { createBadge } from './badge';
import { keepAlive } from './keepAlive';
import { createRecorder, errorAfterRestart } from './recorder';
import { createSessionSharing } from './shareSession';
import { createSink } from './sinks';
import { uploadEvents } from './upload';

// Ask people who remove the extension why they left.
const manifest = Browser.runtime.getManifest();
Browser.runtime
  .setUninstallURL(
    uninstallSurveyUrl(manifest.version_name ?? manifest.version),
  )
  .catch(() => {
    // The survey is optional; recording must keep working without it.
  });

/** The organization the dashboard connected; never one on Firefox. */
const getConnection = async () => {
  if (!config.cloudEnabled) return parseConnection(undefined);
  const stored = (await Browser.storage.local.get(
    LocalDataKey.cloudAccount,
  )) as LocalData;
  return parseConnection(stored[LocalDataKey.cloudAccount]);
};

const hasSession = async (id: string) => (await getSession(id)) !== undefined;

const keepWorkerAlive = () =>
  keepAlive(() => Browser.runtime.getPlatformInfo());

// Register every listener before any await: a message that wakes a suspended
// worker is dispatched during its first synchronous run.
const channel = new Channel();
const ready = start();
// Handlers report their own failures; this keeps the rejection handled.
ready.catch((error) => console.error('Could not start the background:', error));
registerHandlers(channel, ready, {
  shareEnabled: config.cloudEnabled,
  keepAliveWhile: async (work) => {
    const stop = keepWorkerAlive();
    try {
      return await work;
    } finally {
      stop();
    }
  },
});

// The dashboard connects an organization by messaging the extension.
if (config.cloudEnabled)
  chrome.runtime.onMessageExternal.addListener(
    createExternalListener({
      dashboardUrl: config.dashboardUrl,
      version: manifest.version_name ?? manifest.version,
      getConnection,
      storeAccount: (account: CloudAccount) =>
        Browser.storage.local.set({ [LocalDataKey.cloudAccount]: account }),
    }),
  );

// One recording is one tab: it follows that tab's navigations the browser
// allows, and finishes when the tab closes.
const onRecorder =
  (
    action: (
      recorder: BackgroundServices['recorder'],
      tabId: number,
    ) => unknown,
  ) =>
  (tabId: number) =>
    void ready
      .then(({ recorder }) => action(recorder, tabId))
      .catch((error) =>
        console.error('Could not follow the recorded tab:', error),
      );
watchRecordedPages(
  {
    onConnect: Browser.runtime.onConnect,
    onTabUpdated: Browser.tabs.onUpdated,
    onTabRemoved: Browser.tabs.onRemoved,
  },
  {
    documentGone: onRecorder((recorder, tabId) => recorder.documentGone(tabId)),
    documentLoaded: onRecorder((recorder, tabId) =>
      recorder.documentLoaded(tabId),
    ),
    tabClosed: onRecorder((recorder, tabId) => recorder.tabClosed(tabId)),
  },
);

async function start(): Promise<BackgroundServices> {
  // Disconnect keeps the shared map: it only links to the cloud copies.
  const sharing = createSessionSharing({
    getConnection,
    loadSession: async (id) => {
      const events = await getEvents(id);
      const session = await getSession(id);
      return events && session
        ? { events, recorderVersion: session.recorderVersion }
        : undefined;
    },
    hasSession,
    deleteStored: deleteSessions,
    readShared: async () =>
      (
        (await Browser.storage.local.get(
          LocalDataKey.sharedSessions,
        )) as LocalData
      )[LocalDataKey.sharedSessions] ?? {},
    writeShared: (shared) =>
      Browser.storage.local.set({ [LocalDataKey.sharedSessions]: shared }),
    putUnsent: putUnsentEvents,
    getUnsent: getUnsentEvents,
    deleteUnsent: deleteUnsentEvents,
    postEvents: (target, lines, onDelivered) =>
      uploadEvents(
        { ...target, apiUrl: config.apiUrl },
        lines,
        fetch,
        onDelivered,
      ),
    randomId: () => crypto.randomUUID(),
    openTab: (url) => Browser.tabs.create({ url }),
    now: () => Date.now(),
  });

  const sinkDeps = {
    addSession,
    uploadSession: (id: string, account: CloudAccount, onPending: () => void) =>
      sharing.uploadStopped(id, account, onPending),
    deleteSession: (id: string) => sharing.deleteSessions([id]),
    randomId: () => crypto.randomUUID(),
    getURL: (path: string) => Browser.runtime.getURL(path),
    recorderVersion: manifest.version_name || manifest.version,
  };
  // MV3 has `action`, MV2 Firefox has `browserAction`.
  const toolbar = Browser.action ?? Browser.browserAction;
  const badge = createBadge({
    setBadge: async (tabId, { text, color }) => {
      await toolbar.setBadgeText({ tabId, text });
      await toolbar.setBadgeBackgroundColor({ tabId, color });
      await toolbar.setBadgeTextColor?.({ tabId, color: '#FFFFFF' });
    },
    clearBadge: (tabId) => toolbar.setBadgeText({ tabId, text: '' }),
  });
  // Cleanup only: recording works without it, and the next start tries again.
  await sharing
    .dropOrphans()
    .catch((e) => console.warn('rrweb: orphaned uploads kept', e));
  const stored = (await Browser.storage.local.get([
    LocalDataKey.recorderStatus,
    LocalDataKey.sharedSessions,
  ])) as LocalData;
  const recorder = createRecorder(
    {
      onStatus: badge.sync,
      getConnection,
      // Read at every start, so a change under Configuration applies to
      // the next recording.
      getSiteMarkers: () =>
        readSiteMarkers(
          async () =>
            ((await Browser.storage.sync.get(SyncDataKey.settings)) as SyncData)
              .settings,
        ),
      getTabUrl: async (tabId) => (await Browser.tabs.get(tabId)).url,
      getTabTitle: async (tabId) => (await Browser.tabs.get(tabId)).title,
      // A tab's status needs no `tabs` permission, unlike its URL or title.
      getTabStatus: async (tabId) => (await Browser.tabs.get(tabId)).status,
      injectRecorder,
      requestToTab: (tabId, service, params) =>
        channel.requestToTab(tabId, service, params),
      saveStatus: (status) =>
        Browser.storage.local.set({ [LocalDataKey.recorderStatus]: status }),
      openTab: (url, { active }) => Browser.tabs.create({ url, active }),
      onSessionsChanged: (change) =>
        channel.emit(EventName.SessionUpdated, change),
      createSink: (target) => createSink(target, sinkDeps),
      keepAlive: keepWorkerAlive,
      after: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: () => Date.now(),
      newToken: () => crypto.randomUUID(),
    },
    await errorAfterRestart(
      parseRecorderStatus(stored[LocalDataKey.recorderStatus]),
      stored[LocalDataKey.sharedSessions] ?? {},
      hasSession,
    ),
  );
  // Nothing is recording in a new worker.
  await Browser.storage.local.set({
    [LocalDataKey.recorderStatus]: recorder.getStatus(),
  });
  // The status is idle now, so no tab may still show a recording badge.
  Browser.tabs
    .query({})
    .then((tabs) =>
      Promise.all(
        tabs.map((tab) =>
          tab.id === undefined
            ? undefined
            : toolbar.setBadgeText({ tabId: tab.id, text: '' }),
        ),
      ),
    )
    .catch((e) => console.warn('rrweb: clearing stale badges failed', e));

  return { recorder, sharing };
}

/**
 * Load the recorder into the top frame of `tabId`. The popup's record button
 * gives the extension `activeTab` access to the current tab, which is what
 * allows the injection; the extension has no standing access to any site.
 */
async function injectRecorder(tabId: number) {
  if (import.meta.env.VITE_TARGET_BROWSER === 'firefox') {
    // MV2 has no page-world injection; the content script adds inject.js.
    await Browser.tabs.executeScript(tabId, { file: '/content/index.js' });
    return;
  }
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['content/index.js'],
  });
  // A fresh page-world copy for every start, resume and next page.
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['content/inject.js'],
    world: 'MAIN',
  });
}
