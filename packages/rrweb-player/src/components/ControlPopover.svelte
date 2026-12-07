<script lang="ts">
  import { anchorPosition, observeAnchor } from './popover-position';
  import { flushSync, onMount } from 'svelte';
  import ControlIcon from './ControlIcon.svelte';
  import { replayTookFocus } from './replay-focus';

  import type { PlayerIcons } from '../features';
  import type { Panel, PanelState } from './control-panel';
  interface $$Slots { default: Record<string, never>; trigger: Record<string, never> }
  export let icons: PlayerIcons = {};
  export let label: string;
  export let icon: Panel;
  /** Accessible name for a trigger whose panel has a different heading. */
  export let triggerLabel: string | undefined = undefined;
  $: accessibleName = triggerLabel ?? label;
  export let active: PanelState = { kind: 'closed' };
  $: open = active.kind !== 'closed' && active.panel === icon;
  $: pinned = open && active.kind === 'pinned';
  function openAs(kind: 'hover' | 'pinned') {
    active = { kind, panel: icon };
  }
  function close() {
    if (open) active = { kind: 'closed' };
  }
  export let container: HTMLElement;
  let trigger: HTMLButtonElement;
  let panel: HTMLDivElement;
  let left = 16;
  let bottom = 48;
  let width = 256;
  let maxHeight = 240;

  export function focus() {
    trigger?.focus();
  }
  function getActiveElement() {
    return (trigger?.getRootNode() as Document | ShadowRoot | undefined)?.activeElement;
  }
  function openOnHover(event: PointerEvent) {
    if (event.pointerType !== 'mouse' || active.kind === 'pinned') return;
    openAs('hover');
  }
  // Use pointer coordinates to recognise a crossing between the trigger and
  // panel. The path between them tapers from the button's bottom corners to the
  // panel's, so the pointer can head diagonally up from the button's edge.
  function overPopover(event: PointerEvent) {
    const { clientX: x, clientY: y } = event;
    const within = (box: DOMRect) =>
      x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    const button = trigger.getBoundingClientRect();
    if (within(button)) return true;
    if (!panel) return false;
    const box = panel.getBoundingClientRect();
    if (within(box)) return true;
    if (y < box.bottom || y > button.bottom) return false;
    const share = (y - box.bottom) / (button.bottom - box.bottom);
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
    if (!container || !trigger) return;
    const anchor = anchorPosition(container, trigger);
    width = Math.max(0, Math.min(256, container.clientWidth - 32));
    const center = anchor.center;
    left = Math.max(
      16,
      Math.min(center - width / 2, container.clientWidth - 16 - width),
    );
    bottom = container.clientHeight - anchor.top + 8;
    maxHeight = Math.max(0, container.clientHeight - bottom - 16);
  }
  function observe(_node: HTMLElement) {
    return observeAnchor(container, trigger, position);
  }
  function click() {
    if (pinned) {
      if (panel?.contains(getActiveElement() ?? null)) trigger.focus();
      close();
      return;
    }
    flushSync(() => openAs('pinned'));
    panel?.focus();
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
    if (!path.includes(trigger) && !path.includes(panel)) close();
  }
  const fromReplay = replayTookFocus();
  function closeOnBlur(event: FocusEvent) {
    if (fromReplay(event)) return;
    const next = event.relatedTarget;
    if (
      !(next instanceof Node) ||
      (!panel?.contains(next) && !trigger.contains(next))
    )
      close();
  }
  function escape(event: KeyboardEvent) {
    if (!open || event.key !== 'Escape' || event.defaultPrevented) return;
    const activeElement = getActiveElement();
    const focusInPanel = panel?.contains(activeElement ?? null);
    if (focusInPanel || activeElement === trigger) event.preventDefault();
    if (focusInPanel) trigger.focus();
    close();
  }
  // Listen on the document the player is in, which is not this bundle's own
  // document when a page mounts the player into a same-origin iframe.
  onMount(() => {
    const doc = trigger.ownerDocument;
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
  class:rr-toolbar__control--text={$$slots.trigger}
  bind:this={trigger}
  on:pointerdown={markInside}
  aria-label={accessibleName}
  aria-haspopup="dialog"
  aria-expanded={open}
  class:active={open}
  on:pointerenter={openOnHover}
  on:pointerleave={closeAfterHover}
  on:click={click}
  on:focusout={closeOnBlur}
>
  {#if $$slots.trigger || icon === 'chapters'}<slot name="trigger" />{:else}<ControlIcon {icons} name={icon} />{/if}
</button>
{#if open}
  <div
    class="rr-control-panel"
    bind:this={panel}
    on:pointerdown={markInside}
    use:observe
    role="dialog"
    aria-label={label}
    tabindex="-1"
    style:left={`${left}px`}
    style:bottom={`${bottom}px`}
    style:width={`${width}px`}
    style:max-height={`${maxHeight}px`}
    on:pointerleave={closeAfterHover}
    on:focusin={pinOnFocus}
    on:focusout={closeOnBlur}
  >
    <h3>{label}</h3>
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
    backdrop-filter: blur(24px);
    -webkit-backdrop-filter: blur(24px);
    color: var(--rr-text);
    box-shadow: 0 8px 24px #11103e24;
    font: 12px/1.5 system-ui, sans-serif;
    text-align: left;
  }
  h3 {
    margin: 0;
    padding: 8px 12px;
    border-bottom: 1px solid var(--rr-line);
    font-size: 12px;
    font-weight: 600;
  }
  .rr-control-panel__body {
    padding: 12px;
  }
</style>
