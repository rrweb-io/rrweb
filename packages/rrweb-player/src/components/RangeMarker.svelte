<script lang="ts">
  import { afterUpdate, createEventDispatcher } from 'svelte';
  import { isActive, markerAccessibleName, markerKey, textOn, shortcutsOf } from '../timeline-markers';
  import type { ActiveMarker, DisplayTimelineMarker } from '../timeline-markers';

  export let marker: DisplayTimelineMarker;
  /** Where the range starts and ends, in percent of the timeline. */
  export let start: number;
  export let end: number;
  /** Where it sits in the rows below the track, in pixels. */
  export let top: number;
  export let active: ActiveMarker;
  export let defaultColor: string;
  export let movable: boolean;
  /** Whether its ends can be dragged; a short range keeps only its bar. */
  export let resizable = true;
  export let removable = false;
  export let renamable = false;

  $: isCurrent = isActive(marker, active);
  $: color = marker.color ?? defaultColor;
  // The browser resolves any CSS color to rgb(), so read the drawn bar,
  // seen over the controls' surface where it is translucent. The probe
  // resolves the surface the same way.
  let bar: HTMLSpanElement;
  let surfaceProbe: HTMLSpanElement;
  let tone: ReturnType<typeof textOn> = 'unknown';
  afterUpdate(() => {
    const style = getComputedStyle(bar);
    const surface = getComputedStyle(surfaceProbe).color || '#fff';
    const drawn = textOn(style.backgroundColor, surface);
    const next = drawn === 'unknown' ? textOn(color, surface) : drawn;
    if (next !== tone) tone = next;
  });
  const EDGES = ['start', 'end'] as const;
  const dispatch = createEventDispatcher<{
    grab: { part: 'start' | 'end' | 'bar'; event: PointerEvent };
  }>();
  function grab(part: 'start' | 'end' | 'bar', event: PointerEvent) {
    if (movable) dispatch('grab', { part, event });
  }
</script>

<div
  class="rr-custom-event-container rr-custom-event-container--range"
  style:left={`${start}%`}
  style:width={`${end - start}%`}
  style:top={`${top}px`}
>
  <button
    type="button"
    class="rr-custom-event"
    class:rr-custom-event--movable={movable}
    aria-label={markerAccessibleName(marker)}
    title=""
    aria-current={isCurrent ? 'true' : undefined}
    aria-keyshortcuts={shortcutsOf(removable, renamable)}
    data-marker-key={markerKey(marker)}
    data-marker-start={marker.timeOffset}
    on:pointerdown={(event) => grab('bar', event)}
    on:mousedown|preventDefault
    on:click
    on:mouseenter
    on:mouseleave
    on:focus
    on:blur
  >
    <span
      bind:this={bar}
      class="rr-custom-event__range"
      class:rr-custom-event__range--active={isCurrent}
      style:background={color}
    />
    <span
      class="rr-custom-event__range-title"
      class:rr-custom-event__range-title--dark={tone === 'dark'}
      aria-hidden="true"
    >{marker.text}</span>
    <span bind:this={surfaceProbe} class="rr-custom-event__surface" aria-hidden="true" />
  </button>
  {#if movable && resizable}
    {#each EDGES as edge}
      <!-- The range button provides the keyboard target for the pointer handles. -->
      <span
        class="rr-custom-event__edge rr-custom-event__edge--{edge}"
        aria-hidden="true"
        on:pointerdown={(event) => grab(edge, event)}
      />
    {/each}
  {/if}
</div>

<style>
  .rr-custom-event-container {
    position: absolute;
    height: 14px;
    min-width: 8px;
    z-index: 1;
  }

  .rr-custom-event {
    display: block;
    position: relative;
    width: 100%;
    height: 100%;
    padding: 0;
    border: 0;
    background: transparent;
    cursor: pointer;
  }
  /* The invisible band enlarges the hit area around the range bar. */
  .rr-custom-event::before {
    content: '';
    position: absolute;
    inset: -3px 0;
  }
  .rr-custom-event--movable { cursor: grab; touch-action: pan-y; }
  .rr-custom-event:focus-visible {
    outline: 2px solid rgb(73, 80, 246);
    outline-offset: 2px;
    border-radius: 3px;
  }

  /* Inset a pixel at each end, so ranges that meet still read as two. */
  .rr-custom-event__range {
    position: absolute;
    left: 1px;
    right: 1px;
    top: 0;
    height: 100%;
    border-radius: 2px;
  }
  .rr-custom-event__range--active { top: -2px; height: calc(100% + 4px); border-radius: 3px; }
  /* The title runs along the bar and ends in an ellipsis where the bar does. */
  .rr-custom-event__range-title {
    position: absolute;
    left: 4px;
    right: 4px;
    top: 0;
    overflow: hidden;
    color: #fff;
    font-size: 10px;
    line-height: 14px;
    text-align: left;
    text-overflow: ellipsis;
    text-shadow: 0 0 2px rgba(0, 0, 0, 0.6);
    white-space: nowrap;
    pointer-events: none;
  }
  .rr-custom-event__surface { display: none; color: var(--rr-surface, #fff); }
  .rr-custom-event__range-title--dark { color: #1a1a1a; text-shadow: none; }

  .rr-custom-event__edge {
    position: absolute;
    top: -3px;
    width: 8px;
    height: calc(100% + 6px);
    cursor: ew-resize;
    touch-action: pan-y;
    z-index: 1;
  }
  /* Inside the bar, so the ends of ranges that meet never overlap. */
  .rr-custom-event__edge--start { left: 0; }
  .rr-custom-event__edge--end { right: 0; }
</style>
