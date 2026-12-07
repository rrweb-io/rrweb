import Gestures from './components/MarkerGestures.svelte';
import Handles, {
  POINT_HANDLE_WIDTH_PX,
} from './components/MarkerHandles.svelte';
import PanelRows from './components/MarkerPanelRows.svelte';
import SelectionTracks from './components/SelectionTracks.svelte';
import TrashIcon from './components/TrashIcon.svelte';
import { copyTimelineMarkers } from './timeline-markers';
import type { TimelineMarker, TimelineSelectionTrack } from './features';

const markerItemsOf = (
  option: { items?: readonly TimelineMarker[] } | undefined,
) => copyTimelineMarkers(option?.items === undefined ? [] : option.items);

export function copySelectionTracks(
  tracks: readonly TimelineSelectionTrack[],
): TimelineSelectionTrack[] {
  if (!Array.isArray(tracks))
    throw new TypeError('Timeline selection tracks must be an array.');
  const ids = new Set<string>();
  return Array.from<TimelineSelectionTrack, TimelineSelectionTrack>(
    tracks,
    (track) => {
      if (
        track == null ||
        typeof track.id !== 'string' ||
        !track.id ||
        ids.has(track.id) ||
        typeof track.label !== 'string' ||
        !track.label.trim()
      )
        throw new TypeError(
          'Timeline selection tracks require unique nonempty IDs and nonempty labels.',
        );
      ids.add(track.id);
      return { ...track, items: markerItemsOf(track) };
    },
  );
}

/** Viewer edits of timeline markers: moving, resizing, renaming and
 * removing them, and selecting points and sections. */
export const markerEditing: {
  copySelectionTracks: typeof copySelectionTracks;
  Gestures: typeof Gestures;
  Handles: typeof Handles;
  PanelRows: typeof PanelRows;
  SelectionTracks: typeof SelectionTracks;
  TrashIcon: typeof TrashIcon;
  pointHandleWidth: number;
} = {
  copySelectionTracks,
  Gestures,
  Handles,
  PanelRows,
  SelectionTracks,
  TrashIcon,
  pointHandleWidth: POINT_HANDLE_WIDTH_PX,
};
