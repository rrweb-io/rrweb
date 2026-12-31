<script lang="ts">
  import { onMount, onDestroy, tick } from 'svelte';
  import { Replayer } from '@rrweb/replay';
  import { unpack } from '@rrweb/packer/unpack';
  import type { eventWithTime } from '@rrweb/types';
  import {
    inlineCss,
    canOpenFullscreen,
    openFullscreen,
    exitFullscreen,
    getFullscreenElement,
    onFullscreenChange,
    typeOf,
    playbackOf,
    type Playback,
  } from './utils';
  import Controller from './Controller.svelte';
  import defaultModules from './advanced-features';
  import { pauseBars } from './components/pause-icon';
  import type { PlayerModules, RRwebPlayerOptions, RRwebPlayerExpose } from './types';

  import type {
    PlayerControls,
    PlayerFeatures,
    PlayerIcons,
    JumpEvent,
  } from './features';
  import { jumpSeconds, jumpSettings, toolbarSettings } from './features';
  export let features: PlayerFeatures = {};
  export let modules: PlayerModules = defaultModules;
  $: toolbar = toolbarSettings(features?.toolbar);
  export let controls: PlayerControls = {};
  export let icons: PlayerIcons = {};
  export let recordingTimeZone: string | undefined = undefined;
  const jumpListeners = new Set<(event: JumpEvent) => unknown>();
  export const jump: RRwebPlayerExpose['jump'] = (direction) => {
    controller?.jump(
      direction === 'forward' ? 1 : -1,
      'api',
      jumpSeconds(features?.jump),
    );
  };

  export let width: NonNullable<RRwebPlayerOptions['props']['width']>  = 1024;
  export let height: NonNullable<RRwebPlayerOptions['props']['height']> = 576;
  export let maxScale: NonNullable<RRwebPlayerOptions['props']['maxScale']> = 1;
  export let events: RRwebPlayerOptions['props']['events'];
  export let skipInactive: NonNullable<RRwebPlayerOptions['props']['skipInactive']> = true;
  export let autoPlay: NonNullable<RRwebPlayerOptions['props']['autoPlay']> = true;
  export let clickToPlay: NonNullable<RRwebPlayerOptions['props']['clickToPlay']> = false;
  export let showPlayOverlay: NonNullable<RRwebPlayerOptions['props']['showPlayOverlay']> = false;
  // Tracked only for the overlay and the click surface, so other players do
  // not re-render on play and pause.
  let playback: Playback = 'paused';
  $: tracksPlayback = showPlayOverlay || clickToPlay;
  const syncPlayback = () => {
    if (tracksPlayback) playback = playbackOf(replayer);
  };
  $: if (tracksPlayback && replayer) syncPlayback();
  $: paused = playback === 'paused' || playback === 'stalled-paused';
  function playFromOverlay(event: MouseEvent) {
    controller.toggle();
    if (showController) controller.focusPlayControl();
    else (event.currentTarget as HTMLButtonElement).focus({ preventScroll: true });
  }
  export let speedOption: NonNullable<RRwebPlayerOptions['props']['speedOption']> = [1, 2, 4, 8];
  export let speed: NonNullable<RRwebPlayerOptions['props']['speed']> = 1;
  export let showController: NonNullable<RRwebPlayerOptions['props']['showController']> = true;
  export let showCaptions: NonNullable<RRwebPlayerOptions['props']['showCaptions']> = true;
  export let timelineMarkerColor: NonNullable<RRwebPlayerOptions['props']['timelineMarkerColor']> = 'rgb(73, 80, 246)';
  export let tags: NonNullable<RRwebPlayerOptions['props']['tags']> = {};
  // color of inactive periods indicator
  export let inactiveColor: NonNullable<RRwebPlayerOptions['props']['inactiveColor']> = '#D4D4D4';

  let replayer: Replayer;
  let captionText: string | undefined;

  export const getMirror = () => replayer.getMirror();

  let controllerHeight = 80;
  let player: HTMLElement;
  let frame: HTMLElement;
  // A drag or a cancelled press suppresses the click it ends in, once.
  type Gesture =
    | { kind: 'idle' }
    | { kind: 'pressing'; id: number; x: number; y: number }
    | { kind: 'dragging'; id: number }
    | { kind: 'click-suppressed' };
  let gesture: Gesture = { kind: 'idle' };

  function startPress(event: PointerEvent) {
    if (event.button !== 0 || !event.isPrimary) return;
    gesture = {
      kind: 'pressing',
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
    };
  }

  function trackPress(event: PointerEvent) {
    if (
      gesture.kind === 'pressing' &&
      gesture.id === event.pointerId &&
      Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 4
    ) {
      gesture = { kind: 'dragging', id: event.pointerId };
    }
  }

  function ownsPointer(event: PointerEvent) {
    return (
      (gesture.kind === 'pressing' || gesture.kind === 'dragging') &&
      gesture.id === event.pointerId
    );
  }

  function leavePress(event: PointerEvent) {
    if (ownsPointer(event))
      gesture = { kind: 'dragging', id: event.pointerId };
  }

  function finishPress(event: PointerEvent) {
    if (!ownsPointer(event)) return;
    trackPress(event);
    gesture =
      gesture.kind === 'dragging' ? { kind: 'click-suppressed' } : { kind: 'idle' };
  }

  function cancelPress(event: PointerEvent) {
    if (ownsPointer(event)) gesture = { kind: 'click-suppressed' };
  }

  function handleSurfaceClick(event: MouseEvent) {
    const suppressed =
      gesture.kind === 'click-suppressed' || gesture.kind === 'dragging';
    gesture = { kind: 'idle' };
    // A keyboard click has no detail and always toggles.
    if (!event.detail || !suppressed) {
      (event.currentTarget as HTMLButtonElement).focus({ preventScroll: true });
      toggle();
    }
  }

  let fullscreenListener: undefined | (() => void);
  // An expanded player keeps its own measured size, so the embedded width and
  // height props are never overwritten. It fills the window on iPhones, which
  // have no fullscreen for it.
  let display:
    | { kind: 'embedded' }
    | {
        kind: 'fullscreen' | 'window';
        size: { width: number; height: number };
      } = { kind: 'embedded' };
  let expandedObserver: ResizeObserver | undefined;
  function expand(kind: 'fullscreen' | 'window') {
    const measure = () => {
      display = {
        kind,
        size: { width: player.clientWidth, height: player.clientHeight },
      };
    };
    measure();
    if (expandedObserver || typeof ResizeObserver === 'undefined') return;
    expandedObserver = new ResizeObserver(() => {
      // The page hid the player, or moved it, which closes its popover.
      if (kind === 'window' && !player.clientWidth) leaveWindow();
      else measure();
    });
    expandedObserver.observe(player);
  }
  function embed() {
    expandedObserver?.disconnect();
    expandedObserver = undefined;
    display = { kind: 'embedded' };
  }
  // The window is only filled while the toolbar has the button to leave it.
  $: canFillWindow =
    toolbar.kind === 'compact' &&
    Boolean(modules.toolbar) &&
    showController &&
    controls?.fullscreen !== false;
  $: if (!canFillWindow && display.kind === 'window') {
    exitWindow();
    // Set here too, so Svelte runs what depends on it after this statement.
    display = { kind: 'embedded' };
  }
  // Puts the page back as it was before the player filled the window.
  let restorePage: undefined | (() => void);
  function fillWindow() {
    // A popover is above the whole page, whatever contains the player.
    player.setAttribute('popover', 'manual');
    try {
      player.showPopover();
    } catch {
      // Browsers refuse while another popover is opening or closing.
      player.removeAttribute('popover');
      return;
    }
    player.toggleAttribute('data-rr-fills-window', true);
    // Holds the player's place, so the page keeps its height and scroll.
    const place = player.cloneNode() as HTMLElement;
    place.removeAttribute('popover');
    place.removeAttribute('data-rr-fills-window');
    place.style.visibility = 'hidden';
    place.style.flexShrink = '0';
    player.after(place);
    const lock = player.ownerDocument.createElement('style');
    lock.textContent = ':root { overflow: hidden !important; }';
    // An iframe named head would take the place of document.head.
    player.ownerDocument.querySelector(':root')?.append(lock);
    restorePage = () => {
      place.remove();
      lock.remove();
    };
    expand('window');
  }
  // Each puts the page, or a scrolling part of it around the player, back where
  // it was.
  let restoreScroll: (() => void)[] = [];
  function readPageScroll() {
    // The browser lists what is around the player, shadow roots included.
    let path: EventTarget[] = [];
    player.addEventListener(
      'rr-player-path',
      (event) => (path = event.composedPath()),
      { once: true },
    );
    player.dispatchEvent(new Event('rr-player-path', { composed: true }));
    const view = player.ownerDocument.defaultView;
    restoreScroll = path.flatMap((target) => {
      // Not every page scrolls through one of its elements.
      if (target === view) {
        const { scrollX: left, scrollY: top } = view;
        return () => view.scrollTo({ left, top, behavior: 'instant' });
      }
      // A document can have an image named scrollLeft.
      if (
        target === player ||
        target === player.ownerDocument ||
        !('scrollLeft' in target)
      )
        return [];
      // A form can have an input named like any of its properties, so none are
      // read from the element itself.
      const { prototype } = Element;
      const left = Reflect.get(prototype, 'scrollLeft', target) as number;
      const top = Reflect.get(prototype, 'scrollTop', target) as number;
      const scrollTo: (options: ScrollToOptions) => void = prototype.scrollTo;
      return () => scrollTo.call(target, { left, top, behavior: 'instant' });
    });
  }
  // The page can make everything in the player ignore taps, with inert or a
  // disabled fieldset around it.
  function takesTaps() {
    // The middle of the window. Safari before 26.4 misreports the player's own
    // box when the page around it is zoomed.
    const { innerWidth = 0, innerHeight = 0 } =
      player.ownerDocument.defaultView ?? {};
    const hit = (
      player.getRootNode() as Document | ShadowRoot
    ).elementFromPoint(innerWidth / 2, innerHeight / 2);
    return player.contains(hit) && !player.matches('fieldset:disabled *');
  }
  function leaveWindow() {
    player.removeAttribute('popover');
    player.removeAttribute('data-rr-fills-window');
    restorePage?.();
    restorePage = undefined;
    restoreScroll = [];
    embed();
  }
  function exitWindow() {
    const restore = restoreScroll;
    leaveWindow();
    // Before iOS 26.4 the page can scroll although it is locked, and turning
    // the phone can move what scrolls inside it. Wait for the player to have
    // its size again, or the page may be too short.
    void tick().then(() => restore.forEach((scroll) => scroll()));
  }
  let controller: {
    toggle: () => void;
    focusPlayControl: () => void;
    setSpeed: (speed: number) => void;
    toggleSkipInactive: () => void;
  } & Controller;

  $: viewportSize =
    display.kind !== 'embedded'
      ? {
          width: display.size.width,
          height: Math.max(
            1,
            display.size.height - (showController ? controllerHeight : 0),
          ),
        }
      : { width, height };
  let style: string;
  $: style = inlineCss({
    width: `${viewportSize.width}px`,
    height: `${viewportSize.height}px`,
  });
  let playerStyle: string;
  $: playerStyle = inlineCss({
    width: `${width}px`,
    height: `${height + (showController ? controllerHeight : 0)}px`,
    '--rr-timeline-marker-panel-width': `${Math.min(280, viewportSize.width * 0.7)}px`,
    '--rr-timeline-marker-panel-height': `${Math.max(48, viewportSize.height - 32)}px`,
  });

  const updateScale = (
    el: HTMLElement,
    viewport: { width: number; height: number },
    frameDimension: { width: number; height: number },
  ) => {
    const widthScale = viewport.width / frameDimension.width;
    const heightScale = viewport.height / frameDimension.height;
    const scale = [widthScale, heightScale];
    if (maxScale) scale.push(maxScale);
    el.style.transform =
      `scale(${Math.min(...scale)})` + 'translate(-50%, -50%)';
  };

  // A hidden player has no layout, so its frame measures 0 by 0. It keeps
  // the scale it has, and the resize waits until the frame measures.
  let scaling: 'scaled' | 'unmeasured' = 'scaled';
  const resizeReplay = (viewport: { width: number; height: number }) => {
    const frame = {
      width: replayer.iframe.offsetWidth,
      height: replayer.iframe.offsetHeight,
    };
    if (!frame.width || !frame.height) {
      scaling = 'unmeasured';
      return;
    }
    scaling = 'scaled';
    updateScale(replayer.wrapper, viewport, frame);
  };
  let frameObserver: ResizeObserver | undefined;
  $: if (replayer) resizeReplay(viewportSize);

  export const triggerResize: RRwebPlayerExpose['triggerResize'] = () => {
    resizeReplay(viewportSize);
  };

  export const toggleFullscreen: RRwebPlayerExpose['toggleFullscreen'] = () => {
    if (!player) return;
    if (display.kind === 'window') {
      exitWindow();
      return;
    }
    if (
      canFillWindow &&
      player.isConnected &&
      !canOpenFullscreen(player) &&
      typeof player.showPopover === 'function' &&
      // The host already shows the player in a popover of its own.
      !player.hasAttribute('popover')
    ) {
      readPageScroll();
      fillWindow();
      // The button to leave would not work either.
      if (!takesTaps()) exitWindow();
      return;
    }
    // A browser can refuse fullscreen, for example without a user gesture.
    const request =
      getFullscreenElement(player) === player
        ? exitFullscreen(player.ownerDocument)
        : openFullscreen(player);
    // Prefixed APIs in older browsers return nothing.
    void Promise.resolve(request).catch(() => undefined);
  };

  export function addEventListener(event: 'ui-jump', handler: (detail: JumpEvent) => unknown): () => void;
  export function addEventListener(event: string, handler: (detail: unknown) => unknown): void;
  export function addEventListener(event: string, handler: (detail: JumpEvent) => unknown) {
    if (event === 'ui-jump') {
      jumpListeners.add(handler);
      return () => { jumpListeners.delete(handler); };
    }
    const listener = handler as (detail: unknown) => unknown;
    replayer.on(event, listener);
    if (event === 'ui-update-current-time' || event === 'ui-update-progress' || event === 'ui-update-player-state') {
      controller.$on(event, ({ detail }) => listener(detail));
    }
  }

  export const addEvent: RRwebPlayerExpose['addEvent'] = (event: eventWithTime) => {
    replayer.addEvent(event); // emits 'events-updated' triggering (private) controller.updateMeta
  };
  export const getMetaData: RRwebPlayerExpose['getMetaData'] = () => replayer.getMetaData();
  export const getReplayer: RRwebPlayerExpose['getReplayer'] = () => replayer;

  // by pass controller methods as public API
  export const toggle: RRwebPlayerExpose['toggle'] = () => {
    controller.toggle();
  };
  export const setSpeed: RRwebPlayerExpose['setSpeed'] = (speed: number) => {
    controller.setSpeed(speed);
  };
  export const toggleSkipInactive: RRwebPlayerExpose['toggleSkipInactive'] = () => {
    controller.toggleSkipInactive();
  };
  export const play: RRwebPlayerExpose['play'] = () => {
    controller.play();
  };
  export const pause: RRwebPlayerExpose['pause'] = () => {
    controller.pause();
  };
  export const goto: RRwebPlayerExpose['goto'] = (timeOffset: number, play?: boolean) => {
    controller.goto(timeOffset, play);
  };
  export const playRange: RRwebPlayerExpose['playRange'] = (
    timeOffset: number,
    endTimeOffset: number,
    startLooping = false,
    afterHook: undefined | (() => void) = undefined,
  ) => {
    controller.playRange(timeOffset, endTimeOffset, startLooping, afterHook);
  };

  onMount(() => {
    // runtime type check
    if (speedOption !== undefined && typeOf(speedOption) !== 'array') {
      throw new Error('speedOption must be array');
    }
    speedOption.forEach((item) => {
      if (typeOf(item) !== 'number') {
        throw new Error('item of speedOption must be number');
      }
    });
    if (speedOption.indexOf(speed) < 0) {
      throw new Error(`speed must be one of speedOption,
        current config:
        {
          ...
          speed: ${speed},
          speedOption: [${speedOption.toString()}]
          ...
        }
        `);
    }

    const {
      features: _features,
      controls: _controls,
      icons: _icons,
      recordingTimeZone: _recordingTimeZone,
      ...replayProps
    } = $$props;
    replayer = new Replayer(events, {
      speed,
      root: frame,
      unpackFn: unpack,
      ...replayProps,
    });

    replayer.on('state-change', syncPlayback);
    replayer.on('resize', (dimension) => {
      scaling = 'scaled';
      updateScale(
        replayer.wrapper,
        viewportSize,
        dimension as { width: number; height: number },
      );
    });

    if (typeof ResizeObserver !== 'undefined') {
      frameObserver = new ResizeObserver(() => {
        if (scaling === 'unmeasured') resizeReplay(viewportSize);
      });
      frameObserver.observe(replayer.iframe);
    }

    fullscreenListener = onFullscreenChange(player.ownerDocument, () => {
      if (getFullscreenElement(player) === player) expand('fullscreen');
      else if (display.kind !== 'window') embed();
    });
  });

  onDestroy(() => {
    replayer?.off('state-change', syncPlayback);
    frameObserver?.disconnect();
    expandedObserver?.disconnect();
    restorePage?.();
    fullscreenListener && fullscreenListener();
  });
