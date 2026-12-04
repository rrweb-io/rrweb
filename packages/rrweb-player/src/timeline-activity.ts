import {
  EventType,
  IncrementalSource,
  MouseInteractions,
  NodeType,
} from '@rrweb/types';
import type { ActivityLayer } from './features';
import type { ReplayTimelineScale } from './timeline-scale';

export type ActivityEvent = {
  type: EventType;
  timestamp: number;
  data?: unknown;
};
/** What happened in one second of the recording. The four measures have
 * different units and are never added together. */
export type ActivityBucket = {
  /** Number of input events. Their values are never read. */
  inputs: number;
  /** Scroll distance in recorded pixels, summed over every scroller. */
  scroll: number;
  /** Pointer travel in recorded pixels: mouse moves, touch moves and drags. */
  mouse: number;
};
/** The time previewed on the timeline and the graph, and who chose it. */
export type TimelineInteraction =
  | { kind: 'none' }
  | { kind: 'pointer'; time: number }
  | { kind: 'keyboard'; time: number };
export type ActivityScale = ReplayTimelineScale;

/** Pointer samples further apart than this are separate movements; the
 * distance between them is not counted as travel. */
const POINTER_GAP_MS = 10_000;
const SAMPLE_INTERVALS = 600;
/** Clicks closer together than this fraction of the timeline's width share
 * one mark: about the width of a mark on a 1000 px timeline. */
const CLICK_MERGE_FRACTION = 0.008;
/** Half-width of the smoothing around each one-second bucket, in seconds. */
const BUCKET_RADIUS_S = 0.75;
/** Activity eases to zero over this fraction of the width beside an idle gap. */
const IDLE_EDGE_TAPER = 0.018;
const empty = (): ActivityBucket => ({
  inputs: 0,
  scroll: 0,
  mouse: 0,
});
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object';
const object = (value: unknown): Record<string, unknown> =>
  isObject(value) ? value : {};
const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

type Offset = { x: number; y: number };
/**
 * A serialized element's scroll offset. rrweb writes rr_scrollLeft and
 * rr_scrollTop only when they are not zero, so a missing one is zero. A
 * malformed one leaves the offset unknown.
 */
function recordedOffset(
  attributes: unknown,
): { kind: 'known'; offset: Offset } | { kind: 'unknown' } {
  if (attributes === undefined)
    return { kind: 'known', offset: { x: 0, y: 0 } };
  if (!isObject(attributes)) return { kind: 'unknown' };
  const read = (value: unknown): number | 'malformed' =>
    value === undefined ? 0 : finite(value) ? value : 'malformed';
  const x = read(attributes.rr_scrollLeft);
  const y = read(attributes.rr_scrollTop);
  return x === 'malformed' || y === 'malformed'
    ? { kind: 'unknown' }
    : { kind: 'known', offset: { x, y } };
}

function seedNestedScroll(
  root: Record<string, unknown>,
  scroll: Map<number, Offset>,
) {
  const seed = (id: number, attributes: unknown) => {
    const offset = recordedOffset(attributes);
    if (offset.kind === 'known') scroll.set(id, offset.offset);
    else scroll.delete(id);
  };
  const stack = [root];
  while (stack.length) {
    const node = stack.pop()!;
    if (finite(node.id) && node.type === NodeType.Element)
      seed(node.id, node.attributes);
    // Document nodes (type 0), such as an attached iframe's, scroll by their
    // own id from the offset recorded on their scrolling element (the root
    // element, or the body in quirks mode), or from zero. A snapshot's own
    // document keeps its initialOffset.
    if (finite(node.id) && node.type === 0 && !scroll.has(node.id)) {
      const elementChild = (parent: Record<string, unknown>, tag?: string) =>
        object(
          (Array.isArray(parent.childNodes) ? parent.childNodes : [])
            .map(object)
            .find(
              (child) =>
                child.type === NodeType.Element &&
                (tag === undefined || child.tagName === tag),
            ),
        );
      const root = elementChild(node);
      const scroller =
        node.compatMode === 'BackCompat' ? elementChild(root, 'body') : root;
      seed(node.id, scroller.attributes);
    }
    if (Array.isArray(node.childNodes))
      for (const child of node.childNodes) stack.push(object(child));
  }
}

