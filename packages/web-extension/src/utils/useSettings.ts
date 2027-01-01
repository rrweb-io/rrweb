import { useEffect, useState } from 'react';
import Browser from 'webextension-polyfill';
import { SyncDataKey, type Settings, type SyncData } from '~/types';
import { parseSettings } from './settings';

/**
 * unavailable: storage could not be read, so the stored choice is unknown;
 * recording then uses the default.
 */
export type SettingsView =
  | { name: 'loading' }
  | { name: 'loaded'; settings: Settings }
  | { name: 'unavailable' };

/** The extension's settings, read from sync storage and followed as they change. */
export function useSettings(): SettingsView {
  const [view, setView] = useState<SettingsView>({ name: 'loading' });
  useEffect(() => {
    let current = true;
    void Browser.storage.sync
      .get(SyncDataKey.settings)
      .then((data) => {
        if (current)
          setView({
            name: 'loaded',
            settings: parseSettings((data as SyncData).settings),
          });
      })
      .catch(() => {
        if (current) setView({ name: 'unavailable' });
      });
    const onChanged = (
      changes: Record<string, Browser.Storage.StorageChange>,
    ) => {
      const change = changes[SyncDataKey.settings];
      if (change)
        setView({ name: 'loaded', settings: parseSettings(change.newValue) });
    };
    Browser.storage.sync.onChanged.addListener(onChanged);
    return () => {
      current = false;
      Browser.storage.sync.onChanged.removeListener(onChanged);
    };
  }, []);
  return view;
}

/** Store `settings`; the next recording reads them when it starts. */
export const saveSettings = (settings: Settings) =>
  Browser.storage.sync.set({ [SyncDataKey.settings]: settings });
