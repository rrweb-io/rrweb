import type { ActivityOverview } from './activity-overview';

/** Activity graph layers: three stacked bands, and a lane of dots for clicks
 * and for page loads at a new URL. Marks close together share one dot. */
export type ActivityLayer =
  | 'clicks'
  | 'mouse'
  | 'scroll'
  | 'inputs'
  | 'navigation';
export type PlayerFeatures = {
  /**
   * Off unless set. Adds back and forward jump buttons to the controller.
   * `keyboard` also lets the left and right arrows jump and Space play or
   * pause: `'player'` while the player has focus, `'page'` from anywhere on
   * the page.
   */
  jump?: { seconds?: number; keyboard?: 'player' | 'page' };
  /**
   * Off unless set. Replaces the classic button row with a compact toolbar:
   * play, jumps (when `jump` is set), the time, a speed panel, a settings
   * panel and fullscreen. Hovering or focusing the time shows when the
   * recording started; `recordingStartTime: false` leaves that popup out and
   * keeps the time a plain readout. `true` uses the defaults.
   */
  toolbar?: boolean | { recordingStartTime?: boolean };
  /**
   * Off unless set, and shown in the toolbar. Adds a Download menu. Its
   * built-in item saves the recording's events as a JSON file; `fileName`
   * names it (by default it includes the recording's start time) and
   * `json: false` leaves it out. `links` adds the host's own downloads, such
   * as a rendered video or a screenshot.
   */
  download?:
    | boolean
    | { fileName?: string; json?: boolean; links?: DownloadLink[] };
  timeline?: {
    /**
     * Off unless set. Compresses inactive periods so they take at most
     * `maxIdleShare` of the timeline's width (default 0.2, clamped to
     * 0.001-1). `true` uses the default. Times and seeking keep their real
     * values.
     */
    compressInactive?: boolean | { maxIdleShare?: number };
    /**
     * Off unless set. While a mouse or pen is over the timeline, shows a
     * dashed line and the time where a click would seek. `time: false` shows
     * the line alone. `true` uses the defaults.
     */
    seekPreview?: boolean | { time?: boolean };
    /**
     * Off unless set. Draws an activity graph over the timeline from the
     * recording's input events, scrolling, pointer movement, clicks and
     * page loads at a new URL.
     * `layers` limits which of them are available (default all); `true`
     * offers all of them. With the toolbar, a panel lets the viewer show or
     * hide each one.
     */
    activityGraph?:
      | boolean
      | {
          layers?: ActivityLayer[];
          /** Full-recording activity for hosts that load replay events progressively. */
          overview?: ActivityOverview;
        };
    /**
     * Markers on the timeline. Recorded `timelineMarker` annotations always
     * show; `items` adds the host's own, which never change the recording.
     */
    markers?: {
      /**
       * Default marker color, as a CSS color. Falls back to the
       * `timelineMarkerColor` prop, then rgb(73, 80, 246).
       */
      color?: string;
      /** The host's markers. Replace them with `setTimelineMarkers()`. */
      items?: readonly TimelineMarker[];
      /**
       * Where point markers sit when their kind sets no `placement`, including
       * notes and custom events from the recording. Takes the same values as a
       * kind's `placement`. With `ranges`, those markers get a row below the
       * track even when there are no range markers. Defaults to `below`.
       */
      placement?: TimelineMarkerKind['placement'];
      /**
       * The ID of the host marker to highlight, or null. It stands taller.
       * Change it with `setActiveTimelineMarker()`.
       */
      active?: string | null;
      /**
       * Called when a recorded or host marker is selected, before the player
       * seeks to it. `preventDefault()` cancels the seek.
       */
      onSelect?: (selection: TimelineMarkerSelection) => void;
      /**
       * Off unless set. Lets viewers move and resize the host's range
       * markers and rename the host's markers. A marker opts out with
       * `movable: false` or `renamable: false`. The player only reports the
       * change: apply it with `setTimelineMarkers()`.
       */
      onMarkerChange?: (change: TimelineMarkerChange) => void;
      /**
       * Configure toolbar visibility, label, color and placement by kind. Recorded notes
       * and unknown kinds use Notes.
       */
      kinds?: Record<string, TimelineMarkerKind>;
      /**
       * Off unless set. Lets viewers remove the host's own markers: the
       * Delete or Backspace key on a focused marker, or its Remove button in
       * the marker panel. A marker opts out with `removable: false`, and
       * recorded markers stay. The player only reports the removal: drop the
       * marker with `setTimelineMarkers()`.
       */
      onRemove?: (removal: TimelineMarkerRemoval) => void;
      /**
       * Where chapter names show, both on unless turned off: `toolbar` names
       * the chapter being played beside the time, and opens the list of
       * chapters; `timeline` titles each chapter above its segment of the
       * track. The seek preview names the chapter under the pointer either
       * way.
       */
      chapterTitles?: { toolbar?: boolean; timeline?: boolean };
    };
    /** Host-owned points and ranges in the selection lane. */
    selection?: TimelineSelectionOptions & { label?: string };
    /** Ordered, named selection tracks. Takes precedence over `selection`. */
    selectionTracks?: readonly TimelineSelectionTrack[];
  };
};