/** Sparse, one-second buckets. Input text and checked values are never read. */
export function collectReplayActivity(
  events: readonly ActivityEvent[],
  duration: number,
) {
  const buckets = new Map<number, ActivityBucket>();
  const clicks: number[] = [];
  const navigations: number[] = [];
  const start = events[0]?.timestamp ?? 0;
  let href: string | undefined;
  // Scroll offsets by node id. A scroller with no entry has an unknown
  // offset, so its first scroll event measures no distance.
  const scroll = new Map<number, Offset>();
  // `order` is the index of the event a sample or break came from.
  const moves: Array<{ time: number; order: number; x: number; y: number }> =
    [];
  // Reset pointer travel at snapshots and touch boundaries to avoid drawing movement
  // between contacts.
  const breaks: Array<{
    time: number;
    order: number;
    end: boolean;
    kind: 'snapshot' | 'touch-start' | 'touch-end';
  }> = [];
  const inRange = (time: number) =>
    finite(time) && time >= 0 && time <= duration;
  function bucket(time: number) {
    const second = Math.floor(time / 1000);
    let value = buckets.get(second);
    if (!value) {
      value = empty();
      buckets.set(second, value);
    }
    return value;
  }
  for (let order = 0; order < events.length; order++) {
    const event = events[order];
    const time = event.timestamp - start;
    if (event.type === EventType.Meta) {
      const next = object(event.data).href;
      if (typeof next === 'string') {
        if (href !== undefined && href !== next) navigations.push(time);
        href = next;
      }
      continue;
    }
    const data = object(event.data);
    if (event.type === EventType.FullSnapshot) {
      breaks.push({
        time,
        order,
        end: false,
        kind: 'snapshot',
      });
      scroll.clear();
      const node = object(data.node),
        offset = object(data.initialOffset);
      if (finite(node.id) && finite(offset.left) && finite(offset.top))
        scroll.set(node.id, { x: offset.left, y: offset.top });
      seedNestedScroll(node, scroll);
    }
    if (event.type !== EventType.IncrementalSnapshot) continue;
    if (
      data.source === IncrementalSource.MouseInteraction &&
      data.type === MouseInteractions.Click
    )
      clicks.push(time);
    if (
      data.source === IncrementalSource.MouseInteraction &&
      (data.type === MouseInteractions.TouchStart ||
        data.type === MouseInteractions.TouchEnd ||
        data.type === MouseInteractions.TouchCancel)
    ) {
      breaks.push({
        time,
        order,
        end: data.type !== MouseInteractions.TouchStart,
        kind:
          data.type === MouseInteractions.TouchStart
            ? 'touch-start'
            : 'touch-end',
      });
      if (
        data.type === MouseInteractions.TouchStart &&
        finite(data.x) &&
        finite(data.y)
      )
        moves.push({ time, order, x: data.x, y: data.y });
    }
    if (data.source === IncrementalSource.Mutation && Array.isArray(data.adds))
      for (const add of data.adds)
        seedNestedScroll(object(object(add).node), scroll);
    if (
      data.source === IncrementalSource.MouseMove ||
      data.source === IncrementalSource.TouchMove ||
      data.source === IncrementalSource.Drag
    ) {
      if (!Array.isArray(data.positions)) continue;
      for (const raw of data.positions) {
        const point = object(raw);
        if (finite(point.x) && finite(point.y) && finite(point.timeOffset))
          moves.push({
            time: time + point.timeOffset,
            order,
            x: point.x,
            y: point.y,
          });
      }
      continue;
    }
    if (!inRange(time)) continue;
    if (data.source === IncrementalSource.Input) bucket(time).inputs++;
    if (
      data.source === IncrementalSource.Scroll &&
      finite(data.id) &&
      finite(data.x) &&
      finite(data.y)
    ) {
      const previous = scroll.get(data.id);
      if (previous) {
        const distance = Math.hypot(data.x - previous.x, data.y - previous.y);
        if (finite(distance) && distance > 0) bucket(time).scroll += distance;
      }
      scroll.set(data.id, { x: data.x, y: data.y });
    }
  }
  moves.sort((a, b) => a.time - b.time || a.order - b.order);
  breaks.sort((a, b) => a.time - b.time || a.order - b.order);
  // At equal timestamps, an end follows its samples. A start or snapshot precedes samples
  // recorded after that boundary.
  let passed = 0;
  const gestureOf = (point: (typeof moves)[number]) => {
    while (passed < breaks.length && breaks[passed].time < point.time) passed++;
    let gesture = passed;
    for (
      let index = passed;
      index < breaks.length &&
      breaks[index].time === point.time &&
      breaks[index].order <= point.order;
      index++
    )
      if (!breaks[index].end) gesture = index + 1;
    return gesture;
  };
  let pointer:
    | { kind: 'unseeded' }
    | {
        kind: 'tracking';
        gesture: number;
        time: number;
        x: number;
        y: number;
      } = { kind: 'unseeded' };
  for (const point of moves) {
    if (!inRange(point.time)) continue;
    const gesture = gestureOf(point);
    // A finger stays down until its touch ends, however long it rests;
    // other samples join only when close enough in time to be one movement.
    const touching = gesture > 0 && breaks[gesture - 1].kind === 'touch-start';
    if (
      pointer.kind === 'tracking' &&
      pointer.gesture === gesture &&
      (touching || point.time - pointer.time <= POINTER_GAP_MS)
    ) {
      const distance = Math.hypot(point.x - pointer.x, point.y - pointer.y);
      if (finite(distance) && distance > 0)
        bucket(point.time).mouse += distance;
    }
    pointer = { kind: 'tracking', gesture, ...point };
  }
  return { buckets, clicks, navigations };
}

