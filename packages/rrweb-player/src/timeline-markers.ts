import type { TimelineMarker, TimelineSelectionTrack } from './features';
import { formatTime } from './utils';

export type DisplayTimelineMarker = Readonly<TimelineMarker> & {
  source: 'recorded' | 'external' | 'selection';
  display?: 'tick' | 'dot' | 'chapter';
  placement?: 'below' | 'track' | 'above' | 'ranges';
};
export const shapeOf = (
  marker: DisplayTimelineMarker,
): 'point' | 'range' | 'chapter' =>
  marker.endOffset === undefined
    ? 'point'
    : marker.display === 'chapter'
    ? 'chapter'
    : 'range';

/** The track's width in pixels, once layout gives it one. Before that, or
 * while the player is hidden, it has no width to limit markers by. */
export type TrackWidth =
  | { kind: 'no-layout' }
  | { kind: 'measured'; pixels: number };
export type TimelineMarkerGroup = {
  markers: [DisplayTimelineMarker, ...DisplayTimelineMarker[]];
  position: number;
};

export const markerItemsOf = (
  option: { items?: readonly TimelineMarker[] } | undefined,
) => copyTimelineMarkers(option?.items === undefined ? [] : option.items);

export function copySelectionTracks(
  tracks: readonly TimelineSelectionTrack[],
): TimelineSelectionTrack[] {
  if (!Array.isArray(tracks))
    throw new TypeError('Timeline selection tracks must be an array.');
  const ids = new Set<string>();
  return Array.from<TimelineSelectionTrack, TimelineSelectionTrack>(
    tracks,
    (track) => {
      if (
        track == null ||
        typeof track.id !== 'string' ||
        !track.id ||
        ids.has(track.id) ||
        typeof track.label !== 'string' ||
        !track.label.trim()
      )
        throw new TypeError(
          'Timeline selection tracks require unique nonempty IDs and nonempty labels.',
        );
      ids.add(track.id);
      return { ...track, items: markerItemsOf(track) };
    },
  );
}

/** Validate before changing state; callers retain ownership of their input objects. */
export function copyTimelineMarkers(
  markers: readonly TimelineMarker[],
): TimelineMarker[] {
  // An object or string would otherwise copy as an empty list and clear
  // the markers.
  if (!Array.isArray(markers))
    throw new TypeError('Timeline markers must be an array.');
  const ids = new Set<string>();
  return Array.from<TimelineMarker, TimelineMarker>(markers, (marker) => {
    if (
      marker == null ||
      typeof marker.id !== 'string' ||
      !marker.id ||
      ids.has(marker.id) ||
      !Number.isFinite(marker.timeOffset) ||
      marker.timeOffset < 0 ||
      (marker.endOffset !== undefined &&
        !(
          Number.isFinite(marker.endOffset) &&
          marker.endOffset > marker.timeOffset
        )) ||
      typeof marker.text !== 'string' ||
      (marker.label !== undefined && typeof marker.label !== 'string') ||
      (marker.color !== undefined && typeof marker.color !== 'string') ||
      (marker.movable !== undefined && typeof marker.movable !== 'boolean') ||
      (marker.removable !== undefined &&
        typeof marker.removable !== 'boolean') ||
      (marker.renamable !== undefined &&
        typeof marker.renamable !== 'boolean') ||
      (marker.kind !== undefined && typeof marker.kind !== 'string')
    )
      throw new TypeError(
        'Timeline markers require unique nonempty IDs, finite nonnegative timeOffset, an endOffset after it if any, string text/label/color/kind, and boolean movable, removable and renamable if any.',
      );
    ids.add(marker.id);
    return {
      id: marker.id,
      timeOffset: marker.timeOffset,
      endOffset: marker.endOffset,
      text: marker.text,
      label: marker.label,
      color: marker.color,
      movable: marker.movable,
      removable: marker.removable,
      renamable: marker.renamable,
      kind: marker.kind,
    };
  });
}

export function markerKey(marker: DisplayTimelineMarker): string {
  return JSON.stringify([marker.source, marker.id]);
}

/** Group relative to the first point, so a dense chain cannot swallow a whole recording. */
export function groupTimelineMarkers(
  markers: readonly DisplayTimelineMarker[],
  positionOf: (timeOffset: number) => number,
  track: TrackWidth,
): TimelineMarkerGroup[] {
  const groups: TimelineMarkerGroup[] = [];
  for (const marker of [...markers].sort(
    (a, b) => a.timeOffset - b.timeOffset,
  )) {
    const position = Math.max(0, Math.min(100, positionOf(marker.timeOffset)));
    const group = groups[groups.length - 1];
    if (
      group &&
      (position === group.position ||
        (track.kind === 'measured' &&
          ((position - group.position) * track.pixels) / 100 < 9))
    ) {
      group.markers.push(marker);
    } else {
      groups.push({ markers: [marker], position });
    }
  }
  return groups;
}

