import type { ActivityLayer, PlayerFeatures } from './features';
import type { ActivityOverview } from './activity-overview';
import { DEFAULT_MAX_IDLE_SHARE } from './timeline-scale';

type TimelineOptions = NonNullable<PlayerFeatures['timeline']>;

export type Compression =
  | { kind: 'off' }
  | { kind: 'on'; maxIdleShare: number };

export function compressionOption(
  option: TimelineOptions['compressInactive'],
): Compression {
  if (!option) return { kind: 'off' };
  const share = typeof option === 'object' ? option.maxIdleShare : undefined;
  return { kind: 'on', maxIdleShare: share ?? DEFAULT_MAX_IDLE_SHARE };
}

export type SeekPreviewMode = 'off' | 'line' | 'line-and-time';

export function seekPreviewOption(
  option: TimelineOptions['seekPreview'],
): SeekPreviewMode {
  if (option === true) return 'line-and-time';
  if (!option || typeof option !== 'object') return 'off';
  return option.time === false ? 'line' : 'line-and-time';
}

export const ALL_ACTIVITY_LAYERS: readonly ActivityLayer[] = [
  'inputs',
  'scroll',
  'mouse',
  'clicks',
  'navigation',
];

export type ActivityGraphOption =
  | { kind: 'off' }
  | {
      kind: 'on';
      allowedLayers: readonly ActivityLayer[];
      overview?: ActivityOverview;
    };

export function activityGraphOption(
  option: TimelineOptions['activityGraph'],
): ActivityGraphOption {
  if (!option) return { kind: 'off' };
  const settings = typeof option === 'object' ? option : undefined;
  return {
    kind: 'on',
    allowedLayers: settings?.layers ?? ALL_ACTIVITY_LAYERS,
    overview: settings?.overview,
  };
}
