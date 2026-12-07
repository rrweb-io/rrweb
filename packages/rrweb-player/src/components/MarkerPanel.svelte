<script lang="ts">
  import { createEventDispatcher } from 'svelte';
  import { groupLabel, isActive, markerAccessibleName, markerKey, markerLabel } from '../timeline-markers';
  import type { ActiveMarker, DisplayTimelineMarker, EditPermissions } from '../timeline-markers';
  import type { PlayerModules } from '../types';

  export let markers: readonly DisplayTimelineMarker[];
  /** Where the panel points, in percent of the timeline. */
  export let position: number;
  /** Hover previews accept the pointer so long notes can be scrolled. */
  export let presentation: 'focused-preview' | 'hovered-preview' | 'list';
  export let active: ActiveMarker;
  export let defaultColor: string;
  export let element: HTMLDivElement | undefined = undefined;
  /** Rows that rename and remove markers, from the editing import. */
  export let editor: NonNullable<PlayerModules['markerEditing']>['PanelRows'] | undefined = undefined;
  export let removable: EditPermissions = { external: false, selection: false };
  /** Whether viewers can rename host markers, through onMarkerChange. */
  export let renamable: EditPermissions = { external: false, selection: false };
  /** A marker to open for editing, as F2 on it asks. */
  export let requestEdit: { kind: 'none' } | { kind: 'requested'; key: string } = { kind: 'none' };
  /** How much higher it sits, above markers placed above the track, in pixels. */
  export let raised = 0;
  $: mode = presentation === 'list' ? ('list' as const) : ('preview' as const);
  $: interactive = presentation !== 'focused-preview';

  const dispatch = createEventDispatcher<{
    choose: DisplayTimelineMarker;
    remove: DisplayTimelineMarker;
    edit: DisplayTimelineMarker;
    rename: { marker: DisplayTimelineMarker; text: string };
  }>();
  $: alignment = position < 20 ? 'left' : position > 80 ? 'right' : 'center';
  // While editing, the panel keeps at least the width it had, so the field
  // never shrinks it.
  let minWidth = 0;
</script>

