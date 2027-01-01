<script lang="ts">
  import { formatTime } from '../utils';
  export let time: number;
  /** Where that time sits on the timeline, from 0 to 1. */
  export let position: number;
  /** The chapter there. */
  export let title: string | undefined = undefined;
  export let showTime = true;
</script>

<div class="rr-seek-preview" aria-hidden="true" style:--rr-at={position}>
  {#if showTime || title}
    <span class="rr-seek-preview__box"
    >{#if title}<span class="rr-seek-preview__title">{title}</span>{/if}{#if title && showTime}<span
        aria-hidden="true">&nbsp;·&nbsp;</span>{/if}{#if showTime}<span
        class="rr-seek-preview__time">{formatTime(time)}</span>{/if}</span>
  {/if}
</div>

<style>
  .rr-seek-preview {
    position: absolute;
    top: -10px;
    bottom: -10px;
    left: 0;
    right: 0;
    container-type: inline-size;
    pointer-events: none;
    z-index: 3;
  }
  .rr-seek-preview::before {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    left: calc(var(--rr-at) * 100%);
    border-left: 1px dashed var(--rr-text, #11103e);
    opacity: 0.6;
  }
  .rr-seek-preview__box {
    position: absolute;
    bottom: calc(100% + 4px);
    left: calc(var(--rr-at) * 100%);
    max-width: 100cqw;
    /* Centered on the line, and kept within the track near either end. */
    transform: translateX(clamp(-100cqw * var(--rr-at), -50%, 100cqw * (1 - var(--rr-at)) - 100%));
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
