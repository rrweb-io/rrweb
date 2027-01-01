import { useEffect, useMemo, useState } from 'react';
import Browser from 'webextension-polyfill';
import Channel from '~/utils/channel';
import { config, SESSIONS_PAGE, sessionPage } from '~/config';
import { LocalDataKey, EventName } from '~/types';
import type {
  LocalData,
  RecorderStatus,
  Session,
  SessionsChange,
  StartMessage,
} from '~/types';
import type { RecorderControls } from './PopupParts';
import { NotConnectedView } from './NotConnectedView';
import CloudApp from './CloudApp';
import { parseRecorderStatus } from './account';

const channel = new Channel();

export type PopupRecorder = {
  controls: RecorderControls;
  newSession: Session | null;
};

export type PopupLinks = {
  openUrl: (url: string) => void;
  openSessions: () => void;
  sessionUrl: (session: Session) => string;
};

const links: PopupLinks = {
  openUrl: (url) => void Browser.tabs.create({ url }),
  openSessions: () => void Browser.tabs.create({ url: SESSIONS_PAGE }),
  sessionUrl: (session) => Browser.runtime.getURL(sessionPage(session.id)),
};

function useRecorder(): PopupRecorder {
  const [status, setStatus] = useState<RecorderStatus>({
    state: 'idle',
    lastError: { name: 'none' },
  });
  const [newSession, setNewSession] = useState<Session | null>(null);

  useEffect(() => {
    const show = (stored: unknown) => setStatus(parseRecorderStatus(stored));
    void Browser.storage.local
      .get(LocalDataKey.recorderStatus)
      .then((data) => show((data as LocalData)[LocalDataKey.recorderStatus]));
    const onChanged = (
      changes: Record<string, Browser.Storage.StorageChange>,
    ) => {
      const change = changes[LocalDataKey.recorderStatus];
      if (change) show(change.newValue);
    };
    Browser.storage.local.onChanged.addListener(onChanged);
    channel.on(EventName.SessionUpdated, (data) => {
      const change = data as SessionsChange;
      if (change.name === 'saved') setNewSession(change.session);
    });
    return () => Browser.storage.local.onChanged.removeListener(onChanged);
  }, []);

  const controls = useMemo<RecorderControls>(
    () => ({
      status,
      // Shown until a new attempt replaces it, also when the popup reopens.
      error: 'lastError' in status ? status.lastError : { name: 'none' },
      toggle: (startAs) => {
        if (status.state === 'starting') return;
        if (status.state === 'idle')
          // The tab under the popup now, even if another is in front by the
          // time the background gets this.
          void channel.getCurrentTabId().then((tabId) =>
            channel.emit(EventName.StartButtonClicked, {
              ...startAs,
              tabId,
            } satisfies StartMessage),
          );
        else void channel.emit(EventName.StopButtonClicked, {});
      },
      pause: () => void channel.emit(EventName.PauseButtonClicked, {}),
      resume: () => void channel.emit(EventName.ResumeButtonClicked, {}),
    }),
    [status],
  );
  return { controls, newSession };
}

export function App() {
  const recorder = useRecorder();
  if (!config.cloudEnabled) {
    return (
      <NotConnectedView
        cloud={{ name: 'unavailable' }}
        recorder={recorder.controls}
        newSession={recorder.newSession}
        onOpenSessions={links.openSessions}
        sessionUrl={links.sessionUrl}
      />
    );
  }
  return <CloudApp recorder={recorder} links={links} />;
}