export function markerLabel(marker: DisplayTimelineMarker): string {
  return marker.label ?? 'Timeline marker';
}

export function markerTimeDescription(marker: DisplayTimelineMarker): string {
  const start = formatTime(marker.timeOffset);
  return marker.endOffset === undefined
    ? `At ${start}`
    : `From ${start} to ${formatTime(marker.endOffset)}`;
}

export function markerAccessibleName(marker: DisplayTimelineMarker): string {
  const label = `${markerLabel(marker)}: ${marker.text}`;
  return `${label}${/[.!?]$/.test(label) ? ' ' : '. '}${markerTimeDescription(
    marker,
  )}`;
}

export function groupLabel(markers: readonly DisplayTimelineMarker[]): string {
  return markers.length === 1
    ? markerLabel(markers[0])
    : `${markers.length} timeline markers`;
}

/** The ticks a stack shows: all of up to three, or two and a count. */
export const ticksShown = (total: number) => (total <= 3 ? total : 2);

/** The host marker to highlight. An ID no host marker has highlights none. */
export type ActiveMarker = { kind: 'none' } | { kind: 'requested'; id: string };
export const activeMarkerOf = (id: string | null | undefined): ActiveMarker =>
  typeof id === 'string' ? { kind: 'requested', id } : { kind: 'none' };
export const isActive = (marker: DisplayTimelineMarker, active: ActiveMarker) =>
  active.kind === 'requested' &&
  marker.source === 'external' &&
  marker.id === active.id;

/** The markers a stack draws ticks for: its first ones, the active one always among them. */
export function stackTicks(
  markers: readonly DisplayTimelineMarker[],
  tickCount: number,
  active: ActiveMarker,
): DisplayTimelineMarker[] {
  const shown = markers.find((marker) => isActive(marker, active));
  const first = markers.slice(0, tickCount);
  return !shown || first.includes(shown)
    ? first
    : [...markers.slice(0, tickCount - 1), shown];
}

/** How wide a marker's tick is drawn, in pixels: a dot is wider, more so when active. */
export const tickWidth = (marker: DisplayTimelineMarker, active: boolean) =>
  marker.display === 'dot' ? (active ? 10 : 7) : 3;

export function stackWidth(
  ticks: readonly DisplayTimelineMarker[],
  count: number,
  active: ActiveMarker,
): number {
  return (
    ticks.reduce(
      (sum, marker) => sum + tickWidth(marker, isActive(marker, active)),
      0,
    ) +
    (ticks.length - 1) * 2 +
    (count > 0 ? 3 + 6 * (String(count).length + 1) : 0)
  );
}

/** A color's red, green, blue (0 to 255) and alpha (0 to 1), from rgb(), rgba() or hex. */
function channelsOf(
  color: string,
): [number, number, number, number] | undefined {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (hex) {
    const [r, g, b] = (
      hex[1].length === 3 ? [...hex[1]].map((c) => c + c) : hex[1].match(/../g)!
    ).map((c) => parseInt(c, 16));
    return [r, g, b, 1];
  }
  const rgb =
    /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+)(%?))?/i.exec(
      color.trim(),
    );
  if (!rgb) return undefined;
  const alpha = rgb[4] === undefined ? 1 : Number(rgb[4]) / (rgb[5] ? 100 : 1);
  return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), alpha];
}

/**
 * Which text reads best on a color: `dark` or `light`, whichever has the
 * higher contrast, or `unknown` for a color other than rgb() or hex. A
 * translucent color is seen over `surface`, white unless given.
 */
export function textOn(
  color: string,
  surface = '#fff',
): 'dark' | 'light' | 'unknown' {
  const top = channelsOf(color);
  if (!top) return 'unknown';
  const under = channelsOf(surface) ?? [255, 255, 255, 1];
  const channels = [0, 1, 2].map(
    (index) => top[index] * top[3] + under[index] * (1 - top[3]),
  );
  const [r, g, b] = channels.map((value) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // Against white and against the dark text (#1a1a1a, luminance about 0.01).
  return (luminance + 0.05) / 0.06 > 1.05 / (luminance + 0.05)
    ? 'dark'
    : 'light';
}

export type EditPermissions = { external: boolean; selection: boolean };
export const allowsEdit = (
  marker: DisplayTimelineMarker,
  permissions: EditPermissions,
) => marker.source !== 'recorded' && permissions[marker.source];
export const canRemove = (
  marker: DisplayTimelineMarker,
  permissions: EditPermissions,
) => allowsEdit(marker, permissions) && marker.removable !== false;
export const canRename = (
  marker: DisplayTimelineMarker,
  permissions: EditPermissions,
) => allowsEdit(marker, permissions) && marker.renamable !== false;
/** The keys a focused marker takes: Delete removes it, F2 renames it. */
export const shortcutsOf = (removable: boolean, renamable: boolean) =>
  [removable ? 'Delete' : '', renamable ? 'F2' : '']
    .filter(Boolean)
    .join(' ') || undefined;
