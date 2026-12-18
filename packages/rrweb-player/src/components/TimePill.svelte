<script context="module" lang="ts">
  let nextId = 0;

  type StartTime =
    | { kind: 'formatted'; text: string }
    | { kind: 'no-time-zone' }
    | { kind: 'invalid-timestamp' }
    | { kind: 'unknown-time-zone' };

  function formatStart(timestamp: number, timeZone?: string): StartTime {
    if (timeZone === undefined) return { kind: 'no-time-zone' };
    // A finite number can still be outside the range of dates.
    if (Number.isNaN(new Date(timestamp).getTime()))
      return { kind: 'invalid-timestamp' };
    if (!timeZone) return { kind: 'unknown-time-zone' };
    try {
      const text = new Intl.DateTimeFormat(undefined, {
        timeZone,
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        timeZoneName: 'short',
      }).format(timestamp);
      return { kind: 'formatted', text };
    } catch {
      return { kind: 'unknown-time-zone' };
    }
  }
</script>

<script lang="ts">
  import { popupPosition, observeAnchor } from './popover-position';
  import { onMount } from 'svelte';
  import { replayTookFocus } from './replay-focus';
  import { formatTime } from '../utils';

  export let currentTime: number;
  export let totalTime: number;
  /** When the recording started, as an epoch timestamp. */
  export let startedAt: number;
  /** The recorded user's IANA time zone, if the host knows it. */
  export let recordingTimeZone: string | undefined = undefined;
  export let container: HTMLElement;
  export let showStart = true;

  const id = `rrweb-recording-start-${++nextId}`;
  const viewerZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  $: viewerStart = formatStart(startedAt, viewerZone);
  $: userStart = formatStart(startedAt, recordingTimeZone);
  $: popupAvailability = !showStart
    ? 'disabled'
    : viewerStart.kind === 'formatted' || userStart.kind === 'formatted'
      ? 'available'
      : 'unavailable';
  $: hasStart = popupAvailability === 'available';
  $: if (!hasStart) popup = { kind: 'closed' };

  let trigger: HTMLElement;
  // Touch and keyboard users can keep reading the popup until focus leaves.
  // Focus the replay takes leaves it open until the next press elsewhere.
  let popup:
    | { kind: 'closed' }
    | { kind: 'open'; until: 'pointer-leaves' | 'blur' | 'outside-press' } = {
    kind: 'closed',
  };
  $: open = popup.kind === 'open';
  // Remember the initiating pointer through focus so a tap can keep the popup open.
  let press: 'none' | 'hover-pointer' | 'direct-pointer' = 'none';
  let tooltip: HTMLElement | undefined;
  let placement: ReturnType<typeof popupPosition> | undefined;

  function position() {
    if (trigger && container)
      // The popup is not capped, so it needs its whole height above.
      placement = popupPosition(container, trigger, 236, tooltip?.offsetHeight);
  }
  function show(until: 'pointer-leaves' | 'blur') {
    if (!hasStart) return;
    position();
    if (popup.kind === 'open' && popup.until !== 'pointer-leaves') return;
    popup = { kind: 'open', until };
  }
  // Closes at once, unless the pointer moves between the time and the popup.
  // The popup reaches down over the gap between them, so crossing it stays
  // on the popup.
  function leave(event: PointerEvent) {
    const next = event.relatedTarget;
    if (
      next instanceof Node &&
      (trigger.contains(next) || tooltip?.contains(next))
    )
      return;
    if (popup.kind === 'open' && popup.until === 'pointer-leaves')
      popup = { kind: 'closed' };
  }
  function pressTime(event: PointerEvent) {
    insidePress = event;
    press =
      event.pointerType === 'touch' || event.pointerType === 'pen'
        ? 'direct-pointer'
        : 'hover-pointer';
    // A tap on the time it already focuses gets no focus event.
    const root = trigger.getRootNode() as Document | ShadowRoot;
    if (press === 'direct-pointer' && root.activeElement === trigger)
      show('blur');
  }
  function observe(_node: HTMLElement) {
    return observeAnchor(container, trigger, position);
  }
  const fromReplay = replayTookFocus();
  // Set by presses on the time or popup. Inside a closed shadow root the
  // document cannot see where a press landed, so it checks this instead.
  let insidePress: Event | undefined;
  onMount(() => {
    const doc = trigger.ownerDocument;
    const close = (event: KeyboardEvent) => {
      if (open && event.key === 'Escape') popup = { kind: 'closed' };
    };
    const outside = (event: PointerEvent) => {
      if (popup.kind === 'open' && popup.until === 'outside-press' && event !== insidePress)
        popup = { kind: 'closed' };
    };
    doc.addEventListener('keydown', close);
    doc.addEventListener('pointerdown', outside);
    return () => {
      doc.removeEventListener('keydown', close);
      doc.removeEventListener('pointerdown', outside);
    };
  });