</script>

<style global>
  @import '@rrweb/replay/dist/style.css';

  .rr-player {
    position: relative;
    background: white;
    float: left;
    border-radius: 5px;
    box-shadow: 0 24px 48px rgba(17, 16, 62, 0.12);
  }

  .rr-player:fullscreen {
    width: 100vw !important;
    height: 100vh !important;
    border-radius: 0;
  }

  /* Fills the window, over the browser's own popover styles. Page styles do
     not move or resize it, as they cannot with native fullscreen. */
  .rr-player[data-rr-fills-window] {
    position: fixed !important;
    inset: 0 !important;
    box-sizing: border-box !important;
    width: 100% !important;
    height: 100% !important;
    min-width: 0 !important;
    min-height: 0 !important;
    max-width: none !important;
    max-height: none !important;
    margin: 0 !important;
    transform: none !important;
    translate: none !important;
    rotate: none !important;
    scale: none !important;
    /* The replay stays above the controls, also in vertical text. */
    writing-mode: horizontal-tb !important;
    /* The page can turn taps off around it, but the button to leave needs them. */
    pointer-events: auto !important;
    padding: 0 !important;
    border: 0 !important;
    border-radius: 0;
    overflow: visible;
  }

  /* Until the player has noticed that its popover closed, whatever display the
     page gives it. */
  .rr-player[data-rr-fills-window]:not(:popover-open) {
    display: none !important;
  }

  /* As browsers draw behind a fullscreen element, which may be see-through. */
  .rr-player[data-rr-fills-window]::backdrop {
    background: #000;
  }

  .rr-player.rr-player--toolbar {
    container-type: inline-size;
    --rr-surface: var(--rrweb-player-surface, #fff);
    /* Panels and popups over the replay, which may be translucent. */
    --rr-overlay: var(--rrweb-player-overlay, var(--rr-surface));
    --rr-text: var(--rrweb-player-text, #11103e);
    --rr-accent: var(--rrweb-player-accent, #4950f6);
    --rr-focus: var(--rrweb-player-focus-ring, var(--rr-accent));
    --rr-subtle: color-mix(in srgb, var(--rr-text) 10%, var(--rr-surface));
    --rr-track: color-mix(in srgb, var(--rr-text) 16%, var(--rr-surface));
    --rr-line: color-mix(in srgb, var(--rr-text) 22%, var(--rr-surface));
    --rr-muted: color-mix(in srgb, var(--rr-text) 68%, var(--rr-surface));
    --rr-accent-soft: var(--rrweb-player-control-selected, color-mix(in srgb, var(--rr-accent) 28%, var(--rr-surface)));
    background: var(--rr-surface);
    color: var(--rr-text);
  }
  /* A browser paints an unstyled page white, so the replayed page keeps a
     white canvas; only the letterbox around it takes the surface color. */
  .rr-player--toolbar :global(.replayer-wrapper) {
    background: #fff;
  }
  /* Unset, the frame stays clear and the player's surface shows through. */
  .rr-player--toolbar .rr-player__frame {
    background: var(--rrweb-player-letterbox, transparent);
  }

  .rr-player__viewport {
    position: relative;
  }

  .rr-player__surface {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    padding: 0;
    background: transparent;
    border: 0;
    cursor: pointer;
  }
  .rr-player__surface:disabled {
    cursor: default;
  }

  /* Keep clicks outside the overlay button available to the replay. */
  .rr-player__play-overlay {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    background: rgb(0 0 0 / 15%);
    opacity: 0;
    pointer-events: none;
    transition: opacity 120ms;
    /* Above the caption, which comes later and would cover the button. */
    z-index: 1;
  }
  .rr-player__viewport:hover .rr-player__play-overlay,
  .rr-player__play-overlay:focus-within {
    opacity: 1;
  }
  /* Touch screens, including ones next to a mouse, cannot hover. */
  @media (hover: none), (any-pointer: coarse) {
    .rr-player__play-overlay {
      opacity: 1;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .rr-player__play-overlay {
      transition: none;
    }
  }
  .rr-player__play-overlay > button {
    display: grid;
    place-items: center;
    box-sizing: border-box;
    inline-size: 50px;
    block-size: 48px;
    padding: 0;
    border: 0;
    border-radius: 8px;
    background: #222;
    color: #fff;
    font: 32px/1 system-ui, sans-serif;
    cursor: pointer;
    pointer-events: auto;
  }
  .rr-player__play-overlay > button:focus-visible {
    outline: 2px solid #4950f6;
    outline-offset: 2px;
  }

  .rr-player--click-to-play .rr-player__caption {
    pointer-events: none;
    user-select: none;
  }

  .rr-player__caption {
    bottom: 24px;
    position: absolute;
    left: 8%;
    right: 8%;
    margin: 0 auto;
    width: fit-content;
    max-width: 84%;
    max-height: 45%;
    overflow-y: auto;
    box-sizing: border-box;
    padding: 10px 16px;
    border-radius: 6px;
    background: rgba(24, 29, 40, 0.94);
    color: #fff;
    font: 16px/1.5 system-ui, sans-serif;
    text-align: center;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .rr-player__frame {
    overflow: hidden;
  }

  /* The iframe can still receive input when the Replayer enables interaction. */
  .rr-player__surface + .rr-player__frame {
    position: relative;
    pointer-events: none;
  }

  .replayer-wrapper {
    float: left;
    clear: both;
    transform-origin: top left;
    left: 50%;
    top: 50%;
  }

  .replayer-wrapper > iframe {
    border: none;
  }
</style>

<div
  class="rr-player"
  class:rr-player--click-to-play={clickToPlay === true}
  class:rr-player--toolbar={toolbar.kind === 'compact'}
  tabindex={showController && jumpSettings(features?.jump).keyboard === 'player'
    ? 0
    : showPlayOverlay
      ? -1
      : undefined}
  bind:this={player}
  style={playerStyle}
>
  <div class="rr-player__viewport" {style}>
    {#if clickToPlay === true}
      <button
        type="button"
        class="rr-player__surface"
        aria-label={playback === 'live'
          ? 'Live replay'
          : paused
            ? 'Play replay'
            : 'Pause replay'}
        disabled={playback === 'live'}
        on:pointerdown={startPress}
        on:pointermove={trackPress}
        on:pointerleave={leavePress}
        on:pointerup={finishPress}
        on:pointercancel={cancelPress}
        on:click={handleSurfaceClick}
      />
    {/if}
    <div class="rr-player__frame" bind:this={frame} {style} />
    {#if showPlayOverlay && (paused || (!showController && playback !== 'live'))}
      <div class="rr-player__play-overlay">
        <button type="button" tabindex={showController ? -1 : undefined}
          aria-label={paused ? 'Play' : 'Pause'} on:click={playFromOverlay}
        >
          {#if paused}
            ▶︎
          {:else}
            <svg width="32" height="32" viewBox="0 0 1024 1024" fill="currentColor" aria-hidden="true">
              <path d={pauseBars} />
            </svg>
          {/if}
        </button>
      </div>
    {/if}
    <div role="status" aria-live="polite" aria-atomic="true">
      {#if captionText !== undefined}
        <div class="rr-player__caption">{captionText}</div>
      {/if}
    </div>
  </div>
  {#if replayer}
    <Controller
      bind:controllerHeight
      bind:this={controller}
      {features}
      {modules}
      playerElement={player}
      {toolbar}
      controlVisibility={controls ?? {}}
      {icons}
      {recordingTimeZone}
      fullscreen={display.kind !== 'embedded'}
      on:ui-jump={({ detail }) => [...jumpListeners].forEach(listener => listener(detail))}
      {replayer}
      bind:captionText
      bind:showCaptions
      {showController}
      {autoPlay}
      {speed}
      defaultSpeed={speed}
      {speedOption}
      {skipInactive}
      {tags}
      {timelineMarkerColor}
      {inactiveColor}
      on:fullscreen={() => toggleFullscreen()}
    />
  {/if}
</div>
