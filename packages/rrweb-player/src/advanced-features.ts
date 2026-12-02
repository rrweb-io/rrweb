import PlayerToolbar from './components/PlayerToolbar.svelte';
import TimelineActivity from './components/TimelineActivity.svelte';
import {
  activityEntries,
  hasReplayActivity,
  plotReplayActivity,
  readReplayActivity,
} from './timeline-activity';

const features = {
  PlayerToolbar,
  TimelineActivity,
  activityEntries,
  hasReplayActivity,
  plotReplayActivity,
  readReplayActivity,
};

// The core build replaces this module before bundling.
const advanced: typeof features | undefined = features;
export default advanced;