/** Order the bands from the bottom. Clicks have timestamps and use separate marks. */
export const ACTIVITY_LAYERS = ['mouse', 'scroll', 'inputs'] as const;

/** Merge clicks whose marks would overlap at the current track width. */
export function clickMarks(
  clickTimes: readonly number[],
  scale: ActivityScale,
) {
  const positions = clickTimes
    .filter((time) => finite(time) && time >= 0 && time <= scale.total)
    .map(scale.timeToPosition)
    .sort((a, b) => a - b);
  const marks: { from: number; to: number; count: number }[] = [];
  for (const position of positions) {
    const last = marks[marks.length - 1];
    if (last && position - last.to < CLICK_MERGE_FRACTION) {
      last.to = position;
      last.count++;
    } else marks.push({ from: position, to: position, count: 1 });
  }
  return marks;
}

function lowerBound<T>(items: readonly T[], past: (item: T) => boolean) {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (past(items[middle])) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * Each layer uses its own peak. Compare heights within a layer over time. Extra samples
 * preserve the edges of idle gaps.
 */
export function activitySamples(
  buckets: Map<number, ActivityBucket>,
  scale: ActivityScale,
) {
  const positions = Array.from(
    { length: SAMPLE_INTERVALS + 1 },
    (_, index) => index / SAMPLE_INTERVALS,
  );
  // When a display interval spans several seconds, collect every occupied
  // bucket in it. Sampling only at the grid point loses isolated bursts.
  const coarse = new Map<
    number,
    Map<number, { position: number; values: ActivityBucket }>
  >();
  const ordered = [...buckets.entries()].sort(([a], [b]) => a - b);
  const beforeSpanEnd = (time: number, end: number) =>
    time < end || (time === end && end === scale.total);
  // A bucket that reaches into active time belongs there; drawing it in the
  // neighbouring idle span too would show activity before it happened.
  const activeSpans = scale.spans.filter((span) => !span.idle);
  const touchesActive = (second: number) => {
    const start = second * 1000;
    const i = lowerBound(activeSpans, (span) => span.end <= start);
    return i < activeSpans.length && activeSpans[i].start < start + 1000;
  };
  const coarseSpan = (span: (typeof scale.spans)[number]) =>
    span.end - span.start > (span.right - span.left) * SAMPLE_INTERVALS * 1000;
  let first = 0;
  for (const span of scale.spans) {
    // Idle spans can still hold activity at their edges, such as the
    // interaction that starts a trailing gap.
    if (!coarseSpan(span)) continue;
    while (
      first < ordered.length &&
      (ordered[first][0] + 1) * 1000 <= span.start
    )
      first++;
    for (
      let i = first;
      i < ordered.length && beforeSpanEnd(ordered[i][0] * 1000, span.end);
      i++
    ) {
      const [second, bucket] = ordered[i];
      if (span.idle && touchesActive(second)) continue;
      const start = Math.max(span.start, second * 1000);
      const end = Math.min(span.end, (second + 1) * 1000);
      const position = scale.timeToPosition((start + end) / 2);
      const index = Math.round(position * SAMPLE_INTERVALS);
      const bins =
        coarse.get(index) ??
        new Map<number, { position: number; values: ActivityBucket }>();
      const bin = bins.get(span.start) ?? { position, values: empty() };
      // Counts and distances belong to discrete events. Keep their full value
      // when the bucket overlaps only the edge of an active span.
      for (const key of ACTIVITY_LAYERS) bin.values[key] += bucket[key];
      bins.set(span.start, bin);
      coarse.set(index, bins);
    }
  }
  function smoothedSample(position: number) {
    const time = scale.positionToTime(position);
    const span =
      scale.spans[
        lowerBound(scale.spans, (part) => !beforeSpanEnd(time, part.end))
      ];
    const values = empty();
    if (span) {
      const second = Math.floor(time / 1000);
      const radius = BUCKET_RADIUS_S;
      for (let offset = -1; offset <= 1; offset++) {
        const at = (second + offset) * 1000;
        if (at + 1000 <= span.start || !beforeSpanEnd(at, span.end)) continue;
        const bucket = buckets.get(second + offset);
        if (!bucket || (span.idle && touchesActive(second + offset))) continue;
        // A continuous kernel around each bucket's centre avoids stair steps
        // at second boundaries. The buckets themselves are left unchanged.
        const distance = Math.abs((time - at - 500) / 1000);
        if (distance >= radius) continue;
        const weight =
          (1 + Math.cos((Math.PI * distance) / radius)) / (2 * radius);
        for (const key of ACTIVITY_LAYERS) values[key] += bucket[key] * weight;
      }
      // Ease to the baseline on the active side of an idle boundary. Use
      // display distance so compressed gaps don't turn this into a cliff.
      if (span.idle) return { position, time, values };
      const width = Math.min(IDLE_EDGE_TAPER, (span.right - span.left) / 3);
      const edge = Math.min(
        1,
        span.start > 0 ? (position - span.left) / width : 1,
        span.end < scale.total ? (span.right - position) / width : 1,
      );
      const taper = edge * edge * (3 - 2 * edge);
      for (const key of ACTIVITY_LAYERS) values[key] *= taper;
    }
    return { position, time, values };
  }
  const grid = positions.flatMap((position, index) => {
    const bins = coarse.get(index);
    if (bins)
      return Array.from(bins.values(), (bin) => ({
        position: bin.position,
        time: scale.positionToTime(bin.position),
        values: bin.values,
      }));
    return smoothedSample(position);
  });
  // Grid samples are ordered. Search the grid rather than walking all
  // previously added anchors for each span.
  const samples = [...grid];
  for (const span of activeSpans) {
    const firstInSpan = grid[lowerBound(grid, (s) => s.position <= span.left)];
    let middle: number | undefined;
    // A narrow active span may miss every grid point.
    if (!firstInSpan || firstInSpan.position >= span.right) {
      const values = empty();
      const firstSecond = Math.floor(span.start / 1000);
      const last = Math.max(span.start, span.end - 1);
      for (
        let i = lowerBound(ordered, ([second]) => second < firstSecond);
        i < ordered.length && ordered[i][0] * 1000 <= last;
        i++
      ) {
        const bucket = ordered[i][1];
        for (const key of ACTIVITY_LAYERS) values[key] += bucket[key];
      }
      const position = (span.left + span.right) / 2;
      middle = scale.positionToTime(position);
      samples.push({ position, time: middle, values });
    }

    // An idle edge can cut a bucket that falls between grid points.
    if (coarseSpan(span)) continue;
    const edges = new Set<number>();
    if (span.start > 0) edges.add(Math.floor(span.start / 1000));
    if (span.end < scale.total) edges.add(Math.ceil(span.end / 1000) - 1);
    for (const second of edges) {
      if (!buckets.has(second)) continue;
      const start = Math.max(span.start, second * 1000);
      const end = Math.min(span.end, (second + 1) * 1000);
      if (middle !== undefined && middle > start && middle < end) continue;
      const first = grid[lowerBound(grid, (s) => s.time <= start)];
      if (first && first.time < end) continue;
      samples.push(smoothedSample(scale.timeToPosition((start + end) / 2)));
    }
  }
  // Baseline anchors keep the graph out of idle gaps narrower than one grid
  // interval, including when activity on either side shares a grid point.
  for (const span of scale.spans) {
    if (!span.idle) continue;
    for (const time of [span.start, span.end])
      samples.push({
        position: scale.timeToPosition(time),
        time,
        values: empty(),
      });
  }
  samples.sort((a, b) => a.position - b.position);
  const maxima = empty();
  for (const sample of samples)
    for (const key of ACTIVITY_LAYERS)
      maxima[key] = Math.max(maxima[key], sample.values[key]);
  return samples.map(({ position, time, values }) => ({
    position,
    time,
    layers: ACTIVITY_LAYERS.map((key) =>
      maxima[key] ? values[key] / maxima[key] / ACTIVITY_LAYERS.length : 0,
    ),
  }));
}

export const plotReplayActivity = (
  data: {
    buckets: ReturnType<typeof collectReplayActivity>['buckets'];
    clicks: readonly number[];
    navigations: readonly number[];
  },
  scale: ReplayTimelineScale,
) => ({
  marks: clickMarks(data.clicks, scale),
  navigationMarks: clickMarks(data.navigations, scale),
  samples: activitySamples(data.buckets, scale),
});

export type ActivityPlot = ReturnType<typeof plotReplayActivity>;
export const hasReplayActivity = (
  { marks, navigationMarks, samples }: ActivityPlot,
  shown: (layer: ActivityLayer) => boolean,
) =>
  (shown('clicks') && marks.length > 0) ||
  (shown('navigation') && navigationMarks.length > 0) ||
  ACTIVITY_LAYERS.some(
    (layer, index) =>
      shown(layer) && samples.some((sample) => sample.layers[index] > 0),
  );

export function activityEntries(
  plot: ActivityPlot,
  timeScale: ReplayTimelineScale,
  shown: Readonly<Record<ActivityLayer, boolean>>,
) {
  const entries: { time: number; text: string }[] = [];
  if (shown.clicks) {
    for (const mark of plot.marks)
      entries.push({
        time: timeScale.positionToTime(mark.from),
        text: mark.count === 1 ? 'Click' : `${mark.count} clicks`,
      });
  }
  if (shown.navigation) {
    for (const mark of plot.navigationMarks)
      entries.push({
        time: timeScale.positionToTime(mark.from),
        text: mark.count === 1 ? 'Page change' : `${mark.count} page changes`,
      });
  }
  const descriptions = {
    mouse: 'Pointer activity',
    scroll: 'Scroll activity',
    inputs: 'Input activity',
  };
  for (const [index, layer] of ACTIVITY_LAYERS.entries()) {
    if (!shown[layer]) continue;
    const peaks = new Map<number, { time: number; height: number }>();
    for (const sample of plot.samples) {
      const height = sample.layers[index];
      if (height <= 0) continue;
      const bucket = Math.floor(sample.position * 48);
      if (height > (peaks.get(bucket)?.height ?? 0))
        peaks.set(bucket, {
          time: timeScale.positionToTime(sample.position),
          height,
        });
    }
    for (const { time } of peaks.values())
      entries.push({ time, text: descriptions[layer] });
  }
  return entries;
}
