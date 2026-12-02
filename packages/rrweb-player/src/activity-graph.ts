import TimelineActivity from './components/TimelineActivity.svelte';
import {
  activityEntries,
  hasReplayActivity,
  plotReplayActivity,
  readReplayActivity,
} from './timeline-activity';

export const activityGraph = {
  Component: TimelineActivity,
  activityEntries,
  hasReplayActivity,
  plotReplayActivity,
  readReplayActivity,
};
