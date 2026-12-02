<script lang="ts">
  import { createEventDispatcher } from 'svelte';
  import { groupLabel, isActive, markerAccessibleName, markerKey, markerTimeDescription, stackTicks, stackWidth, ticksShown, shortcutsOf } from '../timeline-markers';
  import type { ActiveMarker, TimelineMarkerGroup } from '../timeline-markers';

  export let group: TimelineMarkerGroup;
  export let hitWidth: number;
  export let active: ActiveMarker;
  export let defaultColor: string;
  export let expanded: boolean;
  export let removable = false;
  export let renamable = false;
  export let adjustable = false;
  /** Where the stack sits: below the track, on it, or above it. */
  export let placement: 'below' | 'track' | 'above' | 'ranges' = 'below';

  $: first = group.markers[0];
  $: stacked = group.markers.length > 1;
  $: accessibleName = stacked
    ? [
        `${groupLabel(group.markers)}: ${first.text}${first.label ? ` (${first.label})` : ''}`,
        markerTimeDescription(first),
        ...group.markers.slice(1).map(markerAccessibleName),
      ].join('. ')
    : markerAccessibleName(first);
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
  const edges = ['start', 'end'] as const;
  const dispatch = createEventDispatcher<{ grab: { part: typeof edges[number] | 'bar'; event: PointerEvent } }>();
</script>

<div
  class="rr-custom-event-container rr-custom-event-container--{placement}"
  style:left={`${group.position}%`}
  style:width={`${hitWidth}px`}
>
  <button
    type="button"
    class="rr-custom-event"
    class:rr-custom-event--movable={adjustable}
    aria-label={accessibleName}
    title=""
    aria-current={activeMarker ? 'true' : undefined}
    aria-haspopup={stacked ? 'dialog' : undefined}
    aria-expanded={stacked ? expanded : undefined}
    aria-keyshortcuts={shortcutsOf(removable, renamable)}
    data-marker-key={markerKey(first)}
    data-marker-start={first.timeOffset}
    on:mousedown|preventDefault
    on:pointerdown={(event) => { if (adjustable) dispatch('grab', { part: 'bar', event }); }}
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
        class:rr-custom-event__tick--dot={item.display === 'dot'}
        style:background={item.color ?? defaultColor}
      />
    {/each}
    {#if more > 0}
      <span class="rr-custom-event__more" aria-hidden="true">+{more}</span>
    {/if}
  </button>
  {#if adjustable}
    {#each edges as part}
      <span
        class="rr-custom-event__stretch rr-custom-event__stretch--{part}"
        aria-hidden="true"
        on:pointerdown={(event) => dispatch('grab', { part, event })}
      />
    {/each}
  {/if}
</div>

<style>
  .rr-custom-event__stretch {
    position: absolute;
    top: 50%;
    width: 5px;
    height: 12px;
    margin-top: -6px;
    border: 1px solid var(--rr-muted, #6b7280);
    border-radius: 2px;
    background: var(--rr-surface, #fff);
    cursor: ew-resize;
    touch-action: pan-y;
    opacity: 0;
    z-index: 2;
  }
  .rr-custom-event__stretch--start { right: calc(50% + 4px); }
  .rr-custom-event__stretch--end { left: calc(50% + 4px); }
  .rr-custom-event.rr-custom-event--movable { cursor: grab; touch-action: pan-y; }
  .rr-custom-event-container:hover .rr-custom-event__stretch,
  .rr-custom-event-container:focus-within .rr-custom-event__stretch { opacity: 1; }
  .rr-custom-event-container {
    position: absolute;
    top: calc(100% + var(--rr-marker-gap));
    height: var(--rr-marker-lane);
    transform: translateX(-50%);
    z-index: 1;
  }
  .rr-custom-event-container--track {
    top: 50%;
    height: 18px;
    transform: translate(-50%, -50%);
    z-index: 2;
  }
  .rr-custom-event-container--track .rr-custom-event { align-items: center; }
  .rr-custom-event-container--track .rr-custom-event__tick--dot { margin-top: 0; }
  .rr-custom-event-container--ranges {
    top: calc(100% + var(--rr-marker-gap) + var(--rr-marker-lane));
    height: var(--rr-range-row);
    z-index: 2;
  }
  .rr-custom-event-container--ranges .rr-custom-event { align-items: center; }
  .rr-custom-event-container--ranges .rr-custom-event__tick--dot { margin-top: 0; }
  .rr-custom-event-container--above {
    top: auto;
    bottom: calc(100% + var(--rr-marker-gap) + var(--rr-chapter-titles, 0px));
    height: 20px;
  }
  .rr-custom-event-container--above .rr-custom-event { align-items: flex-end; }
  .rr-custom-event-container--above .rr-custom-event__tick--dot { margin: 0 0 1px; }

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
  .rr-custom-event__tick--dot { width: 7px; height: 7px; margin-top: 1px; border-radius: 50%; }
  .rr-custom-event__tick--dot.rr-custom-event__tick--active { width: 10px; height: 10px; }
  .rr-custom-event__more {
    flex: none;
    margin-left: 1px;
    color: #11103e;
    font-size: 10px;
    font-weight: 700;
    line-height: 10px;
  }
</style>
