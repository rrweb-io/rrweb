<script lang="ts">
  import { groupLabel, isActive, markerKey, stackTicks, stackWidth, ticksShown } from '../timeline-markers';
  import type { ActiveMarker, TimelineMarkerGroup } from '../timeline-markers';

  export let group: TimelineMarkerGroup;
  export let hitWidth: number;
  export let active: ActiveMarker;
  export let defaultColor: string;
  export let expanded: boolean;

  $: first = group.markers[0];
  $: stacked = group.markers.length > 1;
  $: activeMarker = group.markers.find((item) => isActive(item, active));
  // Limit the visible ticks to the stack's hit area and keep the active marker visible.
  function fit(markers: TimelineMarkerGroup['markers'], width: number, id: ActiveMarker) {
    const widthOf = (tickCount: number, counted: boolean) =>
      stackWidth(stackTicks(markers, tickCount, id), counted ? markers.length - tickCount : 0, id);
    let tickCount = ticksShown(markers.length);
    let counted = markers.length > tickCount;
    if (counted && widthOf(tickCount, true) > width) counted = false;
    while (tickCount > 1 && widthOf(tickCount, false) > width) tickCount -= 1;
    return { tickCount, counted };
  }
  $: layout = fit(group.markers, hitWidth, active);
  $: ticks = stackTicks(group.markers, layout.tickCount, active);
  $: more = layout.counted ? group.markers.length - ticks.length : 0;
</script>

<div class="rr-custom-event-container" style:left={`${group.position}%`} style:width={`${hitWidth}px`}>
  <button
    type="button"
    class="rr-custom-event"
    aria-label={`${groupLabel(group.markers)}: ${first.text}`}
    aria-current={activeMarker ? 'true' : undefined}
    aria-haspopup={stacked ? 'dialog' : undefined}
    aria-expanded={stacked ? expanded : undefined}
    data-marker-key={markerKey(first)}
    on:mousedown|preventDefault
    on:click
    on:mouseenter
    on:mouseleave
    on:focus
    on:blur
  >
    {#each ticks as item (markerKey(item))}
      <span
        class="rr-custom-event__tick"
        class:rr-custom-event__tick--active={item === activeMarker}
        style:background={item.color ?? defaultColor}
      />
    {/each}
    {#if more > 0}
      <span class="rr-custom-event__more" aria-hidden="true">+{more}</span>
    {/if}
  </button>
</div>

<style>
  /* Point markers hang from the track's underside, clear of the activity
     graph and its click marks above it. */
  .rr-custom-event-container {
    position: absolute;
    top: calc(100% + var(--rr-marker-gap));
    height: var(--rr-marker-lane);
    transform: translateX(-50%);
    z-index: 1;
  }

  .rr-custom-event {
    display: flex;
    align-items: flex-start;
    justify-content: center;
    gap: 2px;
    width: 100%;
    height: 100%;
    padding: 0;
    border: 0;
    background: transparent;
    cursor: pointer;
    font: inherit;
    overflow: hidden;
  }
  .rr-custom-event:focus-visible {
    outline: 2px solid rgb(73, 80, 246);
    outline-offset: 2px;
    border-radius: 3px;
  }

  .rr-custom-event__tick {
    flex: none;
    width: 3px;
    height: 10px;
    border-radius: 1.5px;
  }
  /* Height distinguishes the active marker for viewers who cannot distinguish the colors. */
  .rr-custom-event__tick--active { height: 18px; }
  .rr-custom-event__more {
    flex: none;
    margin-left: 1px;
    color: #11103e;
    font-size: 10px;
    font-weight: 700;
    line-height: 10px;
  }
</style>
