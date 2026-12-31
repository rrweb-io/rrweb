<script context="module" lang="ts">
  let nextPopover = 0;
  export function popoverTriggers(root: ParentNode, panel: string) {
    return Array.from(
      root.querySelectorAll<HTMLElement>(
        `.rr-toolbar__control[data-rr-panel="${panel}"]`,
      ),
    ).map((trigger) =>
      // A control folded into the overflow menu is reached through it.
      trigger.hasAttribute('data-rr-overflowed')
        ? (trigger
            .closest('.rr-toolbar')
            ?.querySelector<HTMLElement>('button[data-rr-panel="more"]') ??
          trigger)
        : trigger,
    );
  }
  export function inPopover(element: Element, panel: string): boolean {
    return element.closest(`[data-rr-panel="${panel}"]`) !== null;
  }
  export function openPopovers(root: ParentNode): Element[] {
    return Array.from(
      root.querySelectorAll('.rr-control-panel, .rr-start-tooltip'),
    );
  }
</script>

<script lang="ts">
  import { popupPosition, observeAnchor } from './popover-position';
  import { flushSync, onDestroy, onMount } from 'svelte';
  import ControlIcon from './ControlIcon.svelte';
  import { replayTookFocus } from './replay-focus';

  import type { PlayerIcons } from '../features';
  import type { Panel, PanelState } from './control-panel';
  export let icons: PlayerIcons = {};
  export let label: string;
  export let keyShortcuts: string | undefined = undefined;
  export let icon: Panel;
  /**
   * The control's value while it differs from the default, such as a speed
   * other than 1×. The button then stands out and describes the value.
   */
  export let changed: string | undefined = undefined;
  const changedId = `rr-control-changed-${++nextPopover}`;
  export let active: PanelState = { kind: 'closed' };
  $: open = active.kind !== 'closed' && active.panel === icon;
  $: pinned = open && active.kind === 'pinned';
  function openAs(kind: 'hover' | 'pinned') {
    active = { kind, panel: icon };
  }
  function close() {
    if (active.kind !== 'closed' && active.panel === icon)
      active = { kind: 'closed' };
  }
  export let container: HTMLElement;
  export let trigger: HTMLButtonElement | undefined = undefined;
  /**
   * The overflow menu's button, set while this control is folded into it.
   * The panel then opens from that button and returns focus to it.
   */
  export let overflowTrigger: HTMLButtonElement | undefined = undefined;
  $: anchor = overflowTrigger ?? trigger;
  let panel: HTMLDivElement;
  let placement: ReturnType<typeof popupPosition> | undefined;

  export function focus() {
    anchor?.focus();
  }
  function getActiveElement() {
    return (anchor?.getRootNode() as Document | ShadowRoot | undefined)?.activeElement;
  }
  function openOnHover(event: PointerEvent) {
    if (icon === 'more' || event.pointerType !== 'mouse' || active.kind === 'pinned')
      return;
    openAs('hover');
  }
  // Use pointer coordinates to recognise a crossing between the trigger and
  // panel. The path between them tapers from the button's far corners to the
  // panel's near ones, so the pointer can head diagonally from the button's edge.
  function overPopover(event: PointerEvent) {
    if (!anchor) return false;
    const { clientX: x, clientY: y } = event;
    const within = (box: DOMRect) =>
      x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    const button = anchor.getBoundingClientRect();
    if (within(button)) return true;
    if (!panel) return false;
    const box = panel.getBoundingClientRect();
    if (within(box)) return true;
    const below = box.top >= button.bottom;
    const near = below ? box.top : box.bottom;
    const far = below ? button.top : button.bottom;
    if (y < Math.min(near, far) || y > Math.max(near, far)) return false;
    const share = (y - near) / (far - near);
    return (
      x >= box.left + share * (button.left - box.left) &&
      x <= box.right + share * (button.right - box.right)
    );
  }
  function closeAfterHover(event: PointerEvent) {
    if (
      open &&
      !pinned &&
      event.pointerType === 'mouse' &&
      !overPopover(event)
    )
      close();
  }
  function pinOnFocus() {
    if (open && !pinned) openAs('pinned');
  }
  function position() {
    if (container && anchor)
      placement = popupPosition(container, anchor, 256);
  }
  function observe(_node: HTMLElement, current: HTMLButtonElement | undefined) {
    let observation = current && observeAnchor(container, current, position);
    return {
      update(next: HTMLButtonElement | undefined) {
        observation?.destroy();
        observation = next && observeAnchor(container, next, position);
      },
      destroy() {
        observation?.destroy();
      },
    };
  }
  // A folded panel opens from the overflow menu's button, wherever it is in the
  // page. Tab leaves it as if it followed that button, and closes it so that
  // the next Tab does not come back in.
  function leaveFolded(event: KeyboardEvent) {
    if (!overflowTrigger || event.key !== 'Tab' || event.defaultPrevented) return;
    if (event.ctrlKey || event.metaKey) return;
    const stops = panel.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), a[href]',
    );
    const leaves = event.shiftKey
      ? event.target === panel || event.target === stops[0]
      : event.target === stops[stops.length - 1];
    if (!leaves) return;
    // Forward, the browser then moves on from the button.
    if (event.shiftKey) event.preventDefault();
    overflowTrigger.focus();
    flushSync(close);
  }
  function click() {
    if (pinned) {
      // The press kept focus where it was, which may be the replay.
      anchor?.focus();
      close();
      return;
    }
    flushSync(() => openAs('pinned'));
    panel?.focus({ preventScroll: true });
  }
  function backToMore() {
    const toolbar = overflowTrigger?.parentElement;
    flushSync(() => (active = { kind: 'pinned', panel: 'more' }));
    toolbar
      ?.querySelector<HTMLButtonElement>(`[data-rr-overflow-panel="${icon}"]`)
      ?.focus();
  }
  // Set by presses on the trigger or panel. Inside a closed shadow root the
  // document cannot see where a press landed, so it checks this instead.
  let insidePress: Event | undefined;
  const markInside = (event: Event) => {
    insidePress = event;
  };
  function outside(event: PointerEvent) {
    if (!open || event === insidePress) return;
    const path = event.composedPath();
    if ((!anchor || !path.includes(anchor)) && !path.includes(panel)) close();
  }
  const fromReplay = replayTookFocus();
  function closeOnBlur(event: FocusEvent) {
    if (fromReplay(event)) return;
    const next = event.relatedTarget;
    if (
      !(next instanceof Node) ||
      (!panel?.contains(next) && !anchor?.contains(next))
    )
      close();
  }
  // A folded panel opens from the overflow menu's button, so focus leaving
  // that button closes it as focus leaving its own trigger would.
  let watched: HTMLElement | undefined;
  function watchAnchor(next: HTMLElement | undefined) {
    if (next === watched) return;
    watched?.removeEventListener('focusout', closeOnBlur);
    watched = next;
    watched?.addEventListener('focusout', closeOnBlur);
  }
  $: watchAnchor(open && overflowTrigger ? overflowTrigger : undefined);
  onDestroy(() => watchAnchor(undefined));
  function escape(event: KeyboardEvent) {
    if (!open || event.key !== 'Escape' || event.defaultPrevented) return;
    const activeElement = getActiveElement();
    const focusInPanel = panel?.contains(activeElement ?? null);
    if (focusInPanel || activeElement === anchor) event.preventDefault();
    if (focusInPanel) anchor?.focus();
    close();
  }
  // Listen on the document the player is in, which is not this bundle's own
  // document when a page mounts the player into a same-origin iframe.
  onMount(() => {
    const doc = container.ownerDocument;
    doc.addEventListener('pointerdown', outside);
    doc.addEventListener('keydown', escape);
    doc.addEventListener('pointermove', closeAfterHover);
    return () => {
      doc.removeEventListener('pointerdown', outside);
      doc.removeEventListener('keydown', escape);
      doc.removeEventListener('pointermove', closeAfterHover);
    };
  });
