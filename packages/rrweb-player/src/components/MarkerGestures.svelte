<script context="module" lang="ts">
  import type { DisplayTimelineMarker } from '../timeline-markers';
  type Operation =
    | { kind: 'create'; grab: number }
    | { kind: 'resize'; marker: DisplayTimelineMarker; row: number; fixed: number; offset: number }
    | { kind: 'move'; marker: DisplayTimelineMarker; row: number; grab: number };
  /** The marker layer's state, with a viewer's drag as one of its kinds. */
  export type MarkerLayerState =
    | { kind: 'preview' }
    | { kind: 'list'; key: string; members: string }
    | {
        kind: 'gesture';
        operation: Operation;
        phase: 'pending' | 'dragging' | 'cancelled';
        pointerId: number;
        startX: number;
        at: number;
        scale: (timeOffset: number) => number;
      };
  // What a drag draws, once a press becomes one, so a click never changes
  // the layout: a new section's bar in the first row, over the others, or
  // the moved or resized range's own bar following the pointer in its row. Guide lines
  // run from each end of the bar up through the track, with the moment each
  // stands for, so the ends line up exactly.
  export type Drawn =
    | { kind: 'none' }
    | { kind: 'create'; positions: number[]; times: [number, number] }
    | { kind: 'adjust'; key: string; row: number; positions: number[]; times: [number, number] };
</script>

<script lang="ts">
  // Viewers create, move and resize markers on the marker layer by dragging.
  import { createEventDispatcher, onDestroy } from 'svelte';
  import { allowsEdit, canMove, markerKey, shapeOf, type EditPermissions } from '../timeline-markers';
  import type { MarkerEdge } from './MarkerHandles.svelte';
  import type { TimelineMarkerChange, TimelineSelection } from '../types';

  export let state: MarkerLayerState;
  export let drawn: Drawn = { kind: 'none' };
  export let layer: HTMLDivElement;
  export let rowsElement: HTMLDivElement | undefined;
  export let panelElement: HTMLDivElement | undefined;
  export let focusedElement: () => Element | null | undefined;
  export let markers: readonly DisplayTimelineMarker[];
  export let positionOf: (timeOffset: number) => number;
  export let timeOf: (percent: number) => number;
  export let creatable: boolean;
  export let adjustable: EditPermissions;
  /** The row a range keeps while it is dragged. */
  export let rowOf: (marker: DisplayTimelineMarker) => number;

  const dispatch = createEventDispatcher<{
    change: { marker: DisplayTimelineMarker; change: TimelineMarkerChange };
    create: TimelineSelection;
    activate: readonly DisplayTimelineMarker[];
    'clear-previews': void;
  }>();
  const within = (percent: number) => Math.max(0, Math.min(100, percent));

  // Changing the edited range or its scale cancels a drag. Drawn in the same
  // pass, after a cancel.
  $: {
    cancelIfStale(markers, positionOf, creatable, adjustable);
    drawn = drawnBy(state, markers);
  }
  function cancelIfStale(
    currentMarkers: readonly DisplayTimelineMarker[],
    scale: typeof positionOf,
    canCreate: boolean,
    canAdjust: EditPermissions,
  ) {
    if (state.kind !== 'gesture' || state.phase === 'cancelled') return;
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
  function drawnBy(current: MarkerLayerState, list: readonly DisplayTimelineMarker[]): Drawn {
    if (current.kind !== 'gesture' || current.phase !== 'dragging') return { kind: 'none' };
    const moments = times(current.operation, current.at);
    const positions = moments.map(positionOf);
    if (current.operation.kind === 'create') return { kind: 'create', positions, times: moments };
    const key = markerKey(current.operation.marker);
    return list.some((marker) => markerKey(marker) === key)
      ? { kind: 'adjust', key, row: current.operation.row, positions, times: moments }
      : { kind: 'none' };
  }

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
    dispatch('clear-previews');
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
  export let ghostAt: number | undefined = undefined;
  export function followGhost(event: PointerEvent) {
    const at = percentAt(event.clientX);
    ghostAt = creatable && state.kind !== 'gesture' && event.pointerType !== 'touch' &&
      event.target === event.currentTarget && at.kind === 'at' ? at.percent : undefined;
  }
  export function hideGhost() {
    ghostAt = undefined;
  }
  $: if (!creatable) hideGhost();
  export function startCreate(event: PointerEvent) {
    const at = percentAt(event.clientX);
    hideGhost();
    if (at.kind === 'at') begin({ kind: 'create', grab: at.percent }, at.percent, event);
  }
  export function startAdjust(marker: DisplayTimelineMarker, part: MarkerEdge | 'bar', event: PointerEvent) {
    // Within the timeline, so a range the host set past the end resizes to
    // the part the recording covers.
    const start = within(positionOf(marker.timeOffset));
    const end = within(positionOf(marker.endOffset ?? marker.timeOffset));
    const at = percentAt(event.clientX);
    if (at.kind === 'no-layout') return;
    // The range keeps the row it was grabbed in until the drag ends.
    const row = rowOf(marker);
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
        dispatch('activate', [markers.find((marker) => markerKey(marker) === markerKey(operation.marker)) ?? operation.marker]);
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
</script>
