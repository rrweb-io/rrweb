import { activeSince, createTimelineIndex } from './timeline-index';
import type { Compression } from './timeline-options';
import { createReplayTimelineScale, type IdleInterval } from './timeline-scale';

export function scaleForTimelineIndex(
  timeline: ReturnType<ReturnType<typeof createTimelineIndex>>,
  inactivePeriodThreshold: number,
  compression: Compression,
) {
  const { start, end, periods } = timeline;
  const lastActive = activeSince(timeline);
  const intervals: IdleInterval[] = periods.map(([a, b]) => [
    a - start,
    b - start,
  ]);
  if (end - lastActive > inactivePeriodThreshold)
    intervals.push([lastActive - start, end - start]);
  // Without compression, a cap of 1 gives inactive periods their real share
  // of the width.
  return createReplayTimelineScale(
    end - start,
    intervals,
    compression.kind === 'on' ? compression.maxIdleShare : 1,
  );
}
