import { EventType, IncrementalSource } from '@rrweb/types';
import type { eventWithTime } from '@rrweb/types';
import { parseAnnotation } from './annotations';
import type { Caption } from './annotations';
import { isUserInteraction } from './utils';

export type LastInteraction =
  | { kind: 'none' }
  | { kind: 'at'; timestamp: number };

/** Where the current stretch of inactivity begins: the last interaction, or
 * the recording's start before any interaction. */
export function activeSince(index: {
  start: number;
  lastInteraction: LastInteraction;
}) {
  return index.lastInteraction.kind === 'at'
    ? index.lastInteraction.timestamp
    : index.start;
}

export type RecordedMarker =
  | { kind: 'annotation'; id: string; timestamp: number; text: string }
  | { kind: 'custom-event'; id: string; timestamp: number; tag: string };

/** Consume appended events once. Late insertions rebuild to preserve replay order. */
export function createTimelineIndex() {
  let count = 0;
  const markerIds = new WeakMap<eventWithTime, string>();
  let nextMarkerId = 0;
  let markerOccurrences = new WeakMap<eventWithTime, number>();
  function markerId(event: eventWithTime) {
    let id = markerIds.get(event);
    if (id === undefined) {
      id = String(nextMarkerId++);
      markerIds.set(event, id);
    }
    // Re-adding the same event object is legal. Keep each occurrence distinct,
    // and reproduce the same suffixes when the timeline index is rebuilt.
    const occurrence = markerOccurrences.get(event) ?? 0;
    markerOccurrences.set(event, occurrence + 1);
    return `${id}:${occurrence}`;
  }
  let lastEvent: eventWithTime | undefined;
  let threshold: number | undefined;
  let sampled = false;
  let state = empty();

  function empty(): {
    start: number;
    end: number;
    captions: Caption[];
    markers: RecordedMarker[];
    periods: [number, number][];
    hasCaptions: boolean;
    lastInteraction: LastInteraction;
  } {
    return {
      start: 0,
      end: 0,
      captions: [],
      markers: [],
      periods: [],
      hasCaptions: false,
      lastInteraction: { kind: 'none' },
    };
  }

  return (
    events: readonly eventWithTime[],
    inactiveThreshold: number,
    useSamples = false,
  ) => {
    if (
      sampled !== useSamples ||
      threshold !== inactiveThreshold ||
      events.length < count ||
      // A repeated tail object makes a late insertion at the boundary ambiguous. Rebuild
      // the index in that case.
      (events.length > count &&
        lastEvent !== undefined &&
        (markerOccurrences.get(lastEvent) ?? 0) > 1) ||
      (count > 0 && events[count - 1] !== lastEvent)
    ) {
      count = 0;
      markerOccurrences = new WeakMap();
      state = empty();
    }
    threshold = inactiveThreshold;
    sampled = useSamples;
    if (!count) state.start = events[0]?.timestamp ?? 0;
    for (; count < events.length; count++) {
      const event = events[count];
      if (event.type === EventType.Annotation) {
        const annotation = parseAnnotation(event.data);
        if (annotation?.type === 'caption') {
          const start = event.timestamp - state.start;
          state.captions.push(
            annotation.text
              ? { start, action: 'set', text: annotation.text }
              : { start, action: 'clear' },
          );
          if (annotation.text) state.hasCaptions = true;
        } else if (annotation?.type === 'timelineMarker') {
          state.markers.push({
            kind: 'annotation',
            id: markerId(event),
            timestamp: event.timestamp,
            text: annotation.text,
          });
        }
      } else if (event.type === EventType.Custom) {
        state.markers.push({
          kind: 'custom-event',
          id: markerId(event),
          timestamp: event.timestamp,
          tag: event.data.tag,
        });
      }
      if (isUserInteraction(event)) {
        const since = activeSince(state);
        let first = event.timestamp;
        if (
          useSamples &&
          event.type === EventType.IncrementalSnapshot &&
          event.data.source === IncrementalSource.MouseMove &&
          event.data.positions.length
        ) {
          first += event.data.positions[0].timeOffset;
          // A batch can overlap gaps already indexed by envelope timestamp.
          while (state.periods.length) {
            const previous = state.periods[state.periods.length - 1];
            if (previous[1] <= first) break;
            if (first - previous[0] > inactiveThreshold) {
              previous[1] = first;
              break;
            }
            state.periods.pop();
          }
        }
        if (first - since > inactiveThreshold) {
          state.periods.push([since, first]);
        }
        state.lastInteraction = { kind: 'at', timestamp: event.timestamp };
      }
    }
    lastEvent = events[count - 1];
    state.end = lastEvent?.timestamp ?? state.start;
    return state;
  };
}
