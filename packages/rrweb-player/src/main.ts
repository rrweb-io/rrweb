import _Player from './Player.svelte';
import advanced from './advanced-features';
import type { RRwebPlayerOptions, RRwebPlayerExpose } from './types';
import type { SvelteComponent } from 'svelte';
import { markersOption } from './timeline-options';
import { copySelectionTracks } from './timeline-markers';

// A clean build initially sees Svelte's generic declaration for this import.
const PlayerComponent = _Player as new (
  options: RRwebPlayerOptions,
) => SvelteComponent<RRwebPlayerOptions['props']> & RRwebPlayerExpose;

type Props = RRwebPlayerOptions['props'];
type MarkerOption = NonNullable<
  NonNullable<Props['features']>['timeline']
>['markers'];

function validateFeatures(features: Props['features']): Props['features'] {
  const timeline = features?.timeline;
  if (
    !advanced &&
    (features?.toolbar || features?.download || timeline?.activityGraph)
  )
    throw new Error(
      'The compact toolbar, download menu, and activity graph require rrweb-player/advanced.',
    );
  if (timeline?.selectionTracks === undefined) return features;
  return {
    ...features,
    timeline: {
      ...timeline,
      selectionTracks: copySelectionTracks(timeline.selectionTracks),
    },
  };
}

export class Player extends PlayerComponent {
  constructor(
    options: {
      // for compatibility
      data?: RRwebPlayerOptions['props'];
    } & RRwebPlayerOptions,
  ) {
    const input = options.data || options.props;
    const props = {
      ...input,
      features: validateFeatures(input.features),
    };
    super({ target: options.target, props });
    // Apply the new marker object synchronously so the next public method sees it.
    const optionOf = (features: Props['features']): MarkerOption => {
      const setting = markersOption(features?.timeline?.markers);
      return setting.kind === 'on' ? setting.option : undefined;
    };
    let applied = optionOf(props.features);
    const set = this.$set.bind(this);
    this.$set = (next: Partial<Props>) => {
      if (!('features' in next)) return set(next);
      next = { ...next, features: validateFeatures(next.features) };
      const markers = optionOf(next.features);
      if (markers === applied) return set(next);
      this.setTimelineMarkers(
        markers?.items === undefined ? [] : markers.items,
      );
      set(next);
      applied = markers;
      this.setActiveTimelineMarker(markers?.active ?? null);
    };
  }
}

export default Player;

export type { annotationData } from '@rrweb/types';

export type {
  PlayerFeatures,
  DownloadLink,
  PlayerControls,
  PlayerIcons,
  PlayerIconName,
  PlayerIconContext,
  JumpEvent,
  ActivityLayer,
} from './features';
export type {
  TimelineMarker,
  TimelineMarkerKind,
  TimelineMarkerRemoval,
  TimelineMarkerSelection,
  TimelineMarkerChange,
  TimelineSelection,
  TimelineSelectionTrack,
} from './types';
