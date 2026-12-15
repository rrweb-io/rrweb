import { describe, expect, it } from 'vitest';
import {
  copyTimelineMarkers,
  groupTimelineMarkers,
  markerKey,
} from '../src/timeline-markers';
import type { DisplayTimelineMarker } from '../src/timeline-markers';
const marker = (
  id: string,
  timeOffset: number,
  source: 'recorded' | 'external' = 'external',
): DisplayTimelineMarker => ({ id, timeOffset, text: id, source });
/** The linear timeline's mapping from a time offset to percent. */
const linear = (totalTime: number) => (timeOffset: number) =>
  totalTime > 0 ? (timeOffset / totalTime) * 100 : 0;
describe('timeline marker layout', () => {
  it('groups within 9 pixels of the first point without chaining the whole recording', () => {
    const points = [
      marker('c', 170),
      marker('b', 80),
      marker('a', 0),
      marker('d', 180),
    ];
    expect(
      groupTimelineMarkers(points, linear(1000), {
        kind: 'measured',
        pixels: 100,
      }).map((g) => g.markers.map((m) => m.id)),
    ).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
    expect(points.map((m) => m.id)).toEqual(['c', 'b', 'a', 'd']);
    expect(
      groupTimelineMarkers(points, linear(1000), {
        kind: 'measured',
        pixels: 1000,
      }),
    ).toHaveLength(4);
  });
  it('scopes identities and handles equal times, zero duration and out-of-range offsets', () => {
    expect(markerKey(marker('same', 0))).not.toBe(
      markerKey(marker('same', 0, 'recorded')),
    );
    const points = [
      marker('same', 500, 'recorded'),
      marker('same', 500),
      marker('end', 2000),
    ];
    expect(
      groupTimelineMarkers(points, linear(1000), {
        kind: 'measured',
        pixels: 100,
      }).map((g) => g.position),
    ).toEqual([50, 100]);
    expect(
      groupTimelineMarkers(points, linear(0), {
        kind: 'measured',
        pixels: 100,
      }).map((g) => g.position),
    ).toEqual([0]);
  });
  it('places and groups markers where the timeline draws their time', () => {
    // A compressed timeline squeezes 100-900 ms into 10-20%.
    const compressed = (t: number) =>
      t <= 100
        ? t / 10
        : t <= 900
        ? 10 + ((t - 100) / 800) * 10
        : 20 + (t - 900) * 0.8;
    const points = [marker('a', 200), marker('b', 800), marker('c', 1000)];
    const groups = groupTimelineMarkers(points, compressed, {
      kind: 'measured',
      pixels: 100,
    });
    expect(groups.map((g) => g.markers.map((m) => m.id))).toEqual([
      ['a', 'b'],
      ['c'],
    ]);
    expect(groups[1].position).toBe(100);
  });
});

it('rejects sparse marker arrays instead of preserving holes', () => {
  const sparse = [marker('one', 100), marker('two', 200)];
  delete sparse[0];
  expect(() => copyTimelineMarkers(sparse)).toThrow(TypeError);
});
