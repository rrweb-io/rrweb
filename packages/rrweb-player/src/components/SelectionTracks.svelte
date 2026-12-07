<script lang="ts">
  // Named rows of selections below the timeline, each with its own label.
  import { createEventDispatcher } from 'svelte';
  import type { markers as markersModule } from '../markers';
  import type { DisplayTimelineMarker } from '../timeline-markers';
  import type { PlayerModules, TimelineMarkerChange, TimelineSelection, TimelineSelectionTrack } from '../types';

  export let Markers: (typeof markersModule)['Component'];
  export let editing: PlayerModules['markerEditing'];
  export let tracks: readonly { track: TimelineSelectionTrack; color: string; markers: DisplayTimelineMarker[] }[];
  /** The tracks a viewer can add to now. */
  export let creating: readonly TimelineSelectionTrack[];
  /** Whether viewers can rename items; off during live replay. */
  export let editable: boolean;
  /** Whether viewers can drag items; off while the track is disabled too. */
  export let adjustable: boolean;
  /** Where the playhead is, as a CSS length. */
  export let playhead: string;
  /** Whether a click on empty row space seeks. */
  export let seeks: boolean;
  export let positionOf: (timeOffset: number) => number;
  export let timeOf: (percent: number) => number;
  export let element: HTMLDivElement | undefined = undefined;
  export let height = 0;
  export let coversCaptions: Record<string, boolean>;

  const dispatch = createEventDispatcher<{
    select: DisplayTimelineMarker;
    change: { marker: DisplayTimelineMarker; change: TimelineMarkerChange; track: TimelineSelectionTrack };
    create: { selection: TimelineSelection; track: TimelineSelectionTrack };
    remove: { marker: DisplayTimelineMarker; track: TimelineSelectionTrack };
    'focus-timeline': void;
  }>();
</script>

<div
  class="rr-timeline__selection-tracks"
  class:rr-timeline__selection-tracks--seek={seeks}
  role="presentation"
  on:click
  bind:this={element}
  bind:clientHeight={height}
  on:pointermove
  on:pointerleave
>
  <div class="rr-timeline__selection-playhead" style:left={playhead} aria-hidden="true" />
  {#each tracks as { track, color, markers } (track.id)}
    {@const canEdit = !!track.onChange && editable}
    <div class="rr-timeline__selection-track" data-rr-selection-track={track.id}>
      <span class="rr-timeline__selection-label" aria-hidden="true" title={track.label}>{track.label}</span>
      <svelte:component
        this={Markers}
        {editing}
        trackLabel={track.label}
        bind:coversCaptions={coversCaptions[track.id]}
        {markers}
        {positionOf}
        {timeOf}
        creatable={creating.includes(track)}
        adjustable={{ external: false, selection: canEdit && adjustable }}
        renamable={{ external: false, selection: canEdit }}
        removable={{ external: false, selection: !!track.onRemove }}
        active={{ kind: 'none' }}
        defaultColor={color}
        selectionColor={color}
        hoverTime={{ kind: 'away' }}
        on:select
        on:change={({ detail }) => dispatch('change', { ...detail, track })}
        on:create={({ detail }) => dispatch('create', { selection: detail, track })}
        on:remove={({ detail }) => dispatch('remove', { marker: detail, track })}
        on:focus-timeline
      />
    </div>
  {/each}
</div>

<style>
  .rr-timeline__selection-tracks {
    grid-column: var(--rr-selection-plot-column);
    grid-row: 2;
    position: relative;
    padding-top: 3px;
  }
  :global(.rr-timeline--markers) .rr-timeline__selection-tracks {
    margin-top: calc(16px + var(--rr-marker-rows-depth, 0px));
  }
  .rr-timeline__selection-tracks--seek :global(.rr-timeline-markers--track .rr-timeline-markers__rows-content:not(.rr-timeline-markers__rows-content--creatable)) {
    cursor: pointer;
  }
  .rr-timeline__selection-track {
    position: relative;
  }
  .rr-timeline__selection-label {
    position: absolute;
    right: 100%;
    width: var(--rr-selection-label-width);
    box-sizing: border-box;
    padding-right: 6px;
    overflow: hidden;
    color: var(--rr-muted, #6b6b80);
    font: 11px/18px system-ui, sans-serif;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .rr-timeline__selection-track,
  .rr-timeline__selection-label {
    box-shadow: 0 -1px var(--rr-subtle, #ededf0);
  }
  .rr-timeline__selection-playhead {
    position: absolute;
    inset-block: 0;
    width: 1px;
    background: var(--rr-accent, rgb(73, 80, 246));
    pointer-events: none;
    z-index: 1;
  }
</style>
