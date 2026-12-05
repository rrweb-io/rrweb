import TimelineActivity from './components/TimelineActivity.svelte';
import {
  activityEntries,
  collectReplayActivity as readReplayActivity,
  hasReplayActivity,
  plotReplayActivity,
} from './timeline-activity';

export const activityGraph: {
  Component: typeof TimelineActivity;
  activityEntries: typeof activityEntries;
  hasReplayActivity: typeof hasReplayActivity;
  plotReplayActivity: typeof plotReplayActivity;
  readReplayActivity: typeof readReplayActivity;
} = {
  Component: TimelineActivity,
  activityEntries,
  hasReplayActivity,
  plotReplayActivity,
  readReplayActivity,
};
export { createActivityOverview } from './activity-overview';
export type { ActivityOverview } from './activity-overview';
