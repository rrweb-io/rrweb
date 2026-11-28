import { MouseInteractions } from '@rrweb/types';
import { describe, expect, it } from 'vitest';
import { EventType, IncrementalSource } from '@rrweb/types';
import type { eventWithTime } from '@rrweb/types';
import { createTimelineIndex } from '../src/timeline-index';
import { getActiveCaption } from '../src/annotations';

const caption = (timestamp: number, text: string): eventWithTime => ({
  type: EventType.Annotation,
  timestamp,
  data: { type: 'caption', text },
});

describe('timeline indexing cost and ordering', () => {
  it('does not revisit 50,000 existing events when appending a batch', () => {
    let reads = 0;
    const events: eventWithTime[] = Array.from(
      { length: 50000 },
      (_, timestamp) => ({
        get type() {
          reads++;
          return EventType.Load;
        },
        timestamp,
        data: {},
      }),
    );
    const update = createTimelineIndex();
    update(events, 10000);
    reads = 0;
    events.push(caption(60000, 'New caption'));
    update(events, 10000);
    update(events, 10000);
    expect(reads).toBe(0);
  });

  it('preserves captions and inactivity gaps after appends and late insertions', () => {
    const update = createTimelineIndex();
    const events: eventWithTime[] = [caption(1000, 'First')];
    update(events, 1000);
    events.push(caption(3000, 'Second'), caption(3000, 'Last'));
    events.push({
      type: EventType.IncrementalSnapshot,
      timestamp: 6000,
      data: {
        source: IncrementalSource.Input,
        id: 1,
        text: '',
        isChecked: false,
      },
    });
    let index = update(events, 1000);
    expect(index.captions).toEqual([
      { start: 0, action: 'set', text: 'First' },
      { start: 2000, action: 'set', text: 'Second' },
      { start: 2000, action: 'set', text: 'Last' },
    ]);
    expect(index.periods).toEqual([[1000, 6000]]);
    events.splice(0, 0, caption(0, 'Earlier'));
    index = update(events, 1000);
    expect(index.captions).toEqual([
      { start: 0, action: 'set', text: 'Earlier' },
      { start: 1000, action: 'set', text: 'First' },
      { start: 3000, action: 'set', text: 'Second' },
      { start: 3000, action: 'set', text: 'Last' },
    ]);
    expect(index.periods).toEqual([[0, 6000]]);
    expect(getActiveCaption(index.captions, 3000)?.text).toBe('Last');
  });

  it('uses logarithmic caption lookup even near the beginning', () => {
    let reads = 0;
    const captions = Array.from({ length: 100000 }, (_, start) => ({
      get start() {
        reads++;
        return start;
      },
      action: 'set' as const,
      text: String(start),
    }));
    expect(getActiveCaption(captions, 1)?.text).toBe('1');
    expect(reads).toBeLessThan(20);
  });
});

it('gives each repeated recorded occurrence a stable unique ID across appends and rebuilds', () => {
  const update = createTimelineIndex();
  const marker: eventWithTime = {
    type: EventType.Annotation,
    timestamp: 1000,
    data: { type: 'timelineMarker', text: 'Repeated' },
  };
  const events = [marker, marker];
  const firstIds = update(events, 1000).markers.map(({ id }) => id);
  expect(new Set(firstIds).size).toBe(2);
  events.push(marker);
  const appendedIds = update(events, 1000).markers.map(({ id }) => id);
  expect(new Set(appendedIds).size).toBe(3);
  expect(appendedIds.slice(0, 2)).toEqual(firstIds);
  events.unshift(caption(0, 'Earlier'));
  expect(update(events, 1000).markers.map(({ id }) => id)).toEqual(appendedIds);
  expect(update(events, 2000).markers.map(({ id }) => id)).toEqual(appendedIds);
  expect(events.filter((event) => event === marker)).toHaveLength(3);
});

it('compresses only the time before the first mouse sample', () => {
  const events: eventWithTime[] = [
    {
      timestamp: 1000,
      type: EventType.IncrementalSnapshot,
      data: {
        source: IncrementalSource.MouseInteraction,
        type: MouseInteractions.Click,
        id: 1,
        x: 0,
        y: 0,
      },
    },
    {
      timestamp: 11300,
      type: EventType.IncrementalSnapshot,
      data: {
        source: IncrementalSource.MouseMove,
        positions: [
          { id: 1, x: 0, y: 0, timeOffset: -500 },
          { id: 1, x: 1, y: 1, timeOffset: 0 },
        ],
      },
    },
  ];
  const index = createTimelineIndex();
  expect(index(events, 10000, true).periods).toEqual([]);
  expect(index(events, 10000, false).periods).toEqual([[1000, 11300]]);
});
