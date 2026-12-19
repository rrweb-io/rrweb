import type { Settings, SiteMarkers } from '~/types';

/**
 * A class no page uses, given to rrweb in place of its privacy marker
 * classes when the person opted in to recording marked content. The player
 * uses it too, so it draws no blocked placeholder over recorded content.
 */
export const NO_MARKER_CLASS = 'rrweb-extension-site-markers-ignored';

/** Recordings leave out what sites mark private, unless the person opts in. */
export const DEFAULT_SETTINGS: Settings = { siteMarkers: 'respect' };

/**
 * The stored settings, with the default for anything missing or unreadable.
 * `value` comes from storage that older versions and other code also wrote.
 */
export function parseSettings(value: unknown): Settings {
  const stored = (value ?? {}) as { siteMarkers?: unknown };
  const siteMarkers: SiteMarkers =
    stored.siteMarkers === 'ignore' ? 'ignore' : DEFAULT_SETTINGS.siteMarkers;
  return { siteMarkers };
}

/**
 * The marker choice a recording starts with. Storage that cannot be read
 * gives the default, so Record still works.
 */
export const readSiteMarkers = (readStored: () => Promise<unknown>) =>
  readStored()
    .then((stored) => parseSettings(stored).siteMarkers)
    .catch((): SiteMarkers => DEFAULT_SETTINGS.siteMarkers);