/** An application-owned point on the replay timeline. Text is always plain text. */
export type TimelineMarker = {
  /** Nonempty ID, unique among this player's external markers. */
  id: string;
  /** Milliseconds from recording start, matching goto(). Must be finite and nonnegative. */
  timeOffset: number;
  /**
   * Makes this a range marker covering a section of the recording: where it
   * ends, in milliseconds from recording start. Must be greater than
   * `timeOffset`. Leave it out for a point marker.
   */
  endOffset?: number;
  text: string;
  /** Accessible name and panel heading. Defaults to "Timeline marker". */
  label?: string;
  /** A CSS color. Defaults to its kind's color, then `markers.color`. */
  color?: string;
  /** A key in `markers.kinds`, for its switch, label, color and look. */
  kind?: string;
  /**
   * For a range marker with `onMarkerChange` set: `false` keeps viewers from
   * moving or resizing it. They can still select it. Defaults to `true`.
   */
  movable?: boolean;
  /** With `onRemove` set: `false` keeps viewers from removing it. Defaults to `true`. */
  removable?: boolean;
  /** With `onMarkerChange` set: `false` keeps viewers from renaming it. Defaults to `true`. */
  renamable?: boolean;
};

/**
 * A point or section a viewer selected: a point has no `endOffset`. Times
 * are whole milliseconds from recording start, within the recording.
 */
export type TimelineSelection = {
  readonly timeOffset: number;
  readonly endOffset?: number;
};

type TimelineSelectionOptions = {
  items?: readonly Omit<TimelineMarker, 'kind'>[];
  color?: string;
  /** Enables click, M and drag to create a selection. */
  onCreate?: (selection: TimelineSelection) => void;
  onChange?: (change: TimelineMarkerChange) => void;
  onRemove?: (removal: TimelineMarkerRemoval) => void;
};

/** Points and ranges owned by the application, grouped in one named track. */
export type TimelineSelectionTrack = TimelineSelectionOptions & {
  /** Nonempty ID, unique among the player's selection tracks. */
  id: string;
  /** Visible name to the left of the track. */
  label: string;
};

/** Delivered synchronously before default seeking; cancel to implement your own action. */
export type TimelineMarkerSelection = Readonly<TimelineMarker> & {
  readonly source: 'recorded' | 'external';
  readonly defaultPrevented: boolean;
  preventDefault(): void;
};

/**
 * A new point or range for a host marker a viewer dragged (`adjust`), in whole
 * milliseconds from recording start, or new text for a host marker they
 * edited in its panel (`rename`).
 */
export type TimelineMarkerChange =
  | {
      readonly type: 'adjust';
      readonly id: string;
      readonly timeOffset: number;
      /** Present when the adjusted marker is a range. */
      readonly endOffset?: number;
    }
  | {
      readonly type: 'rename';
      readonly id: string;
      /** Trimmed, never empty, and different from the marker's text. */
      readonly text: string;
    };

export type TimelineMarkerKind = {
  /** The name of its switch in the toolbar, such as "Errors". */
  label: string;
  /** Its markers' color unless they set their own. */
  color?: string;
  /**
   * How its markers are drawn: `tick` (the default) or `dot` for points, or
   * `chapter` to draw its range markers as segments of the track, with the
   * current chapter named in the toolbar.
   */
  display?: 'tick' | 'dot' | 'chapter';
  /**
   * Where its point markers sit: `below` the track (the default), on the
   * `track`, centered on its line, `above` it, or in the first row of
   * range markers below the others (`ranges`). Markers above the track share that
   * space with the activity graph and the seek preview, which cover them
   * while they show.
   */
  placement?: 'below' | 'track' | 'above' | 'ranges';
  /** Starts switched off in the toolbar. Viewers can switch it on. */
  hidden?: boolean;
};

