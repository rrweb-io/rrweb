<script context="module" lang="ts">
  import { pathMatches } from '../timeline-hit';
  // A marker click can remove its target before the track handles the event.
  export function markersHandle(event: Event): boolean {
    const path = event.composedPath();
    const [target] = path;
    if (target instanceof Element && target.matches('.rr-timeline-markers__rows-content'))
      return false;
    return pathMatches(event, '.rr-timeline-markers');
  }
  export function markerAt(element: Element): boolean {
    return element.closest('.rr-timeline-markers') !== null;
  }
</script>

<script lang="ts">
  import { onMount, onDestroy, beforeUpdate, afterUpdate, createEventDispatcher, tick } from 'svelte';
  import PointMarker from './PointMarker.svelte';
  import RangeMarker from './RangeMarker.svelte';
  import MarkerPanel from './MarkerPanel.svelte';
  import { groupTimelineMarkers, markerKey, stackTicks, stackWidth, ticksShown } from '../timeline-markers';
  import { markerLabel, shapeOf } from '../timeline-markers';
  import type { ActiveMarker, DisplayTimelineMarker, TrackWidth } from '../timeline-markers';

  export let markers: readonly DisplayTimelineMarker[];
  /** Where a time offset sits on the timeline, in percent. */
  export let positionOf: (timeOffset: number) => number;
  export let active: ActiveMarker;
  export let defaultColor: string;
  /** How far below the track the range rows reach, in pixels. */
  export let depth = 0;
  /** How much room above the track point markers placed there need, in pixels. */
  export let above = 0;
  export let chapterTitles = true;
  export let currentChapter: { kind: 'between-chapters' } | { kind: 'in-chapter'; key: string } = { kind: 'between-chapters' };
  export let hoverTime: { kind: 'away' } | { kind: 'over-track'; time: number } = { kind: 'away' };

  const dispatch = createEventDispatcher<{
    select: DisplayTimelineMarker;
    'focus-timeline': void;
  }>();

  let layer: HTMLDivElement;
  let panelElement: HTMLDivElement | undefined;
  let track: TrackWidth = { kind: 'no-layout' };
  const within = (percent: number) => Math.max(0, Math.min(100, percent));

  $: chapters = markers.filter((marker) => shapeOf(marker) === 'chapter');
  $: ranges = markers.filter((marker) => shapeOf(marker) === 'range');
  $: spans = [...ranges, ...chapters];
  const PLACEMENTS = ['below', 'track', 'above', 'ranges'] as const;
  type Placement = (typeof PLACEMENTS)[number];
  const placementOf = (marker: DisplayTimelineMarker): Placement => marker.placement ?? 'below';
  $: groups = PLACEMENTS.flatMap((placement) =>
    groupTimelineMarkers(
      markers.filter((marker) => shapeOf(marker) === 'point' && placementOf(marker) === placement),
      positionOf,
      track,
    ),
  );
  const sameLine = (a: (typeof groups)[number] | undefined, b: (typeof groups)[number]) =>
    a !== undefined && placementOf(a.markers[0]) === placementOf(b.markers[0]);
  const TITLES_PX = 16;
  const MIN_TITLE_PX = 48;
  $: titlesHeight = chapterTitles && chapters.length > 0 ? TITLES_PX : 0;
  $: above = titlesHeight + (groups.some((group) => placementOf(group.markers[0]) === 'above') ? 20 : 0);
  // A chapter's own stretch runs to its end, or to where a later chapter
  // starts inside it, which then takes over the title and the highlight.
  type Stretch = { start: number; end: number };
  function stretchesOf(list: readonly DisplayTimelineMarker[], place: typeof positionOf) {
    const sorted = [...list].sort((a, b) => a.timeOffset - b.timeOffset);
    return new Map(sorted.map((chapter, index): [DisplayTimelineMarker, Stretch] => {
      const next = sorted[index + 1];
      const end = Math.min(chapter.endOffset!, next ? Math.max(chapter.timeOffset, next.timeOffset) : Infinity);
      return [chapter, { start: within(place(chapter.timeOffset)), end: within(place(end)) }];
    }));
  }
  $: stretches = stretchesOf(chapters, positionOf);
  // The chapter the pointer is over: the latest to start, as in the toolbar.
  $: hoveredChapter = hoverTime.kind === 'over-track' ? chapterOver(hoverTime.time, chapters) : undefined;
  function chapterOver(time: number, list: readonly DisplayTimelineMarker[]) {
    let found: DisplayTimelineMarker | undefined;
    for (const chapter of list)
      if (chapter.timeOffset <= time && time < chapter.endOffset! && (!found || chapter.timeOffset >= found.timeOffset)) found = chapter;
    return found;
  }
  // Hide titles until the track is measured and each title fits its stretch.
  const titleFits = (stretch: Stretch | undefined, at: TrackWidth) =>
    !!stretch && at.kind === 'measured' && ((stretch.end - stretch.start) * at.pixels) / 100 >= MIN_TITLE_PX;
  // Cap a stack's hit area at its neighbours once the track has a measured width.
  const preferredWidth = (list: readonly DisplayTimelineMarker[], id: ActiveMarker) => {
    const shown = ticksShown(list.length);
    return Math.max(20, stackWidth(stackTicks(list, shown, id), list.length - shown, id));
  };
  const hitWidthsOf = (list: typeof groups, at: TrackWidth, id: ActiveMarker) =>
    list.map((group, index) => at.kind === 'no-layout' ? preferredWidth(group.markers, id) : Math.max(9, Math.min(
      preferredWidth(group.markers, id),
      sameLine(list[index - 1], group) ? (group.position - list[index - 1].position) * at.pixels / 100 : Infinity,
      sameLine(list[index + 1], group) ? (list[index + 1].position - group.position) * at.pixels / 100 : Infinity,
    )));
  $: hitWidths = hitWidthsOf(groups, track, active);
  const MIN_BAR_PX = 8;
  // A stretch of a row, in percent of the timeline.
  type Slot = { start: number; end: number };
  // Where a bar is drawn: at least its minimum width, ending inside the
  // timeline, so one at or past the end still shows there. Without a
  // layout, bars have no minimum width.
  function drawnSpan(start: number, end: number, at: TrackWidth): Slot {
    const drawnEnd = Math.max(end, start + (at.kind === 'measured' ? (MIN_BAR_PX / at.pixels) * 100 : 0));
    return drawnEnd <= 100 ? { start, end: drawnEnd } : { start: Math.max(0, 100 - (drawnEnd - start)), end: 100 };
  }
  const spanOf = (marker: DisplayTimelineMarker, at: TrackWidth, place: typeof positionOf) =>
    drawnSpan(within(place(marker.timeOffset)), within(place(marker.endOffset ?? marker.timeOffset)), at);
  // Point markers placed with the ranges hold their slots in the first row,
  // so a range that would cover one takes a row below. Rows depend on the
  // mapping as much as on the ranges and the width.
  function rowsOf(list: readonly DisplayTimelineMarker[], points: readonly Slot[], at: TrackWidth, place: typeof positionOf) {
    const taken: Slot[][] = [[...points]];
    const rows = new Map<DisplayTimelineMarker, number>();
    for (const marker of [...list].sort((a, b) => a.timeOffset - b.timeOffset)) {
      const slot = spanOf(marker, at, place);
      const free = taken.findIndex((row) => row.every((other) => other.end <= slot.start || other.start >= slot.end));
      const row = free === -1 ? taken.push([]) - 1 : free;
      taken[row].push(slot);
      rows.set(marker, row);
    }
    return rows;
  }
  // A point's slot spans its hit area, or only its position before the
  // track is measured.
  const pointSlots = (list: typeof groups, widths: readonly number[], at: TrackWidth): Slot[] =>
    list.flatMap((group, index) => {
      if (placementOf(group.markers[0]) !== 'ranges') return [];
      const half = at.kind === 'measured' ? (widths[index] / 2 / at.pixels) * 100 : 0;
      return [{ start: group.position - half, end: group.position + half }];
    });
  // Rows below the point markers hold the ranges, each in the first row it
  // fits, and the point markers placed with them in the first row.
  const ROW_PX = 18;
  $: rangeRows = rowsOf(ranges, pointSlots(groups, hitWidths, track), track, positionOf);
  $: rangeLine = ranges.length > 0 || groups.some((group) => placementOf(group.markers[0]) === 'ranges');
  $: rowCount = rangeLine ? Math.max(1, ...[...rangeRows.values()].map((row) => row + 1)) : 0;
  // The controls grow by at most four rows; the rows past them scroll, so
  // many overlapping ranges never push the controls off a short screen.
  const MAX_ROWS = 4;
  $: rowsDepth = Math.min(rowCount, MAX_ROWS) * ROW_PX;
  // Ranges can sit closer to the track when there are no point markers below it.
  const LANE_PX = 20;
  const NARROW_LANE_PX = 4;
  $: laneHeight =
    !groups.some((group) => placementOf(group.markers[0]) === 'below') && rangeLine ? NARROW_LANE_PX : LANE_PX;
  $: depth = rowsDepth + laneHeight - LANE_PX;
  function targetOf(key: string, currentGroups: typeof groups, currentRanges: typeof ranges) {
    const range = currentRanges.find((marker) => markerKey(marker) === key);
    if (range)
      return {
        markers: [range],
        position: within((positionOf(range.timeOffset) + positionOf(range.endOffset!)) / 2),
      };
    return currentGroups.find((group) => group.markers.some((marker) => markerKey(marker) === key));
  }
  const membersOf = (list: readonly DisplayTimelineMarker[]) => list.map(markerKey).join('\n');

  type State = { kind: 'preview' } | { kind: 'list'; key: string; members: string };
  let state: State = { kind: 'preview' };
  // Keep hover and focus independent. A short delay lets the pointer cross the gap to the panel.
  type Pointer =
    | { kind: 'away' }
    | { kind: 'trigger' | 'panel' | 'dismissed'; key: string }
    | { kind: 'crossing-gap'; key: string; over: Crossed; timer: ReturnType<typeof setTimeout> };
  // On the way to a panel the pointer can pass over a range.
  type Crossed = { kind: 'gap' } | { kind: 'marker'; key: string };
  const HOLD_MS = 300;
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

  function reconcile(
    currentGroups: typeof groups,
    currentSpans: typeof spans,
  ) {
    if (state.kind === 'list') {
      const current = targetOf(state.key, currentGroups, currentSpans);
      if (!current || membersOf(current.markers) !== state.members) state = { kind: 'preview' };
    }
    if (pointer.kind !== 'away' && !targetOf(pointer.key, currentGroups, currentSpans)) point({ kind: 'away' });
    if (focus.kind !== 'none' && !targetOf(focus.key, currentGroups, currentSpans)) focus = { kind: 'none' };
  }
  $: reconcile(groups, spans);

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
  $: target = shown.kind === 'none' ? undefined : targetOf(shown.key, groups, spans);
  $: coversCaptions = shown.kind !== 'none' && !!target;

  // Hovering a stack shows that list; keyboard focus on a stack shows a
  // summary, and Enter opens the list.
  $: hovered = shown.kind === 'hover' && !!target;
  $: hoverList = hovered && !!target && target.markers.length > 1;

  function enter(key: string) {
    // A range in a row above the one whose panel is open lies on the way
    // up to that panel, so it takes over only after the hold.
    if (pointer.kind === 'crossing-gap' && rowOf(key) < rowOf(pointer.key)) {
      const over: Crossed = { kind: 'marker', key };
      return point({ ...pointer, over, timer: setTimeout(() => hover(key), HOLD_MS) });
    }
    hover(key);
  }
  // Point markers sit above every row.
  const rowOf = (key: string) => {
    const range = ranges.find((marker) => markerKey(marker) === key);
    return (range && rangeRows.get(range)) ?? -1;
  };
  function hover(key: string) {
    point({ kind: 'trigger', key });
    lead = 'pointer';
  }
  function leave(key: string) {
    if (pointer.kind === 'crossing-gap' && pointer.over.kind === 'marker' && pointer.over.key === key)
      return cross(pointer.key);
    if (pointer.kind === 'away' || pointer.key !== key) return;
    // Only a panel the pointer can reach holds it.
    if (!hovered) return point({ kind: 'away' });
    cross(key);
  }
  function cross(key: string) {
    point({ kind: 'crossing-gap', key, over: { kind: 'gap' }, timer: setTimeout(() => point({ kind: 'away' }), HOLD_MS) });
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
  function clearPreviews() {
    if (pointer.kind !== 'away') point({ kind: 'dismissed', key: pointer.key });
    if (focus.kind === 'marker') focus = { kind: 'dismissed', key: focus.key };
  }

  function triggerOf(key: string) {
    const first = targetOf(key, groups, spans)?.markers[0];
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
  // A hover preview can be open with focus elsewhere, so Escape must also reach it there.
  function onKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') closeList();
    else scrollPreview(event);
  }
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
    if (!to || (shown.kind !== 'hover' && shown.kind !== 'focus') || !panelElement || event.altKey || event.ctrlKey || event.metaKey) return;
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
  style:--rr-marker-rows={`${rowsDepth}px`}
  style:--rr-range-row={`${ROW_PX}px`}
  style:--rr-marker-lane={`${laneHeight}px`}
  style:--rr-chapter-titles={`${titlesHeight}px`}
  on:keydown={onKeydown}
  on:focusin={onFocusin}
  on:focusout={onFocusout}
>
  {#if rangeLine}
    <div class="rr-timeline-markers__rows-content">
      <div class="rr-timeline-markers__rows-extent" aria-hidden="true" style:height={`${rowCount * ROW_PX}px`} />
      {#each groups as group, index (markerKey(group.markers[0]))}
        {#if placementOf(group.markers[0]) === 'ranges'}
          <PointMarker
            {group}
            placement="ranges"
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
        {/if}
      {/each}
      {#each [...rangeRows] as [marker, row] (markerKey(marker))}
        <RangeMarker
          {marker}
          start={spanOf(marker, track, positionOf).start}
          end={spanOf(marker, track, positionOf).end}
          top={row * ROW_PX + 2}
          {active}
          {defaultColor}
          on:click={() => activate([marker])}
          on:mouseenter={() => enter(markerKey(marker))}
          on:mouseleave={() => leave(markerKey(marker))}
          on:focus={() => focusMarker(markerKey(marker))}
          on:blur={() => blurMarker(markerKey(marker))}
        />
      {/each}
    </div>
  {/if}
  {#each chapters as chapter (markerKey(chapter))}
    {@const start = within(positionOf(chapter.timeOffset))}
    {@const width = within(positionOf(chapter.endOffset ?? chapter.timeOffset)) - start}
    <div
      class="rr-timeline-markers__chapter"
      class:rr-timeline-markers__chapter--hovered={chapter === hoveredChapter}
      data-marker-key={markerKey(chapter)}
      style:left={`${start}%`}
      style:width={`${width}%`}
    >
      <!-- Every chapter's name for screen readers, with or without the toolbar
           or a title that fits. -->
      <span class="rr-timeline-markers__chapter-name">{markerLabel(chapter)}: {chapter.text}</span>
    </div>
    {@const stretch = stretches.get(chapter)}
    {#if chapterTitles && stretch && titleFits(stretch, track)}
      <span
        class="rr-timeline-markers__chapter-title"
        class:current={currentChapter.kind === 'in-chapter' && markerKey(chapter) === currentChapter.key}
        aria-hidden="true"
        style:left={`${stretch.start}%`}
        style:width={`${stretch.end - stretch.start}%`}
      >{chapter.text}</span>
    {/if}
  {/each}
  {#each groups as group, index (markerKey(group.markers[0]))}
    {#if placementOf(group.markers[0]) !== 'ranges'}
      <PointMarker
        {group}
        placement={placementOf(group.markers[0])}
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
    {/if}
  {/each}
  {#if shown.kind !== 'none' && target}
    <MarkerPanel
      bind:element={panelElement}
      markers={target.markers}
      position={target.position}
      raised={shapeOf(target.markers[0]) === 'point' && placementOf(target.markers[0]) === 'above' ? 20 + titlesHeight : 0}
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
    --rr-marker-panel-gap: 12px;
    position: absolute;
    inset: 0;
    pointer-events: none;
  }
  .rr-timeline-markers :global(.rr-custom-event-container) { pointer-events: auto; }
  .rr-timeline-markers__rows-content {
    position: absolute;
    top: calc(100% + var(--rr-marker-gap) + var(--rr-marker-lane));
    left: 0;
    right: 0;
    height: var(--rr-marker-rows);
    overflow-x: hidden;
    overflow-y: auto;
    overscroll-behavior: contain;
    /* A scrollbar would narrow the rows, and the bars would leave their times. */
    scrollbar-width: none;
    pointer-events: auto;
  }
  .rr-timeline-markers__rows-content::-webkit-scrollbar { display: none; }
  /* Points placed with the ranges scroll with them, in the first row. */
  .rr-timeline-markers__rows-content :global(.rr-custom-event-container--ranges) { top: 0; }
  .rr-timeline-markers__rows-extent { pointer-events: none; }
  .rr-timeline-markers__chapter-name {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .rr-timeline-markers__chapter {
    position: absolute;
    top: 0;
    height: var(--rr-marker-track);
    box-sizing: border-box;
    border-inline: 1px solid var(--rr-surface, #fff);
    pointer-events: none;
  }
  .rr-timeline-markers__chapter-title {
    position: absolute;
    bottom: calc(100% + 3px);
    box-sizing: border-box;
    padding: 0 3px;
    overflow: hidden;
    color: var(--rr-muted, #6b6b80);
    font: 11px/13px system-ui, sans-serif;
    white-space: nowrap;
    text-overflow: ellipsis;
    pointer-events: none;
  }
  .rr-timeline-markers__chapter-title.current {
    color: var(--rr-text, #11103e);
    font-weight: 600;
  }
  .rr-timeline-markers__chapter--hovered {
    top: -2px;
    height: calc(var(--rr-marker-track) + 4px);
    border-radius: 2px;
    background: color-mix(in srgb, var(--rr-text, #11103e) 25%, transparent);
  }
</style>