{#snippet choice(item: DisplayTimelineMarker, keyshortcuts: string | undefined)}
  {#if mode === 'list'}
    <button
      type="button"
      class="rr-custom-event__choice"
      data-marker-key={markerKey(item)}
      aria-label={markerAccessibleName(item)}
      aria-current={isActive(item, active) ? 'true' : undefined}
      aria-keyshortcuts={keyshortcuts}
      on:mousedown|preventDefault
      on:click={() => dispatch('choose', item)}
    >
      <span class="rr-custom-event__choice-tick" style:background={item.color ?? defaultColor} />
      <strong class="rr-custom-event__title">{markerLabel(item)}</strong>
      {#if isActive(item, active)}<span class="rr-custom-event__current">Current</span>{/if}
      <span class="rr-custom-event__text">{item.text}</span>
    </button>
  {:else}
    <div class="rr-custom-event__choice" aria-current={isActive(item, active) ? 'true' : undefined}>
      <span class="rr-custom-event__choice-tick" style:background={item.color ?? defaultColor} />
      <strong class="rr-custom-event__title">{markerLabel(item)}</strong>
      {#if isActive(item, active)}<span class="rr-custom-event__current">Current</span>{/if}
      <span class="rr-custom-event__text">{item.text}</span>
    </div>
  {/if}
{/snippet}

<!-- Keep focus in the panel on press so removing or selecting a marker cannot reopen its preview. -->
<!-- svelte-ignore a11y-no-noninteractive-tabindex a11y-no-static-element-interactions -->
<div
  bind:this={element}
  style:min-width={minWidth > 0 ? `${minWidth}px` : undefined}
  class="rr-custom-event__timeline-marker-panel"
  class:rr-custom-event__timeline-marker-panel--interactive={interactive}
  class:left={alignment === 'left'}
  class:right={alignment === 'right'}
  style:left={`${position}%`}
  style:--rr-marker-raised={raised ? `${raised}px` : undefined}
  role={mode === 'list' ? 'dialog' : 'tooltip'}
  aria-label={groupLabel(markers)}
  tabindex={mode === 'list' ? -1 : undefined}
  on:mouseenter
  on:mousemove
  on:mouseleave
>
  {#if editor}
    <svelte:component
      this={editor}
      bind:minWidth
      {markers}
      {mode}
      {element}
      {active}
      {defaultColor}
      {removable}
      {renamable}
      {requestEdit}
      {choice}
      on:edit
      on:rename
      on:remove
    />
  {:else}
    {#each markers as item (markerKey(item))}
      <div class="rr-custom-event__row" class:rr-custom-event__row--current={isActive(item, active)}>
        {@render choice(item, undefined)}
      </div>
    {/each}
  {/if}
</div>

<style>
  /* One panel for every marker, a fixed gap above the track, clear of the
     playhead and the ends of a range. It is as wide as its content, up to the
     player's limit. */
  .rr-custom-event__timeline-marker-panel {
    position: absolute;
    bottom: calc(100% + var(--rr-marker-panel-gap) + var(--rr-marker-raised, 0px));
    transform: translateX(-50%);
    z-index: 5;
    width: max-content;
    max-width: var(--rr-timeline-marker-panel-width, 280px);
    max-height: var(--rr-timeline-marker-panel-height, 240px);
    overflow-y: auto;
    box-sizing: border-box;
    padding: 4px;
    border-radius: 6px;
    /* A host's translucent color shows the blur behind it. */
    background: var(--rrweb-player-tooltip, #242936);
    backdrop-filter: blur(24px);
    -webkit-backdrop-filter: blur(24px);
    /* A thin light scrollbar inside the dark panel, on a clear track. */
    scrollbar-width: thin;
    scrollbar-color: rgba(255, 255, 255, 0.4) transparent;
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

  .rr-custom-event__timeline-marker-panel :global(.rr-custom-event__row) { position: relative; border-radius: 4px; }
  .rr-custom-event__timeline-marker-panel :global(.rr-custom-event__row + .rr-custom-event__row) { margin-top: 2px; }
  .rr-custom-event__timeline-marker-panel :global(.rr-custom-event__row:hover),
  .rr-custom-event__timeline-marker-panel :global(.rr-custom-event__row:focus-within) { background: #343a49; }
  .rr-custom-event__timeline-marker-panel :global(.rr-custom-event__row--current),
  .rr-custom-event__timeline-marker-panel :global(.rr-custom-event__row--current:hover),
  .rr-custom-event__timeline-marker-panel :global(.rr-custom-event__row--current:focus-within) { background: #4b5366; }
  .rr-custom-event__timeline-marker-panel :global(.rr-custom-event__choice) {
    display: grid;
    grid-template-columns: 3px minmax(0, 1fr) auto;
    grid-template-areas: 'tick title pill' 'tick text text';
    align-items: center;
    column-gap: 8px;
    row-gap: 2px;
    width: 100%;
    box-sizing: border-box;
    border: 0;
    border-radius: 4px;
    padding: 8px;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
  }
  .rr-custom-event__timeline-marker-panel :global(button.rr-custom-event__choice) { cursor: pointer; }
  /* The stronger fill distinguishes the current marker without relying on color. */
  .rr-custom-event__timeline-marker-panel :global(.rr-custom-event__choice-tick) {
    grid-area: tick;
    align-self: stretch;
    border-radius: 2px;
  }
  .rr-custom-event__timeline-marker-panel :global(.rr-custom-event__title) {
    grid-area: title;
    min-width: 0;
    font-size: 14px;
    font-weight: 600;
    line-height: 20px;
  }
  .rr-custom-event__timeline-marker-panel :global(.rr-custom-event__text) {
    grid-area: text;
    min-width: 0;
    font-size: 13px;
    line-height: 18px;
    white-space: pre-wrap;
  }
  .rr-custom-event__timeline-marker-panel :global(.rr-custom-event__current) {
    grid-area: pill;
    padding: 2px 8px;
    border-radius: 9px;
    background: #fff;
    color: #242936;
    font-size: 11px;
    font-weight: 600;
    line-height: 14px;
  }
  .rr-custom-event__timeline-marker-panel :global(.rr-custom-event__choice:focus-visible) {
    outline: 2px solid var(--rr-focus, rgb(73, 80, 246));
    outline-offset: -2px;
  }
</style>