export type TimelineMarkerRemoval = {
  readonly id: string;
};

/** A download the host provides, opened from the toolbar's Download menu. */
export type DownloadLink = {
  label: string;
  /** An http, https or blob URL. Others are left out. */
  href: string;
  description?: string;
};

/** Toolbar controls a host can hide with the `controls` prop. */
export type PlayerControls = Partial<
  Record<
    | 'play'
    | 'jump'
    | 'time'
    | 'speed'
    | 'settings'
    | 'activityGraph'
    | 'download'
    | 'fullscreen',
    boolean
  >
>;
export type PlayerIconName =
  | 'jump-back'
  | 'jump-forward'
  | 'play'
  | 'pause'
  | 'speed'
  | 'settings'
  | 'download'
  | 'activityGraph'
  | 'enter-fullscreen'
  | 'exit-fullscreen'
  /** The activity graph's click mark and its legend swatch. */
  | 'click'
  /** The activity graph's page change mark and its legend swatch. */
  | 'navigation';
export type PlayerIconContext = {
  name: PlayerIconName;
  /** The jump length, for icons that show it. */
  seconds: number;
  /** The document to create the icon in, which may be the player's frame. */
  document: Document;
};
/** Toolbar icons a host replaces with its own SVG via the `icons` prop. */
export type PlayerIcons = Partial<
  Record<PlayerIconName, (context: PlayerIconContext) => SVGElement>
>;

export type ToolbarSettings =
  | { kind: 'classic' }
  | { kind: 'compact'; recordingStartTime: boolean };

export function toolbarSettings(
  toolbar: PlayerFeatures['toolbar'],
): ToolbarSettings {
  if (!toolbar) return { kind: 'classic' };
  return {
    kind: 'compact',
    recordingStartTime:
      typeof toolbar !== 'object' || toolbar.recordingStartTime !== false,
  };
}

export type JsonFileName =
  | { kind: 'custom'; name: string }
  | { kind: 'timestamped' };

export type DownloadSettings =
  | { kind: 'disabled' }
  | {
      kind: 'enabled';
      json: { kind: 'off' } | { kind: 'on'; fileName: JsonFileName };
      links: DownloadLink[];
    };

export function downloadSettings(
  download: PlayerFeatures['download'],
): DownloadSettings {
  if (!download) return { kind: 'disabled' };
  const options = typeof download === 'object' ? download : {};
  const name = options.fileName?.trim();
  return {
    kind: 'enabled',
    json:
      options.json === false
        ? { kind: 'off' }
        : {
            kind: 'on',
            fileName: name ? { kind: 'custom', name } : { kind: 'timestamped' },
          },
    // Restrict link protocols because the host supplies the URL.
    links: (options.links ?? []).filter((link) =>
      /^(https?|blob):/i.test(link.href.trim()),
    ),
  };
}

export function downloadFileName(fileName: JsonFileName, startTime: number) {
  if (fileName.kind === 'custom') return fileName.name;
  const started = new Date(startTime);
  return Number.isNaN(started.getTime())
    ? 'rrweb-recording.json'
    : `rrweb-${started.toISOString().replace(/[:.]/g, '-')}.json`;
}

export type JumpEvent = {
  fromMs: number;
  toMs: number;
  source: 'button' | 'keyboard' | 'api';
};

export type JumpInterval =
  | { kind: 'default'; seconds: 10 }
  | { kind: 'invalid'; seconds: 10; value: unknown }
  | { kind: 'configured'; seconds: number };

export type JumpSettings = {
  // The API jumps whether or not the buttons show.
  buttons: 'off' | 'on';
  keyboard: 'off' | 'player' | 'page';
  interval: JumpInterval;
};

export function jumpSettings(jump: PlayerFeatures['jump']): JumpSettings {
  return {
    buttons: jump ? 'on' : 'off',
    keyboard:
      jump?.keyboard === 'player' || jump?.keyboard === 'page'
        ? jump.keyboard
        : 'off',
    interval: jumpInterval(jump?.seconds),
  };
}

function jumpInterval(value: unknown): JumpInterval {
  if (value === undefined) return { kind: 'default', seconds: 10 };
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? { kind: 'configured', seconds: value }
    : { kind: 'invalid', seconds: 10, value };
}

export function jumpSeconds(jump: PlayerFeatures['jump']) {
  return jumpInterval(jump?.seconds).seconds;
}
