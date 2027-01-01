import {
  EventType,
  IncrementalSource,
  MouseInteractions,
  ReplayerEvents,
} from '@rrweb/types';
import type { DocumentDimension, eventWithTime } from '@rrweb/types';
import { getBaseDimension } from '../utils';
import type { Replayer } from './index';

export type CursorSample = {
  t: number;
  x: number;
  y: number;
  id: number;
  /** A discontinuous pointer placement begins a new interpolation interval. */
  jump?: boolean;
};

/** Gap between samples beyond which the cursor is treated as resting. */
export const REST_GAP_MS = 250;
/** Time a resting cursor takes to reach the next sample. */
export const TRAVEL_MS = 140;
export const TRAIL_HEAD_SCALE = 1.3;

/** Smoothed cursor speed; falls faster than it rises so the halo recovers quickly. */
export const smoothSpeed = (prev: number, v: number) =>
  prev + (v - prev) * (v < prev ? 0.5 : 0.3);

export const haloScale = (v: number) =>
  Math.max(0.2, 1 / (1 + 3 * v)).toFixed(2);

/** Cubic Hermite from p1 to p2 with tangents m1, m2 already scaled to the segment. */
const hermite = (p1: number, p2: number, m1: number, m2: number, u: number) => {
  const u2 = u * u;
  const u3 = u2 * u;
  return (
    (2 * u3 - 3 * u2 + 1) * p1 +
    (u3 - 2 * u2 + u) * m1 +
    (3 * u2 - 2 * u3) * p2 +
    (u3 - u2) * m2
  );
};

const easeInOut = (u: number) =>
  u < 0.5 ? 2 * u * u : 1 - ((2 - 2 * u) * (2 - 2 * u)) / 2;

/**
 * Interpolated cursor position at time t from samples sorted by t. Samples are
 * only blended when `sameSpace` says their coordinates are comparable.
 */
