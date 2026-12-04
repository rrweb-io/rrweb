import type { eventWithTime } from '@rrweb/types';
import { idleIntervalsForTimelineIndex } from './recording-timeline';
import { collectReplayActivity } from './timeline-activity';
import type { ActivityBucket } from './timeline-activity';
import { createTimelineIndex } from './timeline-index';
import type { IdleInterval } from './timeline-scale';

/** JSON-serializable activity and timing for a complete recording. */
export type ActivityOverview = {
  version: 1;
  /** Timestamp in milliseconds of the recording's first event. */
  startTime: number;
  durationMs: number;
  /** Occupied one-second buckets, indexed from the start of the recording. */
  buckets: readonly (ActivityBucket & { second: number })[];
  /** Millisecond offsets from the recording's start. */
  clicks: readonly number[];
  /** Millisecond offsets of page changes. */
  navigations: readonly number[];
  /** Idle intervals in milliseconds from the recording's start. */
  idlePeriods?: readonly IdleInterval[];
};

/** Build an overview from a complete recording in timestamp order. */
export function createActivityOverview(
  events: readonly eventWithTime[],
  inactivePeriodThreshold = 10_000,
): ActivityOverview {
  const startTime = events[0]?.timestamp ?? 0;
  const durationMs =
    (events[events.length - 1]?.timestamp ?? startTime) - startTime;
  const { buckets, clicks, navigations } = collectReplayActivity(
    events,
    durationMs,
  );
  const timeline = createTimelineIndex()(events, inactivePeriodThreshold, true);
  return {
    version: 1,
    startTime,
    durationMs,
    buckets: Array.from(buckets, ([second, bucket]) => ({ second, ...bucket })),
    clicks,
    navigations,
    idlePeriods: idleIntervalsForTimelineIndex(
      timeline,
      inactivePeriodThreshold,
    ),
  };
}