</script>

<!-- The time is focusable so keyboard users can read when the recording started. -->
<!-- svelte-ignore a11y-no-noninteractive-tabindex -->
<div
  class="rr-time-pill"
  role="timer"
  aria-label="Replay time"
  bind:this={trigger}
  tabindex={hasStart ? 0 : undefined}
  aria-describedby={open ? id : undefined}
  on:pointerenter={() => show('pointer-leaves')}
  on:pointerleave={leave}
  on:pointerdown={pressTime}
  on:pointerup={() => (press = 'none')}
  on:pointercancel={() => (press = 'none')}
  on:focus={() => {
    show(press === 'hover-pointer' ? 'pointer-leaves' : 'blur');
    press = 'none';
  }}
  on:blur={(event) => {
    press = 'none';
    if (fromReplay(event)) {
      if (popup.kind === 'open' && popup.until === 'blur')
        popup = { kind: 'open', until: 'outside-press' };
      return;
    }
    const hovered = trigger.matches(':hover') || tooltip?.matches(':hover');
    popup =
      popup.kind === 'open' && hovered
        ? { kind: 'open', until: 'pointer-leaves' }
        : { kind: 'closed' };
  }}
>
  <span class="rr-timeline__time">{formatTime(Math.max(0, currentTime))}</span>
  / <span class="rr-timeline__time">{formatTime(totalTime)}</span>
</div>
{#if open && hasStart}
  <div
    {id}
    role="tooltip"
    class="rr-start-tooltip"
    class:below={placement?.top !== undefined}
    bind:this={tooltip}
    on:pointerdown={(event) => (insidePress = event)}
    use:observe
    style:left={placement && `${placement.left}px`}
    style:bottom={placement?.bottom === undefined ? undefined : `${placement.bottom}px`}
    style:top={placement?.top === undefined ? undefined : `${placement.top}px`}
    style:width={placement && `${placement.width}px`}
    on:pointerleave={leave}
  >
    <strong class="tooltip-title">Recording started</strong>
    <dl>
      {#if userStart.kind === 'formatted'}<dt>Recorded user’s local time</dt><dd>{userStart.text} · {recordingTimeZone}</dd>{/if}
      {#if viewerStart.kind === 'formatted'}<dt>Your local time</dt><dd>{viewerStart.text} · {viewerZone}</dd>{/if}
    </dl>
  </div>
{/if}

<style>
  .rr-time-pill {
    display: flex;
    flex-shrink: 0;
    gap: 4px;
    padding: 4px 8px;
    border-radius: 999px;
    background: var(--rr-subtle);
    white-space: nowrap;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .rr-time-pill:focus-visible {
    outline: 2px solid var(--rr-focus);
    outline-offset: 2px;
  }
  @container (max-width: 440px) {
    .rr-time-pill {
      padding: 4px;
    }
  }
  .rr-start-tooltip {
    position: absolute;
    z-index: 50;
    box-sizing: border-box;
    border: 1px solid var(--rr-line);
    border-radius: 8px;
    background: var(--rr-overlay);
    /* Shows through a translucent overlay color, as the toolbar's panels do. */
    backdrop-filter: blur(24px);
    -webkit-backdrop-filter: blur(24px);
    color: var(--rr-text);
    box-shadow: 0 8px 24px #11103e24;
    overflow-wrap: anywhere;
    font-size: 12px;
  }
  /* Covers the gap down to the time, so the pointer can cross it. */
  .rr-start-tooltip::after {
    content: '';
    position: absolute;
    inset: 100% 0 -9px;
  }
  .rr-start-tooltip.below::after {
    inset: -9px 0 100%;
  }
  .tooltip-title {
    display: block;
    padding: 8px 12px;
    border-bottom: 1px solid var(--rr-line);
  }
  dl {
    margin: 0;
    padding: 10px 12px;
  }
  dt {
    margin-top: 8px;
    font-size: 11px;
    color: var(--rr-muted);
  }
  dt:first-child {
    margin-top: 0;
  }
  dd {
    margin: 0;
    font-variant-numeric: tabular-nums;
  }
</style>
