<script context="module" lang="ts">
  let nextHint = 0;

  export function isZoomSurface(element: Element | null | undefined): boolean {
    return !!element?.classList.contains('rr-player__surface');
  }
</script>

<script lang="ts">
  import {
    afterUpdate,
    beforeUpdate,
    createEventDispatcher,
    onDestroy,
    onMount,
  } from 'svelte';
  import type { Replayer } from '@rrweb/replay';
  import { followReplayCursor, getFrameScale } from '../cursor-camera';
  import type { Playback } from '../utils';
  export let clickToPlay = true;
  export let playback: Playback = 'paused';
  $: paused = playback === 'paused' || playback === 'stalled-paused';
  const hintId = `rrweb-zoom-hint-${++nextHint}`;
  function click(event: MouseEvent) {
    const suppressed =
      gesture.kind === 'click-suppressed' || gesture.kind === 'dragging';
    if (gesture.kind === 'click-suppressed') gesture = { kind: 'idle' };
    if (clickToPlay && playback !== 'live' && (!event.detail || !suppressed))
      dispatch('toggle');
  }
  export let frame: HTMLElement;
  export let replay: HTMLElement;
  export let replayer: Replayer;
  export let zoom = 1;
  export let followCursor = true;
  const dispatch = createEventDispatcher();
  let pan = {x:0, y:0};
  let surface: HTMLElement;
  // Suppress the synthetic click following a drag or cancelled press.
  type Gesture =
    | { kind: 'idle' }
    | { kind: 'pressing'; id: number; x: number; y: number; lastX: number; lastY: number }
    | { kind: 'dragging'; id: number; lastX: number; lastY: number }
    | { kind: 'click-suppressed' };
  let gesture: Gesture = { kind: 'idle' };
  const owns = (
    g: Gesture,
    id: number,
  ): g is Extract<Gesture, { kind: 'pressing' | 'dragging' }> =>
    (g.kind === 'pressing' || g.kind === 'dragging') && g.id === id;
  let camera:
    | { kind: 'fitted' }
    | { kind: 'manual' }
    | { kind: 'pointer-held' }
    | { kind: 'awaiting-cursor' }
    | { kind: 'following'; stop: () => void } = { kind: 'fitted' };
  function clamp(point: typeof pan) {
    if (zoom <= 1) return { x: 0, y: 0 };
    const { width, height } = replay.getBoundingClientRect();
    // A hidden replay has no size to clamp to, so the pan waits for it.
    if (!width || !height) return point;
    const scale = getFrameScale(frame);
    const x = Math.max(0, (width / scale.x - frame.clientWidth) / 2);
    const y = Math.max(0, (height / scale.y - frame.clientHeight) / 2);
    return {
      x: Math.max(-x, Math.min(x, point.x)),
      y: Math.max(-y, Math.min(y, point.y)),
    };
  }
  // At the fitted size the replay keeps its own styles.
  function paint(point: typeof pan) {
    pan = point;
    if (zoom <= 1) replay.style.removeProperty('translate');
    else replay.style.setProperty('translate', `${pan.x}px ${pan.y}px`);
  }
  function stopCamera() {
    if (camera.kind === 'following') camera.stop();
  }
  function syncZoom(value: number) {
    if (value <= 1) replay.style.removeProperty('scale');
    else replay.style.setProperty('scale', String(value));
    paint(clamp(pan));
  }
  function syncCamera(value: number, follow: boolean, holdingPointer: boolean) {
    stopCamera();
    if (value <= 1) camera = { kind: 'fitted' };
    else if (!follow) camera = { kind: 'manual' };
    else if (holdingPointer) camera = { kind: 'pointer-held' };
    else {
      const started = followReplayCursor(
        frame,
        replay,
        replayer,
        () => pan,
        paint,
        clamp,
      );
      camera =
        started.kind === 'following'
          ? { kind: 'following', stop: started.stop }
          : { kind: 'awaiting-cursor' };
    }
  }
  $: holdingPointer =
    gesture.kind === 'pressing' || gesture.kind === 'dragging';
  $: syncZoom(zoom);
  $: syncCamera(zoom, followCursor, holdingPointer);
  onMount(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => paint(clamp(pan)));
    observer.observe(frame); observer.observe(replay);
    return () => observer.disconnect();
  });
  onDestroy(() => {
    stopCamera();
    replay.style.removeProperty('scale');
    replay.style.removeProperty('translate');
  });
  function down(e: PointerEvent) {
    if (e.button !== 0 || !e.isPrimary) return;
    if (
      (gesture.kind === 'pressing' || gesture.kind === 'dragging') &&
      surface.hasPointerCapture?.(gesture.id)
    )
      return;
    gesture = {
      kind: 'pressing',
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
    };
    if (zoom > 1) {
      // Hold the camera before the pointer crosses the drag threshold.
      syncCamera(zoom, followCursor, true);
      surface.focus({ preventScroll: true });
      surface.setPointerCapture(e.pointerId);
    }
  }
  function move(e: PointerEvent) {
    if (!owns(gesture, e.pointerId)) return;
    const threshold = zoom > 1 ? 5 : 4;
    if (
      gesture.kind === 'pressing' &&
      Math.hypot(e.clientX - gesture.x, e.clientY - gesture.y) <= threshold
    )
      return;
    if (zoom > 1) {
      followCursor = false;
      const scale = getFrameScale(frame);
      paint(
        clamp({
          x: pan.x + (e.clientX - gesture.lastX) / scale.x,
          y: pan.y + (e.clientY - gesture.lastY) / scale.y,
        }),
      );
    }
    gesture = {
      kind: 'dragging',
      id: e.pointerId,
      lastX: e.clientX,
      lastY: e.clientY,
    };
  }
  function leave(e: PointerEvent) {
    if (owns(gesture, e.pointerId) && !surface.hasPointerCapture?.(e.pointerId))
      gesture = { kind: 'click-suppressed' };
  }
  function end(e: PointerEvent) {
    if (!owns(gesture, e.pointerId)) return;
    if (e.type === 'pointerup') move(e);
    gesture =
      e.type === 'pointerup' && gesture.kind === 'pressing'
        ? { kind: 'idle' }
        : { kind: 'click-suppressed' };
    if (surface.hasPointerCapture?.(e.pointerId)) surface.releasePointerCapture(e.pointerId);
  }
  // clickToPlay swaps the surface between a button and a div. Focus on the
  // old element moves to the new one once it is in the page.
  let tag: 'button' | 'div';
  $: tag = clickToPlay ? 'button' : 'div';
  let handoff: 'none' | 'focus-pending' = 'none';
  beforeUpdate(() => {
    if (!surface || surface.localName === tag) return;
    const root = surface.getRootNode() as Document | ShadowRoot;
    if (root.activeElement === surface) handoff = 'focus-pending';
  });
  afterUpdate(() => {
    if (handoff === 'none') return;
    handoff = 'none';
    surface?.focus();
  });
  function keydown(e: KeyboardEvent) {
    if (zoom <= 1 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const delta = {ArrowLeft:[50,0],ArrowRight:[-50,0],ArrowUp:[0,50],ArrowDown:[0,-50]}[e.key];
    if (!delta) return;
    e.preventDefault(); followCursor = false;
    paint(clamp({ x: pan.x + delta[0], y: pan.y + delta[1] }));
  }
</script>
<!-- With click-to-play the surface is a button. Without it, it only pans,
     so it is a focusable group that describes its keys. -->
<!-- svelte-ignore a11y-no-noninteractive-tabindex a11y-no-static-element-interactions -->
<svelte:element this={tag} type={clickToPlay ? 'button' : undefined}
  role={clickToPlay ? undefined : 'group'} tabindex={clickToPlay ? undefined : 0}
  aria-roledescription={clickToPlay ? undefined : 'zoomed replay'}
  class="rr-player__surface" class:clickable={clickToPlay} class:zoomed={zoom > 1} bind:this={surface}
  aria-label={!clickToPlay
    ? 'Zoomed replay'
    : playback === 'live'
      ? 'Live replay'
      : paused
        ? 'Play replay'
        : 'Pause replay'}
  disabled={clickToPlay && playback === 'live' && zoom <= 1}
  aria-disabled={clickToPlay && playback === 'live' && zoom > 1 ? 'true' : undefined}
  aria-describedby={zoom > 1 ? hintId : undefined} on:pointerdown={down} on:pointermove={move}
  on:pointerleave={leave} on:pointerup={end} on:pointercancel={end} on:lostpointercapture={end}
  on:keydown={keydown} on:click={click} />
{#if zoom > 1}
  <span id={hintId} class="rr-zoom-hint">Arrow keys move the view. Escape fits the replay.</span>
{/if}
<style>
  .rr-player__surface {position:absolute;inset:0;width:100%;height:100%;padding:0;background:transparent;border:0;}
  .clickable {cursor:pointer;}
  .zoomed {cursor:grab;touch-action:none;user-select:none;}
  .zoomed:active {cursor:grabbing;}
  .rr-zoom-hint {position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;}
</style>
