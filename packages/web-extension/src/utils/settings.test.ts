import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, parseSettings, readSiteMarkers } from './settings';

describe('parseSettings', () => {
  it('respects site markers unless the person opted in', () => {
    expect(DEFAULT_SETTINGS.siteMarkers).toBe('respect');
    // Stored by older versions, or not stored at all.
    for (const stored of [undefined, null, {}, { siteMarkers: 'yes' }])
      expect(parseSettings(stored)).toEqual({ siteMarkers: 'respect' });
  });

  it('keeps the opt-in', () => {
    expect(parseSettings({ siteMarkers: 'ignore' })).toEqual({
      siteMarkers: 'ignore',
    });
  });
});

describe('readSiteMarkers', () => {
  it('starts a recording with the stored choice', async () => {
    await expect(
      readSiteMarkers(() => Promise.resolve({ siteMarkers: 'ignore' })),
    ).resolves.toBe('ignore');
  });

  it('records with the markers honoured when storage cannot be read', async () => {
    await expect(
      readSiteMarkers(() => Promise.reject(new Error('sync is off'))),
    ).resolves.toBe('respect');
  });
});
