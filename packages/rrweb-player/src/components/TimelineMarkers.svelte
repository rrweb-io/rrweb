<script context="module" lang="ts">
  // A popup can cross other tracks or reveal a marker beneath it when dismissed.
  const blocksHover = new WeakMap<Element, (event: MouseEvent) => boolean>();
</script>

<script lang="ts">
  import { onMount, onDestroy, beforeUpdate, afterUpdate, createEventDispatcher, tick } from 'svelte';
  import PointMarker from './PointMarker.svelte';
  import RangeMarker from './RangeMarker.svelte';
  import { POINT_HANDLE_OFFSET_PX, POINT_HANDLE_WIDTH_PX, type MarkerEdge } from './MarkerHandles.svelte';
  import MarkerPanel from './MarkerPanel.svelte';
  import { replayTookFocus } from './replay-focus';
  import { overHoverPanel } from './popover-position';
  import { groupTimelineMarkers, markerKey, stackTicks, stackWidth, ticksShown } from '../timeline-markers';
  import SeekPreview from './SeekPreview.svelte';
  import { markerLabel, shapeOf } from '../timeline-markers';
  import type { ActiveMarker, DisplayTimelineMarker, TrackWidth } from '../timeline-markers';
  import type { TimelineMarkerChange, TimelineSelection } from '../types';

  export let markers: readonly DisplayTimelineMarker[];
  /** Where a time offset sits on the timeline, in percent. */
  export let positionOf: (timeOffset: number) => number;
  /** The moment a point on the timeline, in percent, stands for. */
  export let timeOf: (percent: number) => number;
  /** Whether viewers select points and sections in the lane. */
  export let creatable = false;
  /** A named track lays out its marker rows in the normal flow. */
  export let trackLabel: string | undefined = undefined;
  /** Whether viewers move and resize host ranges. */
  export let adjustable: EditPermissions;
  /** Whether viewers can rename host markers from their panel. */
  export let renamable: EditPermissions;
  export let active: ActiveMarker;
  export let defaultColor: string;
  export let selectionColor: string;
  /** How far below the track the range rows reach, in pixels. */
  export let depth = 0;
  /** How much room above the track point markers placed there need, in pixels. */
  export let above = 0;
  export let chapterTitles = true;
  export let currentChapter: { kind: 'between-chapters' } | { kind: 'in-chapter'; key: string } = { kind: 'between-chapters' };
  export let removable: EditPermissions;
  export let hoverTime: { kind: 'away' } | { kind: 'over-track'; time: number } = { kind: 'away' };

  const dispatch = createEventDispatcher<{
    select: DisplayTimelineMarker;
    change: { marker: DisplayTimelineMarker; change: TimelineMarkerChange };
    create: TimelineSelection;
    remove: DisplayTimelineMarker;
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
  const MIN_BAR_PX = POINT_HANDLE_OFFSET_PX * 2;
  const canMove = (marker: DisplayTimelineMarker, permissions: EditPermissions) =>
    allowsEdit(marker, permissions) && marker.movable !== false;
  // A stretch of a row, in percent of the timeline.
  type Slot = { start: number; end: number };
  type Bar = Slot & { pointSized: boolean };
  type RangeLayout = { row: number; bar: Bar; movable: boolean };
  // Where a bar is drawn: at least its minimum width, ending inside the
  // timeline, so one at or past the end still shows there. Without a
  // layout, bars have no minimum width.
  function drawnSpan(start: number, end: number, at: TrackWidth): Bar {
    const minWidth = at.kind === 'measured' ? (MIN_BAR_PX / at.pixels) * 100 : 0;
    const pointSized = at.kind === 'measured' && end - start <= minWidth;
    const drawnEnd = Math.max(end, start + minWidth);
    return drawnEnd <= 100
      ? { start, end: drawnEnd, pointSized }
      : { start: Math.max(0, 100 - (drawnEnd - start)), end: 100, pointSized };
  }
  // Point markers placed with the ranges hold their slots in the first row,
  // so a range that would cover one takes a row below. Rows depend on the
  // mapping as much as on the ranges and the width.
  function rowsOf(list: readonly DisplayTimelineMarker[], points: readonly Slot[], at: TrackWidth, place: typeof positionOf, permissions: EditPermissions) {
    const taken: Slot[][] = [[...points]];
    const rows = new Map<DisplayTimelineMarker, RangeLayout>();
    for (const marker of [...list].sort((a, b) => a.timeOffset - b.timeOffset)) {
      const movable = canMove(marker, permissions);
      const bar = drawnSpan(within(place(marker.timeOffset)), within(place(marker.endOffset!)), at);
      // Outside handles must stay clear of other markers on the same row.
      const handleSpace = movable && bar.pointSized && at.kind === 'measured' ? (POINT_HANDLE_WIDTH_PX / at.pixels) * 100 : 0;
      const slot = { start: bar.start - handleSpace, end: bar.end + handleSpace };
      const free = taken.findIndex((row) => row.every((other) => other.end <= slot.start || other.start >= slot.end));
      const row = free === -1 ? taken.push([]) - 1 : free;
      taken[row].push(slot);
      rows.set(marker, { row, bar, movable });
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
  $: rangeRows = rowsOf(ranges, pointSlots(groups, hitWidths, track), track, positionOf, adjustable);
  // With selecting on, a selection lane shows before anything is selected,
  // as somewhere to start.
  $: rangeLine = creatable || ranges.length > 0 || drawn.kind === 'create' || groups.some((group) => placementOf(group.markers[0]) === 'ranges');
  $: rowCount = rangeLine
    ? Math.max(1, drawn.kind === 'adjust' ? drawn.row + 1 : 0, ...[...rangeRows.values()].map(({ row }) => row + 1))
    : 0;
  // The controls grow by at most four rows; the rows past them scroll, so
  // many overlapping ranges never push the controls off a short screen.
  const MAX_ROWS = 4;
  $: rowsDepth = Math.min(rowCount, MAX_ROWS) * ROW_PX;
  // How far the rows are scrolled, so guides line up with a scrolled bar.
  let rowsElement: HTMLDivElement | undefined;
  let rowsScroll = 0;
  // A new scroller starts at the top.
  $: if (!rowsElement) rowsScroll = 0;
  // Ranges can sit closer to the track when there are no point markers below it.
  const LANE_PX = 20;
  const NARROW_LANE_PX = 4;
  $: laneHeight =
    !groups.some((group) => placementOf(group.markers[0]) === 'below') && rangeLine ? NARROW_LANE_PX : LANE_PX;
  $: depth = rowsDepth + laneHeight - LANE_PX;
  // What a drag draws, once a press becomes one, so a click never changes
  // the layout: a new section's bar in the first row, over the others, or
  // the moved or resized range's own bar following the pointer in its row. Guide lines
  // run from each end of the bar up through the track, with the moment each
  // stands for, so the ends line up exactly.
  type Drawn =
    | { kind: 'none' }
    | { kind: 'create'; positions: number[]; times: [number, number] }
    | { kind: 'adjust'; key: string; row: number; positions: number[]; times: [number, number] };
  function drawnBy(current: State, list: readonly DisplayTimelineMarker[]): Drawn {
    if (current.kind !== 'gesture' || current.phase !== 'dragging') return { kind: 'none' };
    const moments = times(current.operation, current.at);
    const positions = moments.map(positionOf);
    if (current.operation.kind === 'create') return { kind: 'create', positions, times: moments };
    const key = markerKey(current.operation.marker);
    return list.some((marker) => markerKey(marker) === key)
      ? { kind: 'adjust', key, row: current.operation.row, positions, times: moments }
      : { kind: 'none' };
  }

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

  type Operation =
    | { kind: 'create'; grab: number }
    | { kind: 'resize'; marker: DisplayTimelineMarker; row: number; fixed: number; offset: number }
    | { kind: 'move'; marker: DisplayTimelineMarker; row: number; grab: number };
  type State =
    | { kind: 'preview' }
    | { kind: 'list'; key: string; members: string }
    | {
        kind: 'gesture';
        operation: Operation;
        phase: 'pending' | 'dragging' | 'cancelled';
        pointerId: number;
        startX: number;
        at: number;
        scale: typeof positionOf;
      };
  let state: State = { kind: 'preview' };
  type Pointer =
    | { kind: 'away' }
    | { kind: 'trigger' | 'dismissed'; key: string }
    | { kind: 'panel'; key: string; at: MousePosition }
    | { kind: 'crossing-gap'; key: string; trigger: HTMLElement; owner: Element }
    | { kind: 'dismissed-panel'; key: string; at: MousePosition; owner: Element };
  type MousePosition = { clientX: number; clientY: number };
  let pointer: Pointer = { kind: 'away' };
  let focus: { kind: 'none' } | { kind: 'marker' | 'dismissed'; key: string } = { kind: 'none' };
  const pointing = (at: Pointer) =>
    at.kind !== 'away' && at.kind !== 'dismissed' && at.kind !== 'dismissed-panel';
  // Which of the two moved last, and so shows when both are on a marker.
  let lead: 'pointer' | 'focus' = 'pointer';
  const playerOfLayer = () => layer.closest('.rr-player') ?? layer;
  function keepHover(event: MouseEvent) {
    if (pointer.kind === 'dismissed-panel')
      return pointer.at.clientX === event.clientX && pointer.at.clientY === event.clientY;
    return pointer.kind === 'crossing-gap' && !!panelElement &&
      overHoverPanel(pointer.trigger, panelElement, event);
  }
  function followPointer(event: MouseEvent) {
    if (!keepHover(event)) point({ kind: 'away' });
  }
  function point(next: Pointer) {
    if ('owner' in pointer) {
      const { owner } = pointer;
      owner.ownerDocument.removeEventListener('mousemove', followPointer);
      if (blocksHover.get(owner) === keepHover) blocksHover.delete(owner);
    }
    pointer = next;
    if ('owner' in next) {
      blocksHover.set(next.owner, keepHover);
      next.owner.ownerDocument.addEventListener('mousemove', followPointer);
    }
  }
  onDestroy(() => point({ kind: 'away' }));

  // Regrouping invalidates an open list. Changing the edited range or its scale
  // invalidates a drag.
  function reconcile(
    currentGroups: typeof groups,
    currentSpans: typeof spans,
    currentMarkers: readonly DisplayTimelineMarker[],
    scale: typeof positionOf,
    canCreate: boolean,
    canAdjust: EditPermissions,
  ) {
    if (state.kind === 'list') {
      const current = targetOf(state.key, currentGroups, currentSpans);
      if (!current || membersOf(current.markers) !== state.members) state = { kind: 'preview' };
    } else if (state.kind === 'gesture' && state.phase !== 'cancelled') {
      const { operation } = state;
      // The marker must still be one a viewer can drag, with the extent the
      // gesture started from.
      const stale = operation.kind !== 'create' && !currentMarkers.some((marker) =>
        markerKey(marker) === markerKey(operation.marker) &&
        shapeOf(marker) === shapeOf(operation.marker) &&
        marker.timeOffset === operation.marker.timeOffset &&
        marker.endOffset === operation.marker.endOffset &&
        marker.movable !== false);
      const allowed = operation.kind === 'create' ? canCreate : allowsEdit(operation.marker, canAdjust);
      if (!allowed || scale !== state.scale || stale) state = { ...state, phase: 'cancelled' };
    }
    if (pointer.kind !== 'away' && !targetOf(pointer.key, currentGroups, currentSpans)) point({ kind: 'away' });
    if (focus.kind !== 'none' && !targetOf(focus.key, currentGroups, currentSpans)) focus = { kind: 'none' };
  }
  // Drawn in the same pass as reconcile, which may cancel the gesture.
  let drawn: Drawn = { kind: 'none' };
  $: {
    reconcile(groups, spans, markers, positionOf, creatable, adjustable);
    drawn = drawnBy(state, markers);
  }

  type Shown =
    | { kind: 'none' }
    | { kind: 'hover' | 'focus'; key: string }
    | { kind: 'list'; key: string };
  const shownBy = (current: State, at: Pointer, focused: typeof focus, last: typeof lead): Shown => {
    if (current.kind === 'list') return current;
    if (current.kind === 'gesture') return { kind: 'none' };
    if (focused.kind === 'marker' && (last === 'focus' || !pointing(at)))
      return { kind: 'focus', key: focused.key };
    return pointing(at) && at.kind !== 'away' ? { kind: 'hover', key: at.key } : { kind: 'none' };
  };
  $: shown = shownBy(state, pointer, focus, lead);
  export let coversCaptions = false;
  $: target = shown.kind === 'none' ? undefined : targetOf(shown.key, groups, spans);
  $: coversCaptions = shown.kind !== 'none' && !!target;

  import { allowsEdit, canRemove, canRename, type EditPermissions } from '../timeline-markers';
  // Hovering a stack shows that list; keyboard focus on a stack shows a
  // summary, and Enter opens the list.
  $: hovered = shown.kind === 'hover' && !!target;
  $: hoverList = hovered && !!target && target.markers.length > 1;

  function enter(key: string, event: MouseEvent) {
    if (pointer.kind !== 'crossing-gap' || pointer.key !== key) {
      if (blocksHover.get(playerOfLayer())?.(event)) return;
    }
    point({ kind: 'trigger', key });
    lead = 'pointer';
  }
  function leave(key: string, event: MouseEvent) {
    if (pointer.kind === 'away' || pointer.key !== key || !pointing(pointer)) return;
    if (hovered && panelElement) {
      const trigger = triggerOf(key);
      if (trigger && overHoverPanel(trigger, panelElement, event)) {
        point({ kind: 'crossing-gap', key, trigger, owner: playerOfLayer() });
        return;
      }
    }
    point({ kind: 'away' });
  }
  function focusMarker(key: string) {
    // Focus handed back to a dismissed marker keeps its preview closed.
    if (focus.kind === 'dismissed' && focus.key === key) return;
    focus = { kind: 'marker', key };
    lead = 'focus';
  }
  function blurMarker(event: FocusEvent, key: string) {
    if (fromReplay(event)) return;
    if (focus.kind !== 'none' && focus.key === key) focus = { kind: 'none' };
  }
  function clearPreviews() {
    if (pointer.kind === 'panel')
      point({ kind: 'dismissed-panel', key: pointer.key, at: pointer.at, owner: playerOfLayer() });
    else if (pointer.kind !== 'away' && pointing(pointer))
      point({ kind: 'dismissed', key: pointer.key });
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
    if (state.kind === 'gesture') return;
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
    else focusTrackOrTimeline();
  }
  // The list closes before the host hears of the pick, so whatever the host
  // does next sees a closed panel.
  function choose(marker: DisplayTimelineMarker) {
    if (state.kind === 'list') closeList();
    else clearPreviews();
    dispatch('select', marker);
  }
  // A panel being edited stays open until focus leaves the markers.
  function holdPanel() {
    if (state.kind === 'list' || shown.kind === 'none' || !target) return;
    point({ kind: 'away' });
    state = { kind: 'list', key: shown.key, members: membersOf(target.markers) };
  }
  // A hover preview can be open with focus elsewhere, so Escape must also reach it there.
  function onKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') closeList();
    else if (event.key === 'Delete' || event.key === 'Backspace') removeFocused(event);
    else if (event.key === 'F2') renameFocused(event);
    else scrollPreview(event);
  }
  // The one marker a key acts on: a focused marker, never a stack.
  function focusedMarker(event: KeyboardEvent) {
    if (!(event.target instanceof HTMLElement)) return undefined;
    const key = event.target.dataset.markerKey;
    return key && !event.target.hasAttribute('aria-haspopup')
      ? markers.find((item) => markerKey(item) === key)
      : undefined;
  }
  async function removeFocused(event: KeyboardEvent) {
    const marker = focusedMarker(event);
    if (!marker || !canRemove(marker, removable)) return;
    event.preventDefault();
    const element = event.target as HTMLElement;
    dispatch('remove', marker);
    await tick();
    restoreFocus({ key: markerKey(marker), element });
  }
  // F2 opens the focused marker's panel, whether or not its preview shows,
  // with its text in the field, as the Edit button does. The panel takes the
  // request as it renders.
  let requestEdit: { kind: 'none' } | { kind: 'requested'; key: string } = { kind: 'none' };
  async function renameFocused(event: KeyboardEvent) {
    const marker = focusedMarker(event);
    const key = marker && markerKey(marker);
    const found = key && targetOf(key, groups, spans);
    if (!marker || !key || !found || !canRename(marker, renamable)) return;
    event.preventDefault();
    point({ kind: 'away' });
    state = { kind: 'list', key, members: membersOf(found.markers) };
    requestEdit = { kind: 'requested', key };
    await tick();
    requestEdit = { kind: 'none' };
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
  const fromReplay = replayTookFocus();
  // A list closes when focus leaves it. Focus the replay takes leaves no
  // focusout to close on, so that list closes on the next press elsewhere.
  let listDismissal: { kind: 'focus-leaves' } | { kind: 'outside-press' } = {
    kind: 'focus-leaves',
  };
  function dismissList() {
    listDismissal = { kind: 'focus-leaves' };
    state = { kind: 'preview' };
    clearPreviews();
  }
  function onFocusout(event: FocusEvent) {
    if (state.kind !== 'list') return;
    if (fromReplay(event)) {
      listDismissal = { kind: 'outside-press' };
      return;
    }
    const next = event.relatedTarget;
    if (!(next instanceof Node && layer.contains(next))) dismissList();
  }
  // Set by presses on the layer. Inside a closed shadow root the document
  // cannot see where a press landed, so it checks this instead.
  let insidePress: Event | undefined;
  onMount(() => {
    const doc = layer.ownerDocument;
    const outside = (event: PointerEvent) => {
      if (
        state.kind === 'list' &&
        listDismissal.kind === 'outside-press' &&
        event !== insidePress
      )
        dismissList();
    };
    doc.addEventListener('pointerdown', outside);
    return () => doc.removeEventListener('pointerdown', outside);
  });

  // Capture on the stable layer so regrouping markers during a drag keeps pointer events
  // flowing.
  const MIN_DRAG_PX = 4;
  // Where the pointer is along the layer, in percent. A layer without a
  // width has no positions, so no gesture starts there.
  const percentAt = (clientX: number): { kind: 'no-layout' } | { kind: 'at'; percent: number } => {
    const bounds = layer.getBoundingClientRect();
    return bounds.width > 0
      ? { kind: 'at', percent: within(((clientX - bounds.left) / bounds.width) * 100) }
      : { kind: 'no-layout' };
  };
  function begin(operation: Operation, at: number, event: PointerEvent) {
    const allowed = operation.kind === 'create' ? creatable : canMove(operation.marker, adjustable);
    if (!allowed || event.button !== 0 || state.kind === 'gesture') return;
    event.preventDefault();
    // The press keeps focus where it was, so a text being edited in the
    // panel is kept by blurring its field before the panel closes.
    const focused = focusedElement();
    if (focused instanceof HTMLElement && panelElement?.contains(focused)) focused.blur();
    clearPreviews();
    state = {
      kind: 'gesture',
      operation,
      phase: 'pending',
      pointerId: event.pointerId,
      startX: event.clientX,
      at,
      scale: positionOf,
    };
    for (const type of GESTURE_EVENTS) layer.addEventListener(type, onGestureEvent);
    try {
      layer.setPointerCapture(event.pointerId);
    } catch {
      // Capture can fail if the pointer leaves before the gesture starts.
      const doc = layer.ownerDocument;
      doc.addEventListener('pointerup', cancelOutside);
      doc.addEventListener('pointercancel', cancelOutside);
    }
  }
  const GESTURE_EVENTS = ['pointermove', 'pointerup', 'pointercancel', 'lostpointercapture'] as const;
  function onGestureEvent(event: Event) {
    if (event.type === 'pointermove') follow(event as PointerEvent);
    else release(event as PointerEvent);
  }
  function cancelOutside(event: PointerEvent) {
    if (state.kind !== 'gesture' || event.pointerId !== state.pointerId) return;
    state = { kind: 'preview' };
    stopListening();
  }
  function stopListening() {
    const doc = layer?.ownerDocument;
    doc?.removeEventListener('pointerup', cancelOutside);
    doc?.removeEventListener('pointercancel', cancelOutside);
    for (const type of GESTURE_EVENTS) layer?.removeEventListener(type, onGestureEvent);
  }
  onDestroy(stopListening);
  // The browser's own tooltip on empty selection space says what a press
  // there does; markers in it clear it with an empty title.
  const CREATE_HINT = 'Click to mark, drag to select';
  let ghostAt: number | undefined;
  function followGhost(event: PointerEvent) {
    const at = percentAt(event.clientX);
    ghostAt = creatable && state.kind !== 'gesture' && event.pointerType !== 'touch' &&
      event.target === event.currentTarget && at.kind === 'at' ? at.percent : undefined;
  }
  const hideGhost = () => (ghostAt = undefined);
  $: if (!creatable) hideGhost();
  let draggedPoint: DisplayTimelineMarker | undefined;
  $: {
    const key = drawn.kind === 'adjust' ? drawn.key : undefined;
    draggedPoint = key === undefined ? undefined : markers.find((marker) =>
      marker.endOffset === undefined && markerKey(marker) === key,
    );
  }
  function startCreate(event: PointerEvent) {
    const at = percentAt(event.clientX);
    hideGhost();
    if (at.kind === 'at') begin({ kind: 'create', grab: at.percent }, at.percent, event);
  }
  function startAdjust(marker: DisplayTimelineMarker, part: MarkerEdge | 'bar', event: PointerEvent) {
    // Within the timeline, so a range the host set past the end resizes to
    // the part the recording covers.
    const start = within(positionOf(marker.timeOffset));
    const end = within(positionOf(marker.endOffset ?? marker.timeOffset));
    const at = percentAt(event.clientX);
    if (at.kind === 'no-layout') return;
    // The range keeps the row it was grabbed in until the drag ends.
    const row = rangeRows.get(marker)?.row ?? 0;
    begin(
      part === 'bar' ? { kind: 'move', marker, row, grab: at.percent }
      // Held where it was grabbed, so the end does not jump to the pointer.
      : { kind: 'resize', marker, row, fixed: part === 'start' ? end : start, offset: (part === 'start' ? start : end) - at.percent },
      at.percent,
      event,
    );
  }
  function follow(event: PointerEvent) {
    if (state.kind !== 'gesture' || event.pointerId !== state.pointerId) return;
    const moved = Math.abs(event.clientX - state.startX) >= MIN_DRAG_PX;
    const at = percentAt(event.clientX);
    // A new section is drawn in the first row, so bring it into view once
    // the press becomes a drag; a click leaves the rows where they are.
    if (state.phase === 'pending' && moved && state.operation.kind === 'create' && rowsElement) rowsElement.scrollTop = 0;
    state = {
      ...state,
      phase: state.phase === 'pending' && moved ? 'dragging' : state.phase,
      // A layer that lost its width keeps the last position.
      at: at.kind === 'at' ? at.percent : state.at,
    };
  }
  function release(event: PointerEvent) {
    if (state.kind !== 'gesture' || event.pointerId !== state.pointerId) return;
    follow(event);
    const done = state;
    state = { kind: 'preview' };
    stopListening();
    if (event.type !== 'pointerup' || done.kind !== 'gesture' || done.phase === 'cancelled') return;
    const { operation } = done;
    if (done.phase === 'pending') {
      if (operation.kind === 'create') dispatch('create', { timeOffset: timeOf(done.at) });
      // A press on the bar or an end that never drags selects the range. The
      // host may have changed its text since the press.
      else
        activate([markers.find((marker) => markerKey(marker) === markerKey(operation.marker)) ?? operation.marker]);
      return;
    }
    const [timeOffset, endOffset] = times(operation, done.at);
    if (operation.kind === 'create') dispatch('create', { timeOffset, endOffset });
    else {
      const marker = operation.marker;
      dispatch('change', { marker, change: {
        type: 'adjust', id: marker.id, timeOffset,
        ...(operation.kind === 'move' && marker.endOffset === undefined ? {} : { endOffset }),
      } });
    }
  }
  /** The moments a gesture covers, as [start, end] milliseconds. */
  function times(operation: Operation, at: number): [number, number] {
    if (operation.kind === 'move') {
      // The bar slides with the pointer and stays within the timeline. Where
      // the compressed timeline draws idle time narrower, its duration changes
      // with what it covers. A range the host set past the end moves as the
      // part the recording covers.
      const start = within(positionOf(operation.marker.timeOffset));
      const end = within(positionOf(operation.marker.endOffset ?? operation.marker.timeOffset));
      const shift = Math.max(-start, Math.min(100 - end, at - operation.grab));
      if (operation.marker.endOffset === undefined) {
        const time = timeOf(start + shift);
        return [time, time];
      }
      // At least a millisecond long, so rounding leaves a range.
      const from = Math.min(timeOf(start + shift), timeOf(100) - 1);
      return [from, Math.max(timeOf(end + shift), from + 1)];
    }
    const from = operation.kind === 'create' ? operation.grab : operation.fixed;
    const to = operation.kind === 'resize' ? within(at + operation.offset) : at;
    const [a, b] = from <= to ? [from, to] : [to, from];
    return [timeOf(a), timeOf(b)];
  }

  // Restore focus after a layout change moves or replaces the focused marker.
  // Preview updates also run during native Tab, when WebKit briefly reports body.
  let renderedGroups: typeof groups | undefined;
  let renderedRows: typeof rangeRows | undefined;
  let restoration: { kind: 'none' } | { kind: 'pending'; key: string; element: HTMLElement } = { kind: 'none' };
  beforeUpdate(() => {
    if (groups === renderedGroups && rangeRows === renderedRows) return;
    const element = focusedElement();
    // An update can run twice in one flush; the second must not forget
    // what the first saw.
    if (element instanceof HTMLElement && layer?.contains(element) && element.dataset.markerKey)
      restoration = { kind: 'pending', key: element.dataset.markerKey, element };
  });
  afterUpdate(() => {
    renderedGroups = groups;
    renderedRows = rangeRows;
    const was = restoration;
    restoration = { kind: 'none' };
    if (was.kind === 'pending') restoreFocus(was);
  });

  function restoreFocus(was: { key: string; element: HTMLElement }) {
    if (!layer) return;
    const now = focusedElement();
    if (now && now !== layer.ownerDocument.body) return;
    const next = layer.contains(was.element) ? was.element : triggerOf(was.key);
    if (next) next.focus();
    else focusTrackOrTimeline();
  }

  function focusTrackOrTimeline() {
    if (trackLabel !== undefined && creatable && rowsElement) rowsElement.focus();
    else dispatch('focus-timeline');
  }

  let restoreTabStops = () => {};
  function orderTab(event: Event) {
    // WebKit can use Option-Tab to include buttons in sequential focus.
    if (!(event instanceof KeyboardEvent) || event.key !== 'Tab' ||
      event.defaultPrevented || event.ctrlKey || event.metaKey || state.kind === 'list') return;
    restoreTabStops();
    const buttons = Array.from(layer.querySelectorAll<HTMLButtonElement>('button[data-marker-start]:not(:disabled)'));
    const ordered = [...buttons].sort((a, b) => Number(a.dataset.markerStart) - Number(b.dataset.markerStart));
    if (buttons.every((button, index) => button === ordered[index])) return;

    const path = event.composedPath();
    const index = ordered.findIndex((button) => path.includes(button));
    const next = index === -1 ? undefined : ordered[index + (event.shiftKey ? -1 : 1)];
    if (next) {
      event.preventDefault();
      next.focus();
      return;
    }

    // Let the browser cross the boundary while exposing only the correct endpoint.
    const endpoint = index === -1 ? ordered[event.shiftKey ? ordered.length - 1 : 0] : ordered[index];
    const skipped = buttons.filter((button) => button !== endpoint && !button.hasAttribute('tabindex'));
    for (const button of skipped) button.tabIndex = -1;
    const view = layer.ownerDocument.defaultView ?? window;
    const timer = view.setTimeout(() => restoreTabStops(), 0);
    restoreTabStops = () => {
      view.clearTimeout(timer);
      for (const button of skipped) button.removeAttribute('tabindex');
      restoreTabStops = () => {};
    };
  }

  onMount(() => {
    const root = layer.getRootNode();
    root.addEventListener('keydown', orderTab);
    return () => {
      root.removeEventListener('keydown', orderTab);
      restoreTabStops();
    };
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
  class:rr-timeline-markers--track={trackLabel !== undefined}
  data-gesture={state.kind === 'gesture' && state.phase !== 'cancelled' ? state.operation.kind : undefined}
  style:--rr-marker-rows={`${rowsDepth}px`}
  style:--rr-range-row={`${ROW_PX}px`}
  style:--rr-marker-lane={`${laneHeight}px`}
  style:--rr-chapter-titles={`${titlesHeight}px`}
  on:keydown={onKeydown}
  on:focusin={onFocusin}
  on:focusout={onFocusout}
  on:pointerdown|capture={(event) => (insidePress = event)}
>
  {#if creatable && trackLabel === undefined}
    <div
      class="rr-timeline-markers__lane"
      aria-hidden="true"
      title={CREATE_HINT}
      on:pointerdown={startCreate}
      on:pointermove={followGhost}
      on:pointerleave={hideGhost}
    />
  {/if}
  {#if rangeLine || trackLabel !== undefined}
    <!-- Named editable rows are keyboard targets for the M shortcut. -->
    <!-- svelte-ignore a11y-no-static-element-interactions a11y-no-noninteractive-tabindex -->
    <div
      bind:this={rowsElement}
      class="rr-timeline-markers__rows-content"
      class:rr-timeline-markers__rows-content--creatable={creatable}
      role={trackLabel === undefined ? undefined : 'group'}
      aria-label={trackLabel}
      tabindex={trackLabel !== undefined && creatable ? 0 : -1}
      title={creatable ? CREATE_HINT : undefined}
      on:pointerdown={(event) => { if (event.target === event.currentTarget) startCreate(event); }}
      on:pointermove={followGhost}
      on:pointerleave={hideGhost}
      on:scroll={(event) => (rowsScroll = event.currentTarget.scrollTop)}
    >
      <div class="rr-timeline-markers__rows-extent" aria-hidden="true" style:height={`${rowCount * ROW_PX}px`} />
      {#if creatable && state.kind !== 'gesture' && ghostAt !== undefined}
        <span class="rr-timeline-markers__ghost" style:left={`${ghostAt}%`} style:color={selectionColor} aria-hidden="true" />
      {/if}
      {#each groups as group, index (markerKey(group.markers[0]))}
        {#if placementOf(group.markers[0]) === 'ranges'}
          <PointMarker
            group={drawn.kind === 'adjust' && draggedPoint === group.markers[0] && drawn.positions[0] === drawn.positions[1]
              ? { ...group, position: drawn.positions[0] }
              : group}
            placement="ranges"
            hitWidth={hitWidths[index]}
            adjustable={group.markers.length === 1 && canMove(group.markers[0], adjustable)}
            on:grab={({ detail }) => startAdjust(group.markers[0], detail.part, detail.event)}
            removable={group.markers.length === 1 && canRemove(group.markers[0], removable)}
            renamable={group.markers.length === 1 && canRename(group.markers[0], renamable)}
            expanded={(state.kind === 'list' || hoverList) && target === group}
            {active}
            {defaultColor}
            on:click={() => activate(group.markers)}
            on:mouseenter={(event) => enter(markerKey(group.markers[0]), event)}
            on:mouseleave={(event) => leave(markerKey(group.markers[0]), event)}
            on:focus={() => focusMarker(markerKey(group.markers[0]))}
            on:blur={(event) => blurMarker(event, markerKey(group.markers[0]))}
          />
        {/if}
      {/each}
      {#each [...rangeRows] as [marker, layout] (markerKey(marker))}
        {@const adjusting = drawn.kind === 'adjust' && drawn.key === markerKey(marker) ? drawn : undefined}
        {@const bar = adjusting
          ? drawnSpan(adjusting.positions[0], adjusting.positions[1], track)
          : layout.bar}
        <RangeMarker
          {marker}
          start={bar.start}
          end={bar.end}
          pointSized={bar.pointSized}
          top={(adjusting?.row ?? layout.row) * ROW_PX + 2}
          movable={layout.movable}
          removable={canRemove(marker, removable)}
          renamable={canRename(marker, renamable)}
          {active}
          {defaultColor}
          on:click={() => activate([marker])}
          on:mouseenter={(event) => enter(markerKey(marker), event)}
          on:mouseleave={(event) => leave(markerKey(marker), event)}
          on:focus={() => focusMarker(markerKey(marker))}
          on:blur={(event) => blurMarker(event, markerKey(marker))}
          on:grab={({ detail }) => startAdjust(marker, detail.part, detail.event)}
        />
      {/each}
      {#if drawn.kind === 'create' || (drawn.kind === 'adjust' && draggedPoint && drawn.positions[1] > drawn.positions[0])}
        <div
          class="rr-timeline-markers__draft"
          style:top={`${(drawn.kind === 'adjust' ? drawn.row : 0) * ROW_PX + 2}px`}
          style:left={`${drawn.positions[0]}%`}
          style:width={`${drawn.positions[1] - drawn.positions[0]}%`}
          style:background={draggedPoint?.color ?? selectionColor}
        />
      {/if}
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
        removable={group.markers.length === 1 && canRemove(group.markers[0], removable)}
        renamable={group.markers.length === 1 && canRename(group.markers[0], renamable)}
        expanded={(state.kind === 'list' || hoverList) && target === group}
        {active}
        {defaultColor}
        on:click={() => activate(group.markers)}
        on:mouseenter={(event) => enter(markerKey(group.markers[0]), event)}
        on:mouseleave={(event) => leave(markerKey(group.markers[0]), event)}
        on:focus={() => focusMarker(markerKey(group.markers[0]))}
        on:blur={(event) => blurMarker(event, markerKey(group.markers[0]))}
      />
    {/if}
  {/each}
  {#if drawn.kind !== 'none'}
    {#each [0, 1] as end}
      <SeekPreview
        time={drawn.times[end]}
        position={drawn.positions[end] / 100}
        below={`var(--rr-marker-row-top) + ${(drawn.kind === 'adjust' ? drawn.row : 0) * ROW_PX + 9 - rowsScroll}px`}
      />
    {/each}
  {/if}
  {#if shown.kind !== 'none' && target}
    <MarkerPanel
      bind:element={panelElement}
      markers={target.markers}
      position={target.position}
      raised={shapeOf(target.markers[0]) === 'point' && placementOf(target.markers[0]) === 'above' ? 20 + titlesHeight : 0}
      presentation={shown.kind === 'list' || hoverList ? 'list' : shown.kind === 'hover' ? 'hovered-preview' : 'focused-preview'}
      {active}
      {defaultColor}
      {removable}
      {renamable}
      {requestEdit}
      on:edit={holdPanel}
      on:rename={({ detail }) => dispatch('change', { marker: detail.marker, change: { type: 'rename', id: detail.marker.id, text: detail.text } })}
      on:choose={({ detail }) => choose(detail)}
      on:remove={({ detail }) => dispatch('remove', detail)}
      on:mouseenter={(event) => {
        if (pointer.kind === 'away' || !pointing(pointer)) return;
        point({ kind: 'panel', key: pointer.key, at: { clientX: event.clientX, clientY: event.clientY } });
      }}
      on:mousemove={({ clientX, clientY }) => {
        if (pointer.kind !== 'panel') return;
        const { at } = pointer;
        at.clientX = clientX;
        at.clientY = clientY;
      }}
      on:mouseleave={(event) => pointer.kind !== 'away' && leave(pointer.key, event)}
    />
  {/if}
</div>

<style>
  .rr-timeline-markers {
    --rr-marker-track: 4px;
    --rr-marker-gap: 1px;
    --rr-marker-panel-gap: 12px;
    --rr-marker-row-top: 100% + var(--rr-marker-gap) + var(--rr-marker-lane);
    position: absolute;
    inset: 0;
    pointer-events: none;
  }
  .rr-timeline-markers :global(.rr-custom-event-container) { pointer-events: auto; }
  .rr-timeline-markers__rows-content {
    position: absolute;
    top: calc(var(--rr-marker-row-top));
    left: 0;
    right: 0;
    height: var(--rr-marker-rows);
    overflow-x: hidden;
    overflow-y: auto;
    overscroll-behavior: contain;
    /* A scrollbar would narrow the rows, and the bars would leave their times. */
    scrollbar-width: none;
    pointer-events: auto;
    cursor: crosshair;
    touch-action: pan-y;
  }
  .rr-timeline-markers.rr-timeline-markers--track {
    --rr-marker-row-top: 0px;
    position: relative;
  }
  .rr-timeline-markers--track .rr-timeline-markers__rows-content {
    position: relative;
    height: max(var(--rr-range-row), var(--rr-marker-rows));
    cursor: default;
  }
  .rr-timeline-markers--track .rr-timeline-markers__rows-content--creatable { cursor: crosshair; }
  .rr-timeline-markers--track .rr-timeline-markers__rows-content:focus-visible {
    outline: 2px solid var(--rr-focus, rgb(73, 80, 246));
    outline-offset: -2px;
  }
  /* Leave vertical touch drags available for page scrolling. */
  .rr-timeline-markers__lane {
    position: absolute;
    top: calc(100% + var(--rr-marker-gap));
    left: 0;
    right: 0;
    height: var(--rr-marker-lane);
    pointer-events: auto;
    cursor: crosshair;
    touch-action: pan-y;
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
  /* A faint tint shows that the selection lanes take a press, besides their tooltip. */
  .rr-timeline-markers__rows-content--creatable:hover {
    background: var(--rr-subtle, rgba(0, 0, 0, 0.05));
    border-radius: 3px;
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
  :global(.rr-player:has(.rr-timeline-markers[data-gesture='create']) *) { cursor: crosshair !important; }
  :global(.rr-player:has(.rr-timeline-markers[data-gesture='move']) *) { cursor: grabbing !important; }
  :global(.rr-player:has(.rr-timeline-markers[data-gesture='resize']) *) { cursor: ew-resize !important; }
  .rr-timeline-markers__ghost {
    position: absolute;
    top: 3px;
    width: 3px;
    height: 12px;
    margin-left: -1.5px;
    border-radius: 1.5px;
    outline: 1px solid color-mix(in srgb, currentColor 60%, transparent);
    background: color-mix(in srgb, currentColor 15%, transparent);
    pointer-events: none;
  }
  .rr-timeline-markers__draft {
    position: absolute;
    height: 14px;
    border-radius: 2px;
    box-shadow: 0 0 0 2px var(--rr-surface, #fff), 0 0 0 3px currentColor;
    pointer-events: none;
    z-index: 2;
  }
</style>