</script>

<button
  type="button"
  class="rr-toolbar__control"
  bind:this={trigger}
  data-rr-overflowed={overflowTrigger ? '' : undefined}
  aria-hidden={overflowTrigger ? 'true' : undefined}
  tabindex={overflowTrigger ? -1 : undefined}
  on:pointerdown={markInside}
  aria-label={label}
  aria-keyshortcuts={keyShortcuts}
  aria-describedby={changed ? changedId : undefined}
  data-rr-panel={icon}
  data-rr-changed={changed ? '' : undefined}
  aria-haspopup="dialog"
  aria-expanded={open}
  class:active={open}
  on:pointerenter={openOnHover}
  on:pointerleave={closeAfterHover}
  on:mousedown={(event) => {
    if (pinned) event.preventDefault();
  }}
  on:click={click}
  on:focusout={closeOnBlur}
>
  {#if icon === 'more'}<slot name="trigger" />{:else}<ControlIcon {icons} name={icon} />{/if}
</button>
{#if changed}<span id={changedId} hidden>{changed}</span>{/if}
{#if open}
  <div
    class="rr-control-panel"
    bind:this={panel}
    on:pointerdown={markInside}
    use:observe={anchor}
    on:keydown={leaveFolded}
    role="dialog"
    aria-label={label}
    data-rr-panel={icon}
    tabindex="-1"
    style:left={placement && `${placement.left}px`}
    style:bottom={placement?.bottom === undefined ? undefined : `${placement.bottom}px`}
    style:top={placement?.top === undefined ? undefined : `${placement.top}px`}
    style:width={placement && `${placement.width}px`}
    style:max-height={placement && `${placement.maxHeight}px`}
    on:pointerleave={closeAfterHover}
    on:focusin={pinOnFocus}
    on:focusout={closeOnBlur}
  >
    <div class="rr-control-panel__header">
      {#if overflowTrigger}
        <button
          type="button"
          class="rr-toolbar__control rr-control-panel__back"
          aria-label="Back to replay controls"
          on:mousedown|preventDefault
          on:click={backToMore}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
            stroke="currentColor" stroke-width="1.75" stroke-linecap="round"
            stroke-linejoin="round" aria-hidden="true">
            <path d="M10 4 6 8l4 4" />
          </svg>
        </button>
      {/if}
      <h3>{label}</h3>
    </div>
    <div class="rr-control-panel__body"><slot /></div>
  </div>
{/if}

<style>
  .rr-control-panel {
    position: absolute;
    z-index: 50;
    box-sizing: border-box;
    overflow-y: auto;
    border: 1px solid var(--rr-line);
    border-radius: 8px;
    background: var(--rr-overlay);
    color: var(--rr-text);
    box-shadow: 0 8px 24px #11103e24;
    font: 12px/1.5 system-ui, sans-serif;
    text-align: left;
    scrollbar-width: thin;
    overscroll-behavior: contain;
    overflow-wrap: anywhere;
  }
  .rr-control-panel__header {
    display: flex;
    align-items: center;
    border-bottom: 1px solid var(--rr-line);
  }
  .rr-control-panel__back {
    margin-inline: 2px;
  }
  .rr-control-panel__back + h3 {
    padding-left: 0;
  }
  h3 {
    margin: 0;
    padding: 8px 12px;
    font-size: 12px;
    font-weight: 600;
  }
  /* Every popup is built from these parts, so they share one spacing. Text
     lines up with the heading, 12px in: 4px here and 8px in each part. */
  .rr-control-panel__body {
    padding: 4px;
  }
  .rr-control-panel :global(.rr-control-value) {
    margin: 0;
    padding: 6px 8px 0;
    text-align: center;
    font-size: 16px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .rr-control-panel :global(.rr-control-range) {
    display: flex;
    align-items: center;
    gap: 8px;
    padding-inline: 8px;
  }
  .rr-control-panel :global(.rr-control-range button) {
    min-width: 28px;
    padding: 0 10px;
    white-space: nowrap;
    height: 28px;
    border-radius: 999px;
    background: var(--rr-subtle);
  }
  .rr-control-panel :global(input[type='range']) {
    min-width: 0;
    flex: 1;
    height: 32px;
    margin: 0;
    background: transparent;
    accent-color: var(--rr-accent);
    cursor: pointer;
    -webkit-appearance: none;
    appearance: none;
  }
  .rr-control-panel :global(input[type='range']::-webkit-slider-runnable-track) {
    height: 4px;
    border-radius: 999px;
    background: var(--rr-track);
  }
  .rr-control-panel :global(input[type='range']::-moz-range-track) {
    height: 4px;
    border-radius: 999px;
    background: var(--rr-track);
  }
  .rr-control-panel :global(input[type='range']::-webkit-slider-thumb) {
    -webkit-appearance: none;
    width: 14px;
    height: 14px;
    margin-top: -5px;
    border: 2px solid var(--rr-surface);
    border-radius: 50%;
    background: var(--rr-accent);
  }
  .rr-control-panel :global(input[type='range']::-moz-range-thumb) {
    width: 10px;
    height: 10px;
    border: 2px solid var(--rr-surface);
    border-radius: 50%;
    background: var(--rr-accent);
  }
  .rr-control-panel :global(.rr-rows) {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 2px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  /* A line across the popup sets a group of rows off from what is above it. */
  .rr-control-panel__body > :global(* + .rr-rows) {
    margin: 4px -4px 0;
    padding: 4px 4px 0;
    border-top: 1px solid var(--rr-line);
  }
  .rr-control-panel :global(.rr-row) {
    display: flex;
    align-items: center;
    gap: 8px;
    box-sizing: border-box;
    width: 100%;
    padding: 6px 8px;
    border: 0;
    border-radius: 6px;
    background: none;
    color: inherit;
    text-align: left;
    text-decoration: none;
    cursor: pointer;
  }
  .rr-control-panel :global(.rr-row > .switch) {
    margin-inline-start: auto;
  }
  .rr-control-panel :global(.rr-row:active) {
    background: var(--rr-subtle);
  }
  /* A touch screen keeps :hover on the last thing tapped. */
  @media (hover: hover) {
    .rr-control-panel :global(.rr-row:hover) {
      background: var(--rr-subtle);
    }
  }
  /* Around the row, in the gap beside it, so a selected row's tint cannot
     hide it. */
  .rr-control-panel :global(.rr-row:focus-visible) {
    outline: 2px solid var(--rr-focus);
    outline-offset: 0;
  }
  /* The chosen row is marked with a check as well as a tint, so it shows
     without relying on color. */
  .rr-control-panel :global(.rr-option) {
    font-variant-numeric: tabular-nums;
  }
  .rr-control-panel :global(.rr-option[aria-pressed='true']) {
    background: var(--rr-accent-soft);
    font-weight: 600;
  }
  .rr-control-panel :global(.rr-option__note) {
    color: var(--rr-muted);
    font-weight: 400;
  }
  .rr-control-panel :global(.rr-option[aria-pressed='true'] .rr-option__note) {
    color: inherit;
  }
  .rr-control-panel :global(.rr-option__check) {
    flex: none;
    margin-inline-start: auto;
    visibility: hidden;
  }
  .rr-control-panel :global(.rr-option[aria-pressed='true'] .rr-option__check) {
    visibility: visible;
  }
</style>
