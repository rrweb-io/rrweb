import TimelineActivity from './components/TimelineActivity.svelte';
import {
  collectReplayActivity as readReplayActivity,
  hasReplayActivity,
  plotReplayActivity,
} from './timeline-activity';

export const activityGraph = {
  Component: TimelineActivity,
  hasReplayActivity,
  plotReplayActivity,
  readReplayActivity,
};
export { createActivityOverview } from './activity-overview';
export type { ActivityOverview } from './activity-overview';
