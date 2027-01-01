import { useState } from 'react';
import { config, connectUrl, signUpUrl } from '~/config';
import { disconnect, useConnection } from '~/utils/useConnection';
import { saveSettings, useSettings } from '~/utils/useSettings';
import {
  AccountLoading,
  ConfigurationSection,
  ConnectedAccount,
  NotConnectedAccount,
  SiteMarkersSetting,
} from './ConfigurationViews';

/** The connected organization, and how recordings are made. */
export function Configuration() {
  if (!config.cloudEnabled)
    return (
      <ConfigurationSection>
        <NotConnectedAccount offer={{ name: 'unavailable' }} />
        <RecordingSettings />
      </ConfigurationSection>
    );
  return <CloudAccount />;
}

function CloudAccount() {
  const connection = useConnection();
  return (
    <ConfigurationSection>
      {connection.name === 'loading' ? (
        <AccountLoading label="Loading" />
      ) : connection.name === 'connected' ? (
        <ConnectedAccount
          account={connection.account}
          connectUrl={connectUrl()}
          onDisconnect={() =>
            void disconnect().catch((e) =>
              console.error('Could not disconnect:', e),
            )
          }
        />
      ) : (
        <NotConnectedAccount
          offer={{
            name: 'available',
            connectUrl: connectUrl(),
            signUpUrl: signUpUrl(),
          }}
        />
      )}
      <RecordingSettings />
    </ConfigurationSection>
  );
}

function RecordingSettings() {
  const view = useSettings();
  const [save, setSave] = useState<'idle' | 'failed'>('idle');
  // The switch is disabled until the stored choice is known.
  if (view.name !== 'loaded')
    return (
      <SiteMarkersSetting
        value={view.name}
        save={save}
        cloud={config.cloudEnabled}
        onChange={() => undefined}
      />
    );
  return (
    <SiteMarkersSetting
      value={view.settings.siteMarkers}
      save={save}
      cloud={config.cloudEnabled}
      onChange={(siteMarkers) => {
        setSave('idle');
        // The switch shows the stored value, which changes once this lands.
        saveSettings({ ...view.settings, siteMarkers }).catch((e) => {
          console.error('Could not save the setting:', e);
          setSave('failed');
        });
      }}
    />
  );
}
