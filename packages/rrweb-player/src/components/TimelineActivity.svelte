<script context="module" lang="ts">
  let nextHint = 0;
  import { pathMatches } from '../timeline-hit';
  const GRAPH = '.rr-activity';
  export function graphHandles(event: Event): boolean {
    return pathMatches(event, GRAPH);
  }
  export function graphAt(element: Element): boolean {
    return element.closest(GRAPH) !== null;
  }
</script>

<script lang="ts">
  import {createEventDispatcher, onDestroy} from 'svelte';
  import { ACTIVITY_LAYERS } from '../timeline-activity';
  import type {activitySamples, clickMarks, TimelineInteraction} from '../timeline-activity';
  import type {ReplayTimelineScale} from '../timeline-scale';
  import type {ActivityLayer} from '../features';
  import { formatTime } from '../utils';
  import IconOverride from './IconOverride.svelte';
  import type {PlayerIcons} from '../features';
  /** Host icons for the click and page change marks, with the toolbar only. */
  export let icons: PlayerIcons = {};
  export let seekable = true;
  export let scale: ReplayTimelineScale;
  export let samples: ReturnType<typeof activitySamples>;
  export let marks: ReturnType<typeof clickMarks>;
  export let navigationMarks: ReturnType<typeof clickMarks> = [];
  export let layers: Record<ActivityLayer, boolean>;
  export let currentTime: number;
  /** The player area that shows the graph while hovered below the graph's top. */
  export let container: HTMLElement;
  export let hoverEnabled = true;
  let graph: HTMLButtonElement;
  // Compare against the graph's current top edge because a resize can move it under a
  // stationary pointer.
  type HoverPointer = { kind: 'away' } | { kind: 'at'; y: number };
  let hover:
    | { kind: 'inactive' }
    | {
        kind: 'watching';
        target: HTMLElement;
        pointer: HoverPointer;
        below: boolean;
        resize: 'unsupported' | ResizeObserver;
      } = { kind: 'inactive' };
  const belowTop = (at: HoverPointer) =>
    at.kind === 'at' && !!graph && at.y >= graph.getBoundingClientRect().top;
  function trackHover(event: PointerEvent) {
    if (hover.kind !== 'watching') return;
    hover.pointer = event.pointerType === 'touch' ? { kind: 'away' } : { kind: 'at', y: event.clientY };
    hover.below = belowTop(hover.pointer);
  }
  const leaveHover = () => {
    if (hover.kind !== 'watching') return;
    hover.pointer = { kind: 'away' };
    hover.below = false;
  };
  const relayout = () => {
    if (hover.kind === 'watching') hover.below = belowTop(hover.pointer);
  };
  function stopWatching() {
    if (hover.kind !== 'watching') return;
    hover.target.removeEventListener('pointermove', trackHover);
    hover.target.removeEventListener('pointerleave', leaveHover);
    if (hover.resize !== 'unsupported') hover.resize.disconnect();
    hover = { kind: 'inactive' };
  }
  function watchHover(enabled: boolean, target: HTMLElement) {
    if (enabled && hover.kind === 'watching' && hover.target === target) return;
    stopWatching();
    if (!enabled) return;
    target.addEventListener('pointermove', trackHover);
    target.addEventListener('pointerleave', leaveHover);
    let resize: 'unsupported' | ResizeObserver = 'unsupported';
    if (typeof ResizeObserver !== 'undefined') {
      resize = new ResizeObserver(relayout);
      resize.observe(target);
    }
    hover = { kind: 'watching', target, pointer: { kind: 'away' }, below: false, resize };
  }
  $: watchHover(hoverEnabled, container);
  onDestroy(stopWatching);
  // The keyboard steps are described to keyboard and screen reader users.
  // A hover tooltip would show them to mouse users, for whom Enter does nothing.
  const hintId = `rr-activity-hint-${nextHint++}`;
  export let preview = false;
  /** The controller shares one preview between the graph and track. */
  export let interaction: TimelineInteraction = { kind: 'none' };
  function track(event: PointerEvent) {
    if (interaction.kind === 'keyboard') return;
    if (!preview || !seekable || event.pointerType === 'touch') return;
    const rect = (event.currentTarget as Element).getBoundingClientRect();
    if (!rect.width) return;
    const position = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    dispatch('preview', { kind: 'at', position, x: event.clientX, y: event.clientY });
  }
  const dispatch = createEventDispatcher<{
    seek: number;
    preview: { kind: 'at'; position: number; x: number; y: number } | { kind: 'cleared' };
    choose:
      | { kind: 'chosen'; time: number }
      | { kind: 'cleared'; reason: 'escape' | 'blur' | 'seek' | 'destroyed' };
  }>();
  // A graph removed under the pointer gets no pointerleave; clear its preview.
  onDestroy(() => {
    if (preview) dispatch('preview', { kind: 'cleared' });
    dispatch('choose', { kind: 'cleared', reason: 'destroyed' });
  });
  const round = (value:number) => Number(value.toFixed(3));
  type Band =
    | { kind: 'hidden' }
    | { kind: 'empty' }
    | { kind: 'drawable'; path: string };
  function paths(points: typeof samples, enabled: typeof layers): Band[] {
    const top = (point: typeof samples[number], count:number) => {
      let sum = 0;
      for (let i=0;i<count;i++) if (enabled[ACTIVITY_LAYERS[i]]) sum += point.layers[i];
      return round(100-94*sum);
    };
    return ACTIVITY_LAYERS.map((key,i) => {
      if (!enabled[key]) return { kind: 'hidden' };
      if (!points.some((point) => point.layers[i] > 0)) return { kind: 'empty' };
      const edge = (n:number) => points.map(p=>round(p.position*1000)+','+top(p,n));
      return { kind: 'drawable', path: 'M'+edge(i+1).join(' L')+' L'+edge(i).reverse().join(' L')+' Z' };
    });
  }
  $: bands = paths(samples,layers);
  function key(event: KeyboardEvent) {
    if (!seekable || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const from = interaction.kind === 'keyboard' ? interaction.time : currentTime;
    const step = event.shiftKey ? 5000 : 1000;
    const next = {
      ArrowLeft: from - step,
      ArrowRight: from + step,
      Home: 0,
      End: scale.total,
    }[event.key];
    if (event.key === 'Escape' && interaction.kind === 'keyboard') {
      dispatch('choose', { kind: 'cleared', reason: 'escape' });
      event.stopPropagation();
      return;
    }
    if (next === undefined) return;
    event.stopPropagation();
    event.preventDefault();
    dispatch('choose', { kind: 'chosen', time: Math.max(0, Math.min(scale.total, next)) });
  }
  function click(event: MouseEvent) {
    if (!seekable) return;
    // A pointer click seeks where it lands; Enter seeks to the keyboard choice.
    let time: number;
    if (event.detail) {
      const rect = (event.currentTarget as Element).getBoundingClientRect();
      if (!rect.width) return;
      time = scale.positionToTime((event.clientX - rect.left) / rect.width);
    } else if (interaction.kind === 'keyboard') time = interaction.time;
    else return;
    dispatch('choose', { kind: 'cleared', reason: 'seek' });
    dispatch('seek', time);
  }
</script>
<button bind:this={graph} type="button" disabled={!seekable} class="rr-activity" class:shown={hover.kind === 'watching' && hover.below}
  aria-label={!seekable ? 'Replay activity' : interaction.kind !== 'keyboard' ? 'Seek on activity graph' : `Seek to ${formatTime(interaction.time)} on activity graph`}
  aria-describedby={seekable ? hintId : undefined}
  aria-keyshortcuts={seekable ? 'ArrowLeft ArrowRight Home End Enter' : undefined}
  on:click|stopPropagation={click} on:keydown={key} on:blur={() => interaction.kind === 'keyboard' && dispatch('choose', { kind: 'cleared', reason: 'blur' })}
  on:pointermove={track} on:pointerleave={() => preview && dispatch('preview', { kind: 'cleared' })}>
  <svg aria-hidden="true" viewBox="0 0 1000 110" preserveAspectRatio="none">
    {#each bands as band, i}
      {#if band.kind === 'drawable'}<path data-layer={ACTIVITY_LAYERS[i]} d={band.path} style:fill="var(--rr-text, #262957)" fill-opacity={[0.17,0.36,0.65][i]} />{/if}
    {/each}
    {#if layers.clicks && !icons.click}
      {#each marks as mark}
        <line data-layer="clicks" x1={1000*mark.from} x2={1000*mark.to+0.001} y1="106" y2="106" style:stroke="var(--rr-text, #242276)" stroke-width="4" stroke-linecap="round" vector-effect="non-scaling-stroke" />
      {/each}
    {/if}
    {#if interaction.kind !== 'none'}
      <line x1={1000*scale.timeToPosition(interaction.time)} x2={1000*scale.timeToPosition(interaction.time)} y1="0" y2="110" style:stroke="var(--rr-focus, #4950f6)" stroke-dasharray="4 3" vector-effect="non-scaling-stroke" />
    {/if}
  </svg>
  <!-- Icon marks sit outside the stretched SVG so they keep their shape. A
       burst of clicks that shares one mark gets one icon at its middle. -->
  {#if layers.clicks && icons.click}
    {#each marks as mark}
      <span class="rr-activity__icon rr-activity__click" data-layer="clicks" style:left={`${50*(mark.from+mark.to)}%`}>
        <IconOverride {icons} name="click" />
      </span>
    {/each}
  {/if}
  {#if layers.navigation}
    {#each navigationMarks as mark}
      <span class="rr-activity__icon rr-activity__page" data-layer="navigation" style:left={`${50*(mark.from+mark.to)}%`}>
        <IconOverride {icons} name="navigation">
          <i class="rr-activity__dot" />
        </IconOverride>
      </span>
    {/each}
  {/if}
</button>
<span id={hintId} hidden>Use the arrow keys to choose a time, then press Enter to seek.</span>
<style>
  .rr-activity {position:absolute;bottom:100%;left:0;width:100%;height:clamp(30px,8vh,80px);margin:0;padding:0;border:0;background:transparent;opacity:0;pointer-events:none;transition:opacity .15s;cursor:crosshair;}
  .rr-activity.shown,
  .rr-activity:focus-visible,
  :global(.rr-progress:focus-within) .rr-activity {
    opacity: 1;
  }
  .rr-activity.shown:not(:disabled),
  .rr-activity:focus-visible:not(:disabled),
  :global(.rr-progress:focus-within) .rr-activity:not(:disabled) {
    pointer-events: auto;
  }
  /* The fade covers the labels and outer inset. The graph and seek target follow the scrubber. */
  .rr-activity::before {
    content: '';
    position: absolute;
    inset: 0 calc(-1 * var(--rr-timeline-inset, 0px)) 0
      calc(-1 * (var(--rr-timeline-inset, 0px) + var(--rr-selection-label-width, 0px)));
    background: linear-gradient(
      transparent,
      color-mix(in srgb, var(--rr-surface, #fff) 92%, transparent)
    );
    pointer-events: none;
  }
  .rr-activity > svg {position:relative;display:block;width:100%;height:100%;}
  /* Align the icons with the click lane at SVG coordinate 106. */
  .rr-activity__icon {position:absolute;bottom:calc(100% * 4 / 110);display:flex;transform:translate(-50%, 50%);pointer-events:none;color:var(--rr-text, #262957);}
  .rr-activity__dot {display:block;box-sizing:border-box;width:7px;height:7px;border-radius:50%;border:1.5px solid currentColor;background:var(--rr-surface, #fff);}
  /* Touch screens cannot hover, so the graph stays visible there, also on
     ones next to a mouse. */
  @media (hover: none), (any-pointer: coarse) {
    .rr-activity { opacity: 1; }
    .rr-activity:not(:disabled) { pointer-events: auto; }
  }
  @media (prefers-reduced-motion:reduce){.rr-activity{transition:none;}}
</style>
