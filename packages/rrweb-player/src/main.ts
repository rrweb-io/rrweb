import _Player from './Player.svelte';
import { createClassComponent } from 'svelte/legacy';
import type { Component, SvelteComponent } from 'svelte';
import defaultModules from './advanced-features';
import type {
  PlayerModules,
  RRwebPlayerOptions,
  RRwebPlayerExpose,
} from './types';
import {
  markersOption,
  missingMarkers,
  selectionModeOf,
} from './timeline-options';

type Props = RRwebPlayerOptions['props'];

// Keeps the published type a Svelte component. The constructor adds the methods.
const ComponentType = class {} as unknown as new (
  options: RRwebPlayerOptions,
) => SvelteComponent<Props> & RRwebPlayerExpose;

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
  if (
    !modules.markers &&
    (markersOption(timeline?.markers).kind === 'on' ||
      selectionModeOf(timeline).kind !== 'off')
  )
    throw missingMarkers();
  if (timeline?.selectionTracks === undefined || !modules.markers)
    return features;
  return {
    ...features,
    timeline: {
      ...timeline,
      selectionTracks: modules.markers.copySelectionTracks(
        timeline.selectionTracks,
      ),
    },
  };
}

export class Player extends ComponentType {
  constructor(
    options: {
      // for compatibility
      data?: Props;
    } & RRwebPlayerOptions,
  ) {
    const input = options.data || options.props;
    const modules = { ...defaultModules, ...options.modules };
    const props = {
      ...input,
      modules,
      features: validateFeatures(input.features, modules),
    };
    super(options);
    let component: SvelteComponent | null = createClassComponent({
      component: _Player as unknown as Component,
      target: options.target,
      props,
    });
    // Closures also work through a proxy such as Vue's reactive state.
    for (const name of [...Object.keys(component), '$set', '$on'])
      if (typeof component[name] === 'function')
        this[name] = (...args: unknown[]) =>
          (component?.[name] as (...args: unknown[]) => unknown)?.(...args);
    // Apply the new marker object synchronously so the next public method sees it.
    const optionOf = (features: Props['features']): MarkerOption => {
      const setting = markersOption(features?.timeline?.markers);
      return setting.kind === 'on' ? setting.option : undefined;
    };
    let applied = optionOf(props.features);
    this.$set = (next: Partial<Props>) => {
      if (!('features' in next)) return component?.$set(next);
      next = { ...next, features: validateFeatures(next.features, modules) };
      const markers = optionOf(next.features);
      if (markers === applied) return component?.$set(next);
      this.setTimelineMarkers(
        markers?.items === undefined ? [] : markers.items,
      );
      component?.$set(next);
      applied = markers;
      this.setActiveTimelineMarker(markers?.active ?? null);
    };
    this.$destroy = () => {
      component?.$destroy();
      // A player kept in a variable no longer keeps its recording.
      component = null;
    };
  }
}

export default Player;

export type { ActivityOverview } from './activity-overview';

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
