<script context="module" lang="ts">
  export type PreviewTitle = { kind: 'none' } | { kind: 'chapter'; text: string };
</script>

<script lang="ts">
  import { afterUpdate, onMount } from 'svelte';
  import { formatTime } from '../utils';
  export let time: number;
  /** Where that time sits on the timeline, from 0 to 1. */
  export let position: number;
  /** How far the line runs below the track, as a CSS length. */
  export let below = '10px';
  export let title: PreviewTitle = { kind: 'none' };
  $: titleText = title.kind === 'chapter' && title.text ? title.text : '';
  export let showTime = true;

  // Clamp the label within the track near either end.
  let line: HTMLDivElement;
  let box: HTMLSpanElement | undefined;
  // An unmeasured track has no usable bounds for the label.
  let geometry:
    | { kind: 'unmeasured' }
    | { kind: 'measured'; track: number; half: number } = { kind: 'unmeasured' };
  function measure() {
    const track = line?.parentElement?.clientWidth;
    if (!track) {
      if (geometry.kind !== 'unmeasured') geometry = { kind: 'unmeasured' };
      return;
    }
    const half = box ? box.offsetWidth / 2 : 0;
    if (geometry.kind === 'unmeasured' || geometry.track !== track || geometry.half !== half)
      geometry = { kind: 'measured', track, half };
  }
  onMount(() => {
    const parent = line.parentElement;
    if (!parent || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    return () => observer.disconnect();
  });
  // The preview label mounts only while it has a title or time to show.
  function observeBox(node: HTMLElement) {
    if (typeof ResizeObserver === 'undefined') return {};
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return { destroy: () => observer.disconnect() };
  }
  afterUpdate(measure);
  $: inward =
    geometry.kind === 'measured'
      ? Math.max(0, geometry.half - position * geometry.track) +
        Math.min(0, geometry.track - position * geometry.track - geometry.half)
      : 0;
</script>

<div
  bind:this={line}
  class="rr-seek-preview"
  aria-hidden="true"
  style:left={`${100 * position}%`}
  style:bottom={`calc(-1 * (${below}))`}
>
  {#if showTime || titleText}
    <span
      bind:this={box}
      use:observeBox
      class="rr-seek-preview__box"
      style:transform={inward ? `translateX(calc(-50% + ${inward}px))` : undefined}
      style:max-width={geometry.kind === 'measured' ? `${geometry.track}px` : undefined}
    >{#if titleText}<span class="rr-seek-preview__title">{titleText}</span>{/if}{#if titleText && showTime}<span
        aria-hidden="true">&nbsp;·&nbsp;</span>{/if}{#if showTime}<span
        class="rr-seek-preview__time">{formatTime(time)}</span>{/if}</span>
  {/if}
</div>

<style>
  .rr-seek-preview {
    position: absolute;
    top: -10px;
    width: 0;
    pointer-events: none;
    z-index: 3;
  }
  .rr-seek-preview::before {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    border-left: 1px dashed var(--rr-text, #11103e);
    opacity: 0.6;
  }
  .rr-seek-preview__box {
    position: absolute;
    bottom: calc(100% + 4px);
    left: 0;
    transform: translateX(-50%);
    padding: 2px 6px;
    border-radius: 4px;
    background: var(--rr-text, #11103e);
    color: var(--rr-surface, #fff);
    font: 11px/16px system-ui, sans-serif;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    display: flex;
    box-sizing: border-box;
  }
  .rr-seek-preview__title { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .rr-seek-preview__time { flex: none; }
</style>