export function cursorAt<S extends CursorSample>(
  s: S[],
  t: number,
  sameSpace: (a: S, b: S) => boolean = () => true,
): S | null {
  const lo = indexAt(s, t);
  if (lo < 0) return null;
  const a = s[lo];
  const b = s[lo + 1] as S | undefined;
  if (!b || !sameSpace(a, b)) return a;
  const dt = b.t - a.t;
  if (dt > REST_GAP_MS) {
    const leave = b.t - TRAVEL_MS;
    if (t < leave) return a;
    const u = easeInOut((t - leave) / TRAVEL_MS);
    return { ...a, x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
  }
  if (!dt) return b;
  const u = (t - a.t) / dt;
  const p = s[lo - 1];
  const n = s[lo + 2];
  // Velocities at a and b from the neighbouring samples, so uneven sample
  // spacing does not turn into speed changes along the path.
  const p0 = p && sameSpace(p, a) && a.t - p.t <= REST_GAP_MS ? p : a;
  const p3 = n && sameSpace(b, n) && n.t - b.t <= REST_GAP_MS ? n : b;
  const vx1 = ((b.x - p0.x) / (b.t - p0.t)) * dt;
  const vy1 = ((b.y - p0.y) / (b.t - p0.t)) * dt;
  const vx2 = ((p3.x - a.x) / (p3.t - a.t)) * dt;
  const vy2 = ((p3.y - a.y) / (p3.t - a.t)) * dt;
  return {
    ...a,
    x: hermite(a.x, b.x, vx1, vx2, u),
    y: hermite(a.y, b.y, vy1, vy2, u),
  };
}

/** Appends samples to a buffer sorted by t, re-sorting only when batches overlap. */
export function queueSamples(s: CursorSample[], add: CursorSample[]) {
  const n = s.length;
  s.push(...add);
  if (n && add.length && s[n - 1].t > s[n].t) s.sort((a, b) => a.t - b.t);
}

/** Index of the last sample at or before t, or -1. */
function indexAt(s: Array<{ t: number }>, t: number) {
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (s[mid].t <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

export function drawTaperedTrail(
  ctx: Pick<
    CanvasRenderingContext2D,
    'beginPath' | 'moveTo' | 'lineTo' | 'stroke'
  > & { lineWidth: number },
  pts: Array<{ x: number; y: number }>,
  lineWidth: number,
) {
  const headWidth = lineWidth * TRAIL_HEAD_SCALE;
  const last = pts.length - 1;
  for (let i = 1; i <= last; i++) {
    ctx.beginPath();
    ctx.lineWidth = (headWidth * i) / last;
    ctx.moveTo(pts[i - 1].x, pts[i - 1].y);
    ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();
  }
}

const cursorSamples = (e: eventWithTime): CursorSample[] => {
  if (e.type !== EventType.IncrementalSnapshot) return [];
  const d = e.data;
  if ('positions' in d)
    return d.positions
      .filter((p) => p.id !== -1)
      .map((p) => ({
        t: e.timestamp + p.timeOffset,
        x: p.x,
        y: p.y,
        id: p.id,
      }));
  if (
    d.source !== IncrementalSource.MouseInteraction ||
    d.id === -1 ||
    typeof d.x !== 'number' ||
    typeof d.y !== 'number'
  )
    return [];
  return [
    {
      t: e.timestamp,
      x: d.x,
      y: d.y,
      id: d.id,
      jump: d.type === MouseInteractions.TouchStart,
    },
  ];
};

type Space = { doc: Document; base: DocumentDimension };

type Placement = { kind: 'measured'; doc: Document } | { kind: 'fallback' };

type Lifecycle =
  | { kind: 'stopped' }
  | { kind: 'running'; player: 'playing' | 'live'; raf: number };

type CursorTracking =
  | { kind: 'uninitialized' }
  | {
      kind: 'tracking';
      last: { x: number; y: number; t: number };
      speed: number;
    };

export class SmoothReplay {
  private samples: CursorSample[] = [];
  private lifecycle: Lifecycle = { kind: 'stopped' };
  private tracking: CursorTracking = { kind: 'uninitialized' };
  /**
   * Document and iframe offset of each sample, recorded when it is cast or
   * reached, so they still apply after its target is removed.
   */
  private spaces = new WeakMap<CursorSample, Space>();
  /** Samples queued from each pointer event, so a cast never queues them twice. */
  private queued = new WeakMap<eventWithTime, CursorSample[]>();
  /* Full snapshot times bound interpolation. A checkout can rebuild the same page. */
  private snapshots: number[] = [];
  /** The `cursor.smooth` setting in effect. */
  enabled = false;

  constructor(
    private replayer: Replayer,
    private mouse: HTMLElement,
    private drawTrail: (p: { x: number; y: number }) => void,
  ) {
    replayer.on(ReplayerEvents.Start, () => this.seed());
    // A seek back replays earlier moments, so their spaces are measured
    // again. This runs before the replay up to the seek records new ones.
    replayer.on(ReplayerEvents.PlayBack, () => (this.spaces = new WeakMap()));
    // A replay after finish can start over without a PlayBack event. Measure the rebuilt
    // spaces again.
    replayer.on(ReplayerEvents.Finish, () => (this.spaces = new WeakMap()));
    replayer.on(ReplayerEvents.Destroy, () => this.stop());
    // The player pauses for a stall or a loading stylesheet without a Pause
    // event, so the animation follows the player state itself.
    replayer.on(ReplayerEvents.StateChange, (s) => {
      const p = (s as { player?: { matches(v: string): boolean } }).player;
      if (!p) return;
      const l = this.lifecycle;
      if (
        this.enabled &&
        p.matches('live') &&
        !(l.kind === 'running' && l.player === 'live')
      )
        this.seed();
      else this.reconcile();
    });
    this.configure();
  }

  configure() {
    const smooth = this.replayer.config.cursor?.smooth === true;
    if (smooth === this.enabled) return;
    this.enabled = smooth;
    this.mouse.classList.toggle('smooth', smooth);
    this.seed();
  }

  private now() {
    const { baselineTime } = this.replayer.service.state.context;
    return baselineTime + this.replayer.timer.timeOffset;
  }

  /* Use the snapshot interval to prevent interpolation across a DOM rebuild. */
  private epochAt(t: number) {
    const s = this.snapshots;
    let lo = 0;
    let hi = s.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (s[mid] <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /**
   * Rebuilds the cursor samples from the events at the current time, then
   * runs.
   */
  private seed() {
    this.snapshots.length = 0;
    this.tracking = { kind: 'uninitialized' };
    const samples: CursorSample[] = [];
    if (this.enabled)
      for (const e of this.replayer.service.state.context.events) {
        if (e.type === EventType.FullSnapshot) this.snapshots.push(e.timestamp);
        else {
          const add = this.queued.get(e) ?? cursorSamples(e);
          if (!add.length) continue;
          this.queued.set(e, add);
          for (const sample of add) samples.push(sample);
        }
      }
    // sorted once, since a click inside a move batch overlaps it
    samples.sort((a, b) => a.t - b.t);
    this.samples = samples;
    this.reconcile();
  }

  /**
   * Takes in an event added during playback. Events at or before the current
   * time are cast right away and handled there; later ones join the cursor
   * buffer now, before they are cast.
   */
  added(e: eventWithTime) {
    if (!this.enabled) return;
    if (e.type === EventType.FullSnapshot) {
      const i = this.snapshots.findIndex((t) => t > e.timestamp);
      this.snapshots.splice(
        i === -1 ? this.snapshots.length : i,
        0,
        e.timestamp,
      );
      return;
    }
    if (e.type !== EventType.IncrementalSnapshot) return;
    if (e.timestamp <= this.now()) return;
    this.queue(e);
  }

  private queue(e: eventWithTime) {
    let add = this.queued.get(e);
    if (!add) {
      add = cursorSamples(e);
      if (add.length) this.queued.set(e, add);
      queueSamples(this.samples, add);
    }
    return add;
  }

  cast(e: eventWithTime, isSync: boolean) {
    if (!this.enabled || e.type !== EventType.IncrementalSnapshot) return;
    const samples = this.queue(e);
    // A seek casts before Flush updates the page, so frames measure after it.
    if (isSync) return;
    // The page can remove a click's target right after it, as when a
    // modal closes, so record each sample's space while its target exists.
    // A mouse-move batch is cast at its first sample, so later samples are
    // recorded at their own move, after any scroll that moved an iframe.
    const now = this.now();
    const { baselineTime } = this.replayer.service.state.context;
    for (const sample of samples) {
      if (sample.t <= now) this.spaceOf(sample);
      else
        this.replayer.timer.addAction({
          doAction: () => this.spaceOf(sample),
          delay: sample.t - baselineTime,
        });
    }
  }

  private reconcile() {
    const { state } = this.replayer.service;
    const player = state.matches('live')
      ? 'live'
      : state.matches('playing')
      ? 'playing'
      : null;
    const l = this.lifecycle;
    if (!this.enabled || !player) return this.stop();
    if (l.kind === 'running') {
      if (l.player !== player) this.lifecycle = { ...l, player };
      return;
    }
    this.lifecycle = {
      kind: 'running',
      player,
      raf: requestAnimationFrame(this.frame),
    };
  }

  private stop() {
    if (this.lifecycle.kind === 'running')
      cancelAnimationFrame(this.lifecycle.raf);
    this.lifecycle = { kind: 'stopped' };
  }

  private frame = () => {
    if (this.lifecycle.kind !== 'running') return;
    this.lifecycle = {
      ...this.lifecycle,
      raf: requestAnimationFrame(this.frame),
    };
    this.stepCursor(this.now());
  };

  /**
   * Recorded positions are viewport coordinates of the document they were
   * captured in, so only positions from the same document can be blended.
   */
  private sameDocument = (
    a: CursorSample & { placement: Placement },
    b: CursorSample & { placement: Placement },
  ) =>
    !b.jump &&
    this.epochAt(a.t) === this.epochAt(b.t) &&
    (a.id === b.id ||
      (a.placement.kind === 'measured' &&
        b.placement.kind === 'measured' &&
        a.placement.doc === b.placement.doc));

  private stepCursor(t: number) {
    const at = indexAt(this.samples, t);
    if (at < 0) return;
    const s = this.samples.slice(Math.max(0, at - 1), at + 3);
    // A reached sample is measured once, as moveAndHover does, so a still
    // pointer stays put when the page scrolls a nested iframe under it.
    const fallback = this.spaceOf(this.samples[at]);
    if (!fallback) return;
    const epoch = this.epochAt(t);
    // Each sample is placed in player coordinates through its own iframe
    // offset before blending, so an iframe that moves between two samples
    // does not bend the path. Samples not reached yet are measured each
    // frame, unless they are on a page not built yet.
    const placed = s.map((sample) => {
      const own =
        sample.t <= t
          ? this.spaceOf(sample)
          : this.epochAt(sample.t) === epoch
          ? this.measure(sample)
          : undefined;
      const { base } = own ?? fallback;
      const placement: Placement = own
        ? { kind: 'measured', doc: own.doc }
        : { kind: 'fallback' };
      return {
        ...sample,
        x: sample.x * base.absoluteScale + base.x,
        y: sample.y * base.absoluteScale + base.y,
        placement,
      };
    });
    const p = cursorAt(placed, t, this.sameDocument);
    if (!p) return;
    const { x, y } = p;
    const tr = this.tracking;
    if (tr.kind === 'uninitialized') {
      this.mouse.style.setProperty('--rr-cursor-scale', haloScale(0));
      this.place(x, y);
      this.tracking = { kind: 'tracking', last: { x, y, t }, speed: 0 };
      return;
    }
    let { speed } = tr;
    if (t > tr.last.t) {
      const v = Math.hypot(x - tr.last.x, y - tr.last.y) / (t - tr.last.t);
      speed = smoothSpeed(speed, v);
      this.mouse.style.setProperty('--rr-cursor-scale', haloScale(speed));
    }
    if (x !== tr.last.x || y !== tr.last.y) this.place(x, y);
    this.tracking = { kind: 'tracking', last: { x, y, t }, speed };
  }

  private place(x: number, y: number) {
    this.mouse.style.left = `${x}px`;
    this.mouse.style.top = `${y}px`;
    this.drawTrail({ x, y });
  }

  private spaceOf(sample: CursorSample) {
    const space = this.spaces.get(sample) ?? this.measure(sample);
    if (space) this.spaces.set(sample, space);
    return space;
  }

  private measure(sample: CursorSample): Space | undefined {
    const target = this.replayer.getMirror().getNode(sample.id);
    if (!target) return undefined;
    return {
      doc: target.ownerDocument ?? (target as Document),
      base: getBaseDimension(target, this.replayer.iframe),
    };
  }
}
