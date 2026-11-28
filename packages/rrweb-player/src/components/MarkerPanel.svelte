<script lang="ts">
  import { createEventDispatcher } from 'svelte';
  import { groupLabel, isActive, markerKey, markerLabel } from '../timeline-markers';
  import type { ActiveMarker, DisplayTimelineMarker } from '../timeline-markers';

  export let markers: readonly DisplayTimelineMarker[];
  /** Where the panel points, in percent of the timeline. */
  export let position: number;
  /** Hover previews accept the pointer so long notes can be scrolled. */
  export let presentation: 'focused-preview' | 'hovered-preview' | 'list';
  export let active: ActiveMarker;
  export let defaultColor: string;
  export let element: HTMLDivElement | undefined = undefined;
  $: mode = presentation === 'list' ? 'list' : 'preview';
  $: interactive = presentation !== 'focused-preview';

  const dispatch = createEventDispatcher<{ choose: DisplayTimelineMarker }>();
  $: alignment = position < 20 ? 'left' : position > 80 ? 'right' : 'center';
</script>

<!-- Keep focus in the list on press so selecting a marker cannot reopen its preview. -->
<!-- svelte-ignore a11y-no-noninteractive-tabindex a11y-no-static-element-interactions -->
<div
  bind:this={element}
  class="rr-custom-event__timeline-marker-panel"
  class:rr-custom-event__timeline-marker-panel--interactive={interactive}
  class:left={alignment === 'left'}
  class:right={alignment === 'right'}
  style:left={`${position}%`}
  role={mode === 'list' ? 'dialog' : 'tooltip'}
  aria-label={groupLabel(markers)}
  tabindex={mode === 'list' ? -1 : undefined}
  on:mouseenter
  on:mouseleave
>
  {#if markers.length === 1}<strong>{groupLabel(markers)}</strong>{/if}
  {#if markers.length === 1 && mode === 'preview'}
    <span class="rr-custom-event__text">{markers[0].text}</span>
  {:else}
    {#each markers as item (markerKey(item))}
      {#if mode === 'list'}
        <button
          type="button"
          class="rr-custom-event__choice"
          data-marker-key={markerKey(item)}
          aria-label={`${markerLabel(item)}: ${item.text}`}
          aria-current={isActive(item, active) ? 'true' : undefined}
          on:mousedown|preventDefault
          on:click={() => dispatch('choose', item)}
        >
          <span class="rr-custom-event__choice-tick" style:background={item.color ?? defaultColor} />
          <span class="rr-custom-event__choice-text">
            <strong>{markerLabel(item)}</strong>
            <span class="rr-custom-event__text">{item.text}</span>
          </span>
          {#if isActive(item, active)}<span class="rr-custom-event__current">Current</span>{/if}
        </button>
      {:else}
        <div class="rr-custom-event__choice" aria-current={isActive(item, active) ? 'true' : undefined}>
          <span class="rr-custom-event__choice-tick" style:background={item.color ?? defaultColor} />
          <span class="rr-custom-event__choice-text">
            <strong>{markerLabel(item)}</strong>
            <span class="rr-custom-event__text">{item.text}</span>
          </span>
          {#if isActive(item, active)}<span class="rr-custom-event__current">Current</span>{/if}
        </div>
      {/if}
    {/each}
  {/if}
</div>

<style>
  /* One panel for every marker, a fixed gap above the track, clear of the
     playhead and the ends of a range. */
  .rr-custom-event__timeline-marker-panel {
    position: absolute;
    bottom: calc(100% + var(--rr-marker-panel-gap));
    transform: translateX(-50%);
    z-index: 5;
    width: var(--rr-timeline-marker-panel-width, 280px);
    max-height: var(--rr-timeline-marker-panel-height, 240px);
    overflow-y: auto;
    box-sizing: border-box;
    padding: 12px 14px;
    border-radius: 6px;
    background: #242936;
    color: #fff;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.2);
    font: 14px/1.5 system-ui, sans-serif;
    text-align: left;
    white-space: normal;
    overflow-wrap: anywhere;
    /* A preview never takes the pointer from what is under it. */
    pointer-events: none;
  }
  .rr-custom-event__timeline-marker-panel--interactive { pointer-events: auto; }
  .rr-custom-event__timeline-marker-panel.left { transform: none; }
  .rr-custom-event__timeline-marker-panel.right { transform: translateX(-100%); }

  .rr-custom-event__timeline-marker-panel strong { display: block; margin-bottom: 4px; }
  .rr-custom-event__text { display: block; white-space: pre-wrap; }

  .rr-custom-event__choice {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: start;
    gap: 8px;
    width: 100%;
    box-sizing: border-box;
    border: 0;
    border-radius: 3px;
    padding: 8px;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
  }
  button.rr-custom-event__choice { cursor: pointer; }
  .rr-custom-event__choice + .rr-custom-event__choice { margin-top: 4px; }
  button.rr-custom-event__choice:hover,
  button.rr-custom-event__choice:focus-visible { background: #343a49; }
  /* The stronger fill distinguishes the current marker without relying on color. */
  .rr-custom-event__choice[aria-current='true'] { background: #4b5366; }
  .rr-custom-event__choice-tick {
    width: 4px;
    height: 16px;
    margin-top: 3px;
    border-radius: 2px;
  }
  .rr-custom-event__current {
    padding: 0 6px;
    border-radius: 9px;
    background: #fff;
    color: #242936;
    font-size: 12px;
    font-weight: 600;
    line-height: 18px;
  }
</style>
