import _Player from './Player.svelte';
import defaultModules from './advanced-features';
import type {
  PlayerModules,
  RRwebPlayerOptions,
  RRwebPlayerExpose,
} from './types';
import type { SvelteComponent } from 'svelte';
import { markersOption } from './timeline-options';
import { copySelectionTracks } from './timeline-markers';

// A clean build initially sees Svelte's generic declaration for this import.
const PlayerComponent = _Player as new (options: {
  target: HTMLElement;
  props: Props & { modules: PlayerModules };
}) => SvelteComponent<RRwebPlayerOptions['props']> & RRwebPlayerExpose;

type Props = RRwebPlayerOptions['props'];
type MarkerOption = NonNullable<
  NonNullable<Props['features']>['timeline']
>['markers'];

function validateFeatures(
  features: Props['features'],
  modules: PlayerModules,
): Props['features'] {
  const timeline = features?.timeline;
  if ((features?.toolbar || features?.download) && !modules.toolbar)
    throw new Error(
      "Import toolbar from 'rrweb-player/toolbar' and pass it in modules.",
    );
  if (timeline?.activityGraph && !modules.activityGraph)
    throw new Error(
      "Import activityGraph from 'rrweb-player/activity-graph' and pass it in modules.",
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
    const modules = { ...defaultModules, ...options.modules };
    const props = {
      ...input,
      modules,
      features: validateFeatures(input.features, modules),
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
      next = { ...next, features: validateFeatures(next.features, modules) };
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
export type { PlayerModules } from './types';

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
