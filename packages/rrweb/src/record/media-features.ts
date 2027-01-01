import type { listenerHandler, mediaFeatures } from '@rrweb/types';
import type { mediaFeaturesLevel } from '../types';

type featureName = keyof mediaFeatures;

const BASIC_FEATURES: Partial<Record<featureName, readonly string[]>> = {
  'prefers-color-scheme': ['light', 'dark'],
  pointer: ['none', 'coarse', 'fine'],
  hover: ['none', 'hover'],
  'any-pointer': ['none', 'coarse', 'fine'],
  'any-hover': ['none', 'hover'],
  'display-mode': [
    'picture-in-picture',
    'fullscreen',
    'window-controls-overlay',
    'standalone',
    'minimal-ui',
    'browser',
  ],
};

const ACCESSIBILITY_FEATURES: Partial<Record<featureName, readonly string[]>> =
  {
    'prefers-reduced-motion': ['no-preference', 'reduce'],
    'prefers-reduced-transparency': ['no-preference', 'reduce'],
    'prefers-contrast': ['no-preference', 'more', 'less', 'custom'],
    'forced-colors': ['none', 'active'],
  };

const MULTI_VALUE_FEATURES: readonly string[] = ['any-pointer'];
const FEATURES_CHANGED_BY_PAGE: readonly string[] = ['display-mode'];

function getFeatureEntries(level: mediaFeaturesLevel) {
  if (level === false) return [];
  return Object.entries(
    level === 'all'
      ? { ...BASIC_FEATURES, ...ACCESSIBILITY_FEATURES }
      : BASIC_FEATURES,
  );
}

export function getMediaFeatures(
  win: Window,
  level: mediaFeaturesLevel,
): mediaFeatures | undefined {
  const matched: Record<string, string | string[]> = {};
  try {
    for (const [feature, values] of getFeatureEntries(level)) {
      const matches = values.filter(
        (value) => win.matchMedia(`(${feature}: ${value})`).matches,
      );
      if (!matches.length) continue;
      matched[feature] = MULTI_VALUE_FEATURES.includes(feature)
        ? matches
        : matches[0];
    }
  } catch {
    return undefined;
  }
  return Object.keys(matched).length ? (matched as mediaFeatures) : undefined;
}

export function observeMediaFeatures(
  win: Window,
  level: mediaFeaturesLevel,
  onPossibleChange: () => void,
): listenerHandler {
  if (typeof win.matchMedia !== 'function') return () => undefined;
  const queryLists: MediaQueryList[] = [];
  const handleChange = () => {
    if (!win.matchMedia('print').matches) onPossibleChange();
  };
  try {
    for (const [feature, values] of getFeatureEntries(level)) {
      if (FEATURES_CHANGED_BY_PAGE.includes(feature)) continue;
      for (const value of values) {
        const queryList = win.matchMedia(`(${feature}: ${value})`);
        queryList.addEventListener('change', handleChange);
        queryLists.push(queryList);
      }
    }
  } catch (error) {
    console.debug('Unable to observe media features', error);
  }
  return () => {
    queryLists.forEach((queryList) =>
      queryList.removeEventListener('change', handleChange),
    );
  };
}

export function haveObservedFeaturesChanged(
  previous: mediaFeatures | undefined,
  current: mediaFeatures | undefined,
): boolean {
  const observedValues = (features: mediaFeatures | undefined) =>
    JSON.stringify(
      Object.entries(features ?? {}).filter(
        ([feature]) => !FEATURES_CHANGED_BY_PAGE.includes(feature),
      ),
    );
  return observedValues(previous) !== observedValues(current);
}
