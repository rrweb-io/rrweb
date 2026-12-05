<script context="module" lang="ts">
  export type MarkerEdge = 'start' | 'end';
  export const POINT_HANDLE_OFFSET_PX = 4;
  export const POINT_HANDLE_WIDTH_PX = 7;
</script>

<script lang="ts">
  export let outside: boolean;
  export let grab: (edge: MarkerEdge, event: PointerEvent) => void;

  const edges: MarkerEdge[] = ['start', 'end'];
</script>

{#each edges as edge}
  <!-- The marker button provides the keyboard target for these pointer handles. -->
  <span
    class={outside ? `rr-custom-event__stretch rr-custom-event__stretch--${edge}` : `rr-custom-event__edge rr-custom-event__edge--${edge}`}
    style:--rr-point-handle-offset={outside ? `${POINT_HANDLE_OFFSET_PX}px` : undefined}
    style:--rr-point-handle-width={outside ? `${POINT_HANDLE_WIDTH_PX}px` : undefined}
    aria-hidden="true"
    on:pointerdown={(event) => grab(edge, event)}
  />
{/each}

<style>
  .rr-custom-event__edge,
  .rr-custom-event__stretch {
    position: absolute;
    cursor: ew-resize;
    touch-action: pan-y;
  }
  .rr-custom-event__edge {
    top: -3px;
    width: min(8px, calc(100% / 3));
    height: calc(100% + 6px);
    z-index: 1;
  }
  /* The center remains draggable and handles of adjacent ranges stay separate. */
  .rr-custom-event__edge--start { left: 0; }
  .rr-custom-event__edge--end { right: 0; }

  .rr-custom-event__stretch {
    top: 50%;
    box-sizing: border-box;
    width: var(--rr-point-handle-width);
    height: 14px;
    margin-top: -6px;
    border: 1px solid var(--rr-muted, #6b7280);
    border-radius: 2px;
    background: var(--rr-surface, #fff);
    opacity: 0;
    z-index: 2;
  }
  .rr-custom-event__stretch--start { right: calc(50% + var(--rr-point-handle-offset)); }
  .rr-custom-event__stretch--end { left: calc(50% + var(--rr-point-handle-offset)); }
  :global(.rr-custom-event-container:hover) .rr-custom-event__stretch,
  :global(.rr-custom-event-container:focus-within) .rr-custom-event__stretch { opacity: 1; }
</style>
