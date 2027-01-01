import { useEffect, useState } from 'react';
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
import {
  LoadingView,
  UnavailableView,
  type RecorderControls,
} from './PopupParts';
import { NotConnectedView } from './NotConnectedView';
import CloudApp from './CloudApp';
import { parseRecorderStatus } from '~/utils/recorderStatus';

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

/** unavailable: the status could not be read, so a recording may be running. */
type RecorderView =
  | { name: 'loading' }
  | { name: 'unavailable' }
  | { name: 'loaded'; recorder: PopupRecorder };

function useRecorder(): RecorderView {
  const [status, setStatus] = useState<
    RecorderStatus | 'loading' | 'unavailable'
  >('loading');
  const [newSession, setNewSession] = useState<Session | null>(null);

  useEffect(() => {
    // A change heard while the read was in flight is newer than the read.
    const settle = (read: RecorderStatus | 'unavailable') =>
      setStatus((now) => (now === 'loading' ? read : now));
    Browser.storage.local
      .get(LocalDataKey.recorderStatus)
      .then((data) =>
        settle(
          parseRecorderStatus((data as LocalData)[LocalDataKey.recorderStatus]),
        ),
      )
      .catch(() => settle('unavailable'));
    const onChanged = (
      changes: Record<string, Browser.Storage.StorageChange>,
    ) => {
      const change = changes[LocalDataKey.recorderStatus];
      if (change) setStatus(parseRecorderStatus(change.newValue));
    };
    Browser.storage.local.onChanged.addListener(onChanged);
    channel.on(EventName.SessionUpdated, (data) => {
      const change = data as SessionsChange;
      if (change.name === 'saved') setNewSession(change.session);
    });
    return () => Browser.storage.local.onChanged.removeListener(onChanged);
  }, []);

  if (status === 'loading' || status === 'unavailable') return { name: status };
  const controls: RecorderControls = {
    status,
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
  };
  return { name: 'loaded', recorder: { controls, newSession } };
}

export function App() {
  const view = useRecorder();
  // A recording may be running, so nothing is offered before this is known.
  if (view.name === 'loading') return <LoadingView />;
  if (view.name === 'unavailable') return <UnavailableView />;
  const { recorder } = view;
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
