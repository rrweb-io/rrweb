<script lang="ts">
  import { createEventDispatcher } from 'svelte';
  import { magnify, stepZoom, zoomChange, type PlayerIcons, type ZoomSelection } from '../features';
  import OptionCheck from './OptionCheck.svelte';
  import ControlPopover from './ControlPopover.svelte';
  import ToolbarSwitch from './ToolbarSwitch.svelte';
  import { keepSliderKeys, type PanelState } from './control-panel';

  export let icons: PlayerIcons;
  export let container: HTMLElement;
  /** The overflow menu's button while zoom is folded into it. */
  export let overflowTrigger: HTMLButtonElement | undefined = undefined;
  export let switchId: string;
  export let panel: PanelState;
  const dispatch = createEventDispatcher<{ zoom: ZoomSelection }>();
  export let maxZoom = 1;
  export let zoom = 1;
  export let trueZoom = 1;
  export let trueSize = false;
  export let zoomAtStart = true;
  export let trueSizeMark = true;
  export let followCursor = true;
  $: canTrueSize = trueSizeMark && trueZoom > 1.005 && trueZoom <= maxZoom;
  // Move focus before a resize removes the True size control.
  let zoomSlider: HTMLInputElement | undefined;
  let trueSizeLabel: HTMLButtonElement | undefined;
  $: if (
    !canTrueSize &&
    trueSizeLabel &&
    (trueSizeLabel.getRootNode() as Document | ShadowRoot).activeElement ===
      trueSizeLabel
  )
    zoomSlider?.focus();
  // A resize or lower zoom limit can move the slider away from True size.
  $: atTrueSize = trueSize && Math.abs(zoom - trueZoom) < 0.005;
  $: trueSizeAt = maxZoom > 1 ? (trueZoom - 1) / (maxZoom - 1) : 0;
  $: maxText = `${Number(maxZoom.toFixed(2))}×`;
  function choose(selection: ZoomSelection) {
    dispatch('zoom', selection);
  }
  // Snap on pointer release so keyboard steps can pass the True size mark.
  let slider: { kind: 'idle' } | { kind: 'dragging'; pointerId: number } = {
    kind: 'idle',
  };
  function press(event: PointerEvent) {
    if (slider.kind === 'idle')
      slider = { kind: 'dragging', pointerId: event.pointerId };
  }
  function slide(value: number) {
    choose(magnify(value / 100));
  }
  function release(event: PointerEvent) {
    if (slider.kind !== 'dragging' || slider.pointerId !== event.pointerId)
      return;
    slider = { kind: 'idle' };
    const ended = Number((event.currentTarget as HTMLInputElement).value) / 100;
    if (canTrueSize && Math.abs(ended - trueZoom) <= (maxZoom - 1) * 0.04)
      choose({ kind: 'true-size' });
  }
  function cancel(event: PointerEvent) {
    if (slider.kind === 'dragging' && slider.pointerId === event.pointerId)
      slider = { kind: 'idle' };
  }
  $: zoomText = atTrueSize
    ? `True size · ${Math.round(trueZoom * 100)}%`
    : zoom === 1
      ? 'Fit'
      : `${Math.round(zoom * 100)}%`;
  $: if (panel.kind === 'closed' || panel.panel !== 'zoom')
    slider = { kind: 'idle' };
  function onZoomSliderKeydown(event: KeyboardEvent) {
    keepSliderKeys(event);
    const increase = event.key === 'ArrowRight' || event.key === 'ArrowUp';
    if (!increase && event.key !== 'ArrowLeft' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const next = stepZoom(zoom, increase ? 1 : -1, maxZoom);
    if (next !== zoom) choose(magnify(next));
  }
</script>

<ControlPopover
  {icons}
  label="Zoom"
  keyShortcuts="Plus = -"
  icon="zoom"
  changed={zoomChange(zoom, trueSize, zoomAtStart)}
  {container}
  {overflowTrigger}
  bind:active={panel}
>
  <p class="rr-control-value" aria-live="polite">
    {zoomText}
  </p>
  <div class="rr-control-range">
    <div class="rr-zoom-track">
      <input
        bind:this={zoomSlider}
        type="range"
        min="100"
        max={maxZoom * 100}
        step="1"
        value={Math.round(zoom * 100)}
        aria-label="Replay zoom"
        aria-valuetext={atTrueSize
          ? 'True size'
          : zoom === 1
            ? 'Fit to screen'
            : `${Math.round(zoom * 100)}% of fitted size`}
        on:pointerdown={press}
        on:pointerup={release}
        on:pointercancel={cancel}
        on:input={(event) => slide(Number(event.currentTarget.value))}
        on:keydown={onZoomSliderKeydown}
      />
      {#if canTrueSize}
        <span
          class="rr-zoom-mark"
          class:covered={atTrueSize}
          aria-hidden="true"
          style:--rr-mark-at={trueSizeAt}
        />
      {/if}
    </div>
    <span class="rr-zoom-max" aria-hidden="true">{maxText}</span>
  </div>
  <ul class="rr-options rr-rows">
    <li>
      <button
        type="button"
        class="rr-option rr-row"
        aria-pressed={zoom === 1 && !atTrueSize}
        on:click={() => choose({ kind: 'fit' })}
        >Fit to screen<OptionCheck /></button
      >
    </li>
    {#if canTrueSize}
      <li>
        <button
          bind:this={trueSizeLabel}
          type="button"
          class="rr-option rr-row"
          aria-pressed={atTrueSize}
          on:click={() => choose({ kind: 'true-size' })}
          >True size <span class="rr-option__note">{Math.round(trueZoom * 100)}%</span
          ><OptionCheck /></button
        >
      </li>
    {/if}
  </ul>
  <div class="rr-rows">
    <label for={switchId + '-follow-cursor'} class="rr-setting rr-row"
      ><span>Follow cursor</span><ToolbarSwitch
        id={switchId + '-follow-cursor'}
        label="Follow cursor"
        bind:checked={followCursor}
      /></label
    >
  </div>
</ControlPopover>

<style>
  .rr-zoom-track {
    position: relative;
    display: flex;
    flex: 1;
    min-width: 0;
  }
  .rr-zoom-track > input { flex: 1; }
  /* A thumb is 14px wide, so its center runs from 7px to 7px short of the end. */
  .rr-zoom-mark {
    position: absolute;
    top: 50%;
    left: calc(7px + var(--rr-mark-at) * (100% - 14px));
    width: 2px;
    height: 12px;
    margin: -6px 0 0 -1px;
    border-radius: 1px;
    background: var(--rr-text);
    pointer-events: none;
  }
  .rr-zoom-mark.covered { visibility: hidden; }
  .rr-zoom-max {
    flex: none;
    color: var(--rr-muted);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
</style>
