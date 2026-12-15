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
  /**
   * Off unless set. Lets the replay be zoomed up to `max` times its fitted
   * size (default 4) and panned by dragging or with the arrow keys. While
   * zoomed, the view follows the recorded cursor; `follow: false` starts
   * with that off. With the toolbar, a Zoom panel holds these controls,
   * with a True size mark where the replay shows at its recorded size;
   * `trueSize: false` leaves that out. `start` sets the zoom the replay
   * opens at: `'fit'` (the default), `'true-size'`, or a magnification such
   * as `2`. The toolbar marks the Zoom button while the zoom differs from it.
   */
  zoom?: {
    max?: number;
    follow?: boolean;
    trueSize?: boolean;
    start?: 'fit' | 'true-size' | number;
  };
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
    | 'zoom'
    | 'settings'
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
  | 'zoom'
  | 'settings'
  | 'download'
  | 'enter-fullscreen'
  | 'exit-fullscreen';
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

// An omitted or non-numeric maximum falls back to 4. A maximum at or
// below 1 leaves zoom enabled with nowhere to zoom.
export type ZoomMax =
  | { kind: 'default'; value: 4 }
  | { kind: 'invalid'; value: 4; given: unknown }
  | { kind: 'configured'; value: number };

export type ZoomSettings =
  | { kind: 'disabled' }
  | {
      kind: 'enabled';
      max: ZoomMax;
      initialFollow: boolean;
      trueSizeMark: boolean;
      start: ZoomSelection;
    };

export function zoomSettings(zoom: PlayerFeatures['zoom']): ZoomSettings {
  if (!zoom) return { kind: 'disabled' };
  const given = zoom.max;
  return {
    kind: 'enabled',
    max:
      given === undefined
        ? { kind: 'default', value: 4 }
        : typeof given === 'number' && Number.isFinite(given)
        ? { kind: 'configured', value: Math.max(1, given) }
        : { kind: 'invalid', value: 4, given },
    initialFollow: zoom.follow !== false,
    trueSizeMark: zoom.trueSize !== false,
    // Anything but True size or a number opens at Fit.
    start:
      zoom.start === 'true-size'
        ? { kind: 'true-size' }
        : typeof zoom.start === 'number' && Number.isFinite(zoom.start)
          ? magnify(zoom.start)
          : { kind: 'fit' },
  };
}

export function zoomLimit(zoom: ZoomSettings) {
  return zoom.kind === 'enabled' ? zoom.max.value : 1;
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

export type ZoomSelection =
  | { kind: 'fit' }
  | { kind: 'magnification'; value: number }
  | { kind: 'true-size' };

// Zoom steps are even on a log scale, four to each doubling: 100%, 119%, 141%,
// 168%, 200% and on. Each step scales the view by the same ratio, and a step
// from between two marks lands on the next mark in that direction.
const zoomStepsPerDoubling = 4;
const zoomMark = (n: number) =>
  Math.round(2 ** (n / zoomStepsPerDoubling) * 100) / 100;
export function stepZoom(zoom: number, direction: -1 | 1, limit: number) {
  // Start at the nearest mark and move on until one lies beyond the zoom.
  let n = Math.round(Math.log2(zoom) * zoomStepsPerDoubling);
  while (direction > 0 ? zoomMark(n) <= zoom : zoomMark(n) >= zoom)
    n += direction;
  return Math.max(1, Math.min(limit, zoomMark(n)));
}

export function magnify(value: number): ZoomSelection {
  return value > 1 ? { kind: 'magnification', value } : { kind: 'fit' };
}

/** Whether two zoom choices show the same zoom under the current limit. */
export function sameZoom(a: ZoomSelection, b: ZoomSelection, limit: number) {
  if (a.kind === 'magnification' && b.kind === 'magnification')
    return Math.min(a.value, limit) === Math.min(b.value, limit);
  return a.kind === b.kind;
}

/**
 * How the zoom reads while it is away from where it started, or undefined
 * there. True size stays named with the zoom it shows, even when a limit or
 * a large player holds that zoom away from the recorded size.
 */
export function zoomChange(
  zoom: number,
  trueSize: boolean,
  atStart: boolean,
): string | undefined {
  if (atStart) return undefined;
  const percent = `${Math.round(zoom * 100)}%`;
  if (trueSize) return `True size · ${percent}`;
  return zoom === 1 ? 'Fit' : percent;
}
