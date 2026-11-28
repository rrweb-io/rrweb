<script context="module" lang="ts">
  import { pathMatches } from '../timeline-hit';
  export function markersHandle(event: Event): boolean {
    return pathMatches(event, '.rr-timeline-markers');
  }
  export function markerAt(element: Element): boolean {
    return element.closest('.rr-timeline-markers') !== null;
  }
</script>

<script lang="ts">
  import { onMount, onDestroy, beforeUpdate, afterUpdate, createEventDispatcher, tick } from 'svelte';
  import PointMarker from './PointMarker.svelte';
  import MarkerPanel from './MarkerPanel.svelte';
  import { groupTimelineMarkers, markerKey, stackTicks, stackWidth, ticksShown } from '../timeline-markers';
  import type { ActiveMarker, DisplayTimelineMarker, TrackWidth } from '../timeline-markers';

  export let markers: readonly DisplayTimelineMarker[];
  /** Where a time offset sits on the timeline, in percent. */
  export let positionOf: (timeOffset: number) => number;
  export let active: ActiveMarker;
  export let defaultColor: string;

  const dispatch = createEventDispatcher<{
    select: DisplayTimelineMarker;
    'focus-timeline': void;
  }>();

  let layer: HTMLDivElement;
  let panelElement: HTMLDivElement | undefined;
  let track: TrackWidth = { kind: 'no-layout' };

  // Layout: markers less than 9 pixels apart share a stack.
  $: groups = groupTimelineMarkers(markers, positionOf, track);
  // Keep a 20px target where it fits, wider for a stack's count, without
  // covering neighbours; until the track has a width, nothing limits it.
  const preferredWidth = (list: readonly DisplayTimelineMarker[], id: ActiveMarker) => {
    const shown = ticksShown(list.length);
    return Math.max(20, stackWidth(stackTicks(list, shown, id), list.length - shown, id));
  };
  const hitWidthsOf = (list: typeof groups, at: TrackWidth, id: ActiveMarker) =>
    list.map((group, index) => at.kind === 'no-layout' ? preferredWidth(group.markers, id) : Math.max(9, Math.min(
      preferredWidth(group.markers, id),
      index > 0 ? (group.position - list[index - 1].position) * at.pixels / 100 : Infinity,
      index + 1 < list.length ? (list[index + 1].position - group.position) * at.pixels / 100 : Infinity,
    )));
  $: hitWidths = hitWidthsOf(groups, track, active);

  function targetOf(key: string, currentGroups: typeof groups) {
    return currentGroups.find((group) => group.markers.some((marker) => markerKey(marker) === key));
  }
  const membersOf = (list: readonly DisplayTimelineMarker[]) => list.map(markerKey).join('\n');

  type State =
    | { kind: 'preview' }
    | { kind: 'list'; key: string; members: string };
  let state: State = { kind: 'preview' };
  // Track hover and focus separately. The delay lets the pointer cross the gap to the
  // panel.
  type Pointer =
    | { kind: 'away' }
    | { kind: 'trigger' | 'panel' | 'dismissed'; key: string }
    | { kind: 'crossing-gap'; key: string; timer: ReturnType<typeof setTimeout> };
  let pointer: Pointer = { kind: 'away' };
  let focus: { kind: 'none' } | { kind: 'marker' | 'dismissed'; key: string } = { kind: 'none' };
  const pointing = (at: Pointer) => at.kind !== 'away' && at.kind !== 'dismissed';
  // Which of the two moved last, and so shows when both are on a marker.
  let lead: 'pointer' | 'focus' = 'pointer';
  function point(next: Pointer) {
    if (pointer.kind === 'crossing-gap') clearTimeout(pointer.timer);
    pointer = next;
  }
  onDestroy(() => point({ kind: 'away' }));

  function reconcile(currentGroups: typeof groups) {
    if (state.kind === 'list') {
      const current = targetOf(state.key, currentGroups);
      if (!current || membersOf(current.markers) !== state.members) state = { kind: 'preview' };
    }
    if (pointer.kind !== 'away' && !targetOf(pointer.key, currentGroups)) point({ kind: 'away' });
    if (focus.kind !== 'none' && !targetOf(focus.key, currentGroups)) focus = { kind: 'none' };
  }
  $: reconcile(groups);

  type Shown =
    | { kind: 'none' }
    | { kind: 'hover' | 'focus'; key: string }
    | { kind: 'list'; key: string };
  const shownBy = (current: State, at: Pointer, focused: typeof focus, last: typeof lead): Shown => {
    if (current.kind === 'list') return current;
    if (focused.kind === 'marker' && (last === 'focus' || !pointing(at)))
      return { kind: 'focus', key: focused.key };
    return pointing(at) && at.kind !== 'away' ? { kind: 'hover', key: at.key } : { kind: 'none' };
  };
  $: shown = shownBy(state, pointer, focus, lead);
  export let coversCaptions = false;
  $: target = shown.kind === 'none' ? undefined : targetOf(shown.key, groups);
  $: coversCaptions = shown.kind !== 'none' && !!target;

  // Hovering a stack shows that list; keyboard focus on a stack shows a
  // summary, and Enter opens the list.
  $: hovered = shown.kind === 'hover' && !!target;
  $: hoverList = hovered && !!target && target.markers.length > 1;

  function enter(key: string) {
    point({ kind: 'trigger', key });
    lead = 'pointer';
  }
  function leave(key: string) {
    if (pointer.kind === 'away' || pointer.key !== key) return;
    // Only a panel the pointer can reach holds it.
    if (!hovered) return point({ kind: 'away' });
    point({ kind: 'crossing-gap', key, timer: setTimeout(() => point({ kind: 'away' }), 300) });
  }
  function focusMarker(key: string) {
    // Focus handed back to a dismissed marker keeps its preview closed.
    if (focus.kind === 'dismissed' && focus.key === key) return;
    focus = { kind: 'marker', key };
    lead = 'focus';
  }
  function blurMarker(key: string) {
    if (focus.kind !== 'none' && focus.key === key) focus = { kind: 'none' };
  }
  // A list replaces the previews, and closing it shows none until the
  // pointer or focus moves to a marker again.
  function clearPreviews() {
    if (pointer.kind !== 'away') point({ kind: 'dismissed', key: pointer.key });
    if (focus.kind === 'marker') focus = { kind: 'dismissed', key: focus.key };
  }

  function triggerOf(key: string) {
    const first = targetOf(key, groups)?.markers[0];
    return first && Array.from(layer.querySelectorAll<HTMLButtonElement>('.rr-custom-event'))
      .find((button) => button.dataset.markerKey === markerKey(first));
  }
  // Inside a shadow root the document reports the host as focused; the
  // player's own document, which may be an iframe's, says when focus is lost.
  const focusedElement = () =>
    (layer?.getRootNode() as Document | ShadowRoot | undefined)?.activeElement ??
    layer?.ownerDocument.activeElement;

  function activate(list: readonly DisplayTimelineMarker[]) {
    if (list.length === 1) {
      closeList();
      dispatch('select', list[0]);
      return;
    }
    const key = markerKey(list[0]);
    if (state.kind === 'list' && state.key === key) {
      closeList();
      return;
    }
    point({ kind: 'away' });
    state = { kind: 'list', key, members: membersOf(list) };
    void tick().then(() =>
      panelElement?.querySelector<HTMLButtonElement>('button.rr-custom-event__choice')?.focus(),
    );
  }
  function closeList() {
    if (state.kind !== 'list') return;
    const trigger = triggerOf(state.key);
    const hadFocus = !!panelElement?.contains(focusedElement());
    state = { kind: 'preview' };
    clearPreviews();
    if (!hadFocus) return;
    if (trigger?.dataset.markerKey) focus = { kind: 'dismissed', key: trigger.dataset.markerKey };
    if (trigger) trigger.focus();
    else dispatch('focus-timeline');
  }
  // The list closes before the host hears of the pick, so whatever the host
  // does next sees a closed panel.
  function choose(marker: DisplayTimelineMarker) {
    if (state.kind === 'list') closeList();
    else clearPreviews();
    dispatch('select', marker);
  }
  // Escape in an open list closes it. A preview closes on Escape wherever
  // focus is, as content shown on hover must, so the window listens while
  // one shows.
  function onKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') closeList();
    else scrollPreview(event);
  }
  // A focused marker's preview may hold more text than fits: the up and
  // down arrows, Page Up and Page Down, Home and End scroll it, and the
  // preview stays open. The marker's accessible name carries the full text.
  const SCROLL_KEYS: Record<string, (panel: HTMLElement) => number> = {
    ArrowDown: (panel) => panel.scrollTop + 40,
    ArrowUp: (panel) => panel.scrollTop - 40,
    PageDown: (panel) => panel.scrollTop + panel.clientHeight * 0.9,
    PageUp: (panel) => panel.scrollTop - panel.clientHeight * 0.9,
    Home: () => 0,
    End: (panel) => panel.scrollHeight,
  };
  function scrollPreview(event: KeyboardEvent) {
    const to = SCROLL_KEYS[event.key];
    if (!to || shown.kind === 'list' || shown.kind === 'none' || !panelElement || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!(event.target instanceof HTMLElement) || !event.target.dataset.markerKey) return;
    event.preventDefault();
    panelElement.scrollTop = Math.max(0, to(panelElement));
  }
  function closePreviewOnEscape(event: KeyboardEvent) {
    if (event.key === 'Escape' && state.kind === 'preview') clearPreviews();
  }
  function listenForEscape(previewing: boolean) {
    const win = layer?.ownerDocument.defaultView;
    if (!win) return;
    if (previewing) win.addEventListener('keydown', closePreviewOnEscape);
    else win.removeEventListener('keydown', closePreviewOnEscape);
  }
  $: listenForEscape(shown.kind === 'hover' || shown.kind === 'focus');
  onDestroy(() => listenForEscape(false));
  // Listen inside the marker layer so focus changes also work in closed shadow roots and
  // iframes.
  function onFocusin(event: FocusEvent) {
    if (hoverList && shown.kind === 'hover' && target && event.target instanceof Node && panelElement?.contains(event.target)) {
      point({ kind: 'away' });
      state = { kind: 'list', key: shown.key, members: membersOf(target.markers) };
    }
  }
  function onFocusout(event: FocusEvent) {
    const next = event.relatedTarget;
    if (state.kind === 'list' && !(next instanceof Node && layer.contains(next))) {
      state = { kind: 'preview' };
      clearPreviews();
    }
  }

  // Regrouping or new markers can replace the focused button, which loses
  // focus. Focus then moves to the same marker's stack, or to the timeline.
  // Focus the viewer moved elsewhere stays there. (A list's choices survive
  // text changes, and a list closes when its members change.)
  let restoration: { kind: 'none' } | { kind: 'pending'; key: string } = { kind: 'none' };
  beforeUpdate(() => {
    const element = focusedElement();
    // An update can run twice in one flush; the second must not forget
    // what the first saw.
    if (element instanceof HTMLElement && layer?.contains(element) && element.dataset.markerKey)
      restoration = { kind: 'pending', key: element.dataset.markerKey };
  });
  afterUpdate(() => {
    const was = restoration;
    restoration = { kind: 'none' };
    const now = focusedElement();
    if (was.kind === 'none' || (now && now !== layer.ownerDocument.body)) return;
    const next = triggerOf(was.key);
    if (next) next.focus();
    else dispatch('focus-timeline');
  });

  onMount(() => {
    const measure = () => {
      const pixels = layer.clientWidth;
      track = pixels > 0 ? { kind: 'measured', pixels } : { kind: 'no-layout' };
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      const win = layer.ownerDocument.defaultView ?? window;
      win.addEventListener('resize', measure);
      return () => win.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(layer);
    return () => observer.disconnect();
  });
</script>

<!-- svelte-ignore a11y-no-static-element-interactions -->
<div
  bind:this={layer}
  class="rr-timeline-markers"
  on:keydown={onKeydown}
  on:focusin={onFocusin}
  on:focusout={onFocusout}
>
  {#each groups as group, index (markerKey(group.markers[0]))}
    <PointMarker
      {group}
      hitWidth={hitWidths[index]}
      expanded={(state.kind === 'list' || hoverList) && target === group}
      {active}
      {defaultColor}
      on:click={() => activate(group.markers)}
      on:mouseenter={() => enter(markerKey(group.markers[0]))}
      on:mouseleave={() => leave(markerKey(group.markers[0]))}
      on:focus={() => focusMarker(markerKey(group.markers[0]))}
      on:blur={() => blurMarker(markerKey(group.markers[0]))}
    />
  {/each}
  {#if shown.kind !== 'none' && target}
    <MarkerPanel
      bind:element={panelElement}
      markers={target.markers}
      position={target.position}
      presentation={shown.kind === 'list' || hoverList ? 'list' : shown.kind === 'hover' ? 'hovered-preview' : 'focused-preview'}
      {active}
      {defaultColor}
      on:choose={({ detail }) => choose(detail)}
      on:mouseenter={() => pointing(pointer) && pointer.kind !== 'away' && point({ kind: 'panel', key: pointer.key })}
      on:mouseleave={() => pointer.kind !== 'away' && leave(pointer.key)}
    />
  {/if}
</div>

<style>
  .rr-timeline-markers {
    --rr-marker-track: 4px;
    --rr-marker-gap: 1px;
    --rr-marker-lane: 20px;
    --rr-marker-panel-gap: 12px;
    position: absolute;
    inset: 0;
    pointer-events: none;
  }
  .rr-timeline-markers :global(.rr-custom-event-container) { pointer-events: auto; }
</style>
