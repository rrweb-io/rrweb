import TimelineActivity from './components/TimelineActivity.svelte';
import {
  collectReplayActivity as readReplayActivity,
  hasReplayActivity,
  plotReplayActivity,
} from './timeline-activity';

export const activityGraph: {
  Component: typeof TimelineActivity;
  hasReplayActivity: typeof hasReplayActivity;
  plotReplayActivity: typeof plotReplayActivity;
  readReplayActivity: typeof readReplayActivity;
} = {
  Component: TimelineActivity,
  hasReplayActivity,
  plotReplayActivity,
  readReplayActivity,
};
export { createActivityOverview } from './activity-overview';
export type { ActivityOverview } from './activity-overview';
