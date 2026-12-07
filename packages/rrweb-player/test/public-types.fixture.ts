import Player, {
  type TimelineMarker,
  type TimelineMarkerSelection,
  type TimelineMarkerKind,
  type TimelineMarkerRemoval,
  type TimelineMarkerChange,
  type TimelineSelection,
  type TimelineSelectionTrack,
} from 'rrweb-player';
import { toolbar } from 'rrweb-player/toolbar';
import { markers as markersModule } from 'rrweb-player/markers';
import { markerEditing } from 'rrweb-player/marker-editing';
declare const player: Player;
const markers: TimelineMarker[] = [{ id: 'a', timeOffset: 100, text: 'A' }];
player.setTimelineMarkers(markers);
player.setActiveTimelineMarker('a');
player.$set({
  features: { timeline: { markers: { items: markers, active: 'a' } } },
  width: 800,
});
player.$set({
  features: {
    timeline: {
      markers: {
        color: '#ff0000',
        onSelect: (selection) => selection.preventDefault(),
      },
    },
  },
});
// @ts-expect-error prop replacement requires marker IDs too
const missingId: TimelineMarker = { timeOffset: 100, text: 'Missing ID' };
player.$set({ features: { timeline: { markers: { items: [missingId] } } } });
player.goto(100, true);
player.getReplayer().pause();
player.addEventListener('ui-update-current-time', () => {});
// @ts-expect-error marker IDs are required
player.setTimelineMarkers([{ timeOffset: 100, text: 'Missing ID' }]);
// @ts-expect-error offsets are milliseconds, not strings
player.goto('100');
type IsAny<T> = 0 extends 1 & T ? true : false;
const setterIsTyped: IsAny<typeof player.setTimelineMarkers> = false;
const gotoIsTyped: IsAny<typeof player.goto> = false;
declare const selection: TimelineMarkerSelection;
selection.preventDefault();
player.setTimelineMarkers([
  { id: 'r', timeOffset: 100, endOffset: 900, text: 'Range' },
]);
player.$set({
  features: {
    timeline: {
      markers: {
        onMarkerChange: (change: TimelineMarkerChange) => {
          if (change.type === 'rename') change.text.toUpperCase();
          else change.endOffset?.toFixed();
        },
        onRemove: (removal: TimelineMarkerRemoval) => removal.id.toUpperCase(),
      },
      selection: {
        items: [{ id: 'saved', timeOffset: 100, text: 'Saved' }],
        onChange: (change) => change.id.toUpperCase(),
        onRemove: ({ id }) => id.toUpperCase(),
        onCreate: (selection: TimelineSelection) => {
          selection.timeOffset.toFixed();
          selection.endOffset?.toFixed();
          // @ts-expect-error a selection is no marker yet: it has no ID
          selection.id;
        },
      },
    },
  },
});
const chapters: TimelineMarkerKind = { label: 'Chapters', display: 'chapter' };
const selectionTracks: readonly TimelineSelectionTrack[] = [
  { id: 'errors', label: 'Errors', items: markers },
  {
    id: 'notes',
    label: 'Notes',
    onCreate: ({ timeOffset }) => timeOffset.toFixed(),
  },
];
player.$set({ features: { timeline: { selectionTracks } } });
player.$set({
  features: {
    timeline: {
      markers: {
        kinds: {
          chapters,
          pageview: { label: 'Page views', display: 'dot', hidden: true },
        },
        items: [
          {
            id: 'k',
            timeOffset: 0,
            endOffset: 500,
            text: 'Intro',
            kind: 'chapters',
          },
        ],
      },
    },
  },
});
// @ts-expect-error a kind is drawn as a tick, a dot or a chapter
const wrongDisplay: TimelineMarkerKind = { label: 'X', display: 'square' };

const modulesAreTyped: IsAny<import('rrweb-player').PlayerModules['toolbar']> =
  false;
const markersAreTyped: IsAny<import('rrweb-player').PlayerModules['markers']> =
  false;
const markerEditingIsTyped: IsAny<
  import('rrweb-player').PlayerModules['markerEditing']
> = false;
new Player({
  target: document.body,
  props: { events: [] },
  modules: { toolbar, markers: markersModule, markerEditing },
});
new Player({
  target: document.body,
  props: { events: [] },
  // @ts-expect-error each module has its own contract
  modules: { toolbar: markersModule },
});
new Player({
  target: document.body,
  props: { events: [] },
  // @ts-expect-error each module has its own contract
  modules: { markerEditing: markersModule },
});
