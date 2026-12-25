import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EventType,
  IncrementalSource,
  MouseInteractions,
  ReplayerEvents,
  type actionWithDelay,
  type eventWithTime,
} from '@rrweb/types';
import { Replayer } from '../../src/replay';
import {
  SmoothReplay,
  cursorAt,
  drawTaperedTrail,
  type CastPhase,
  haloScale,
  queueSamples,
  headAt,
  REST_GAP_MS,
  smoothSpeed,
  TRAVEL_MS,
} from '../../src/replay/smooth';

const s = (t: number, x: number, y = 0, id = 1) => ({ t, x, y, id });

const pos = (...args: Parameters<typeof cursorAt>) => {
  const r = cursorAt(...args);
  return r.kind === 'holding' || r.kind === 'interpolating' ? r.sample : null;
};

describe('cursorAt', () => {
  it('names why it has no position or holds one', () => {
    const rest = [s(0, 0), s(1000, 100)];
    expect([
      cursorAt([], 0).kind,
      cursorAt([s(100, 1)], 50).kind,
      cursorAt([s(100, 1)], 500),
      cursorAt(rest, 500),
      cursorAt(rest, 50, () => false),
      cursorAt(rest, 950).kind,
    ]).toEqual([
      'empty',
      'waiting',
      { kind: 'holding', reason: 'end-of-data', sample: s(100, 1) },
      { kind: 'holding', reason: 'resting', sample: rest[0] },
      { kind: 'holding', reason: 'other-space', sample: rest[0] },
      'interpolating',
    ]);
  });

  it('returns null before the first sample and holds after the last', () => {
    expect(pos([s(100, 1)], 50)).toBeNull();
    expect(pos([s(100, 1)], 500)).toMatchObject({ x: 1 });
  });

  it('passes through samples and curves between them', () => {
    const samples = [s(0, 0), s(50, 10), s(100, 20, 10), s(150, 30)];
    expect(pos(samples, 50)!.x).toBeCloseTo(10);
    expect(pos(samples, 100)!.x).toBeCloseTo(20);
    const mid = pos(samples, 75)!;
    expect(mid.x).toBeCloseTo(15);
    expect(mid.y).toBeGreaterThan(0);
    expect(mid.y).toBeLessThan(10);
  });

  it('holds still across a rest gap, then glides in the last TRAVEL_MS', () => {
    const samples = [s(0, 0), s(1000, 100)];
    expect(pos(samples, 500)!.x).toBe(0);
    expect(pos(samples, 1000 - TRAVEL_MS)!.x).toBe(0);
    expect(pos(samples, 1000 - TRAVEL_MS / 2)!.x).toBeCloseTo(50);
    expect(pos(samples, 999)!.x).toBeGreaterThan(99);
  });

  it('blends across targets unless sameSpace rejects the pair', () => {
    const samples = [s(0, 0, 0, 1), s(100, 50, 0, 2)];
    expect(pos(samples, 50)!.x).toBe(25);
    expect(pos(samples, 50, (a, b) => a.id === b.id)!.x).toBe(0);
  });

  it('reproduces constant velocity exactly despite uneven sample spacing', () => {
    const samples = [0, 50, 120, 170, 250, 300].map((t) => s(t, t, 2 * t));
    for (let t = 0; t <= 300; t += 7) {
      expect(pos(samples, t)!.x).toBeCloseTo(t, 6);
      expect(pos(samples, t)!.y).toBeCloseTo(2 * t, 6);
    }
  });

  it('uses only neighbours closer than REST_GAP_MS as spline control points', () => {
    const far = [s(0, -1000), s(REST_GAP_MS + 1, 0), s(REST_GAP_MS + 51, 10)];
    expect(pos(far, REST_GAP_MS + 26)!.x).toBeCloseTo(5);
  });
});

describe('queueSamples', () => {
  it('keeps the buffer sorted when batches overlap', () => {
    const buf = [s(100, 1), s(300, 3)];
    queueSamples(buf, [s(200, 2), s(400, 4)]);
    expect(buf.map((p) => p.t)).toEqual([100, 200, 300, 400]);
    queueSamples(buf, [s(500, 5)]);
    expect(buf.map((p) => p.t)).toEqual([100, 200, 300, 400, 500]);
  });
});

describe('headAt', () => {
  it('keeps the last two past samples and every future one', () => {
    const buf = [s(100, 1), s(200, 2), s(280, 3), s(300, 3), s(400, 4)];
    expect(headAt(buf, 290)).toBe(1);
    expect(headAt(buf, 50)).toBe(0);
  });
});

describe('drawTaperedTrail', () => {
  it('widens each segment linearly up to the head width', () => {
    const widths: number[] = [];
    const ctx = {
      lineWidth: 0,
      beginPath() {},
      moveTo() {},
      lineTo() {},
      stroke() {
        widths.push(this.lineWidth);
      },
    };
    drawTaperedTrail(ctx, [s(0, 0), s(1, 1), s(2, 2), s(3, 3)], 3);
    expect(widths.map((w) => +w.toFixed(2))).toEqual([1.3, 2.6, 3.9]);
    widths.length = 0;
    drawTaperedTrail(ctx, [s(0, 0)], 3);
    expect(widths).toEqual([]);
  });
});

describe('halo', () => {
  it('is full at rest and shrinks with speed, floored at 0.2', () => {
    expect(haloScale(0)).toBe('1.00');
    expect(haloScale(1)).toBe('0.25');
    expect(haloScale(10)).toBe('0.20');
  });

  it('smooths speed, recovering faster than it rises', () => {
    expect(smoothSpeed(0, 1)).toBe(0.3);
    expect(smoothSpeed(1, 0)).toBe(0.5);
  });
});

const click = (timestamp: number, id: number, x: number): eventWithTime => ({
  type: EventType.IncrementalSnapshot,
  timestamp,
  data: {
    source: IncrementalSource.MouseInteraction,
    type: MouseInteractions.Click,
    id,
    x,
    y: 0,
  },
});
const move = (
  timestamp: number,
  id: number,
  x: number,
  earlier: Array<{ x: number; timeOffset: number }> = [],
): eventWithTime => ({
  type: EventType.IncrementalSnapshot,
  timestamp,
  data: {
    source: IncrementalSource.MouseMove,
    positions: [...earlier, { x, timeOffset: 0 }].map((p) => ({
      ...p,
      id,
      y: 0,
    })),
  },
});
/** A SmoothReplay on a stand-in replayer whose clock and frames the test drives. */
function harness(events: eventWithTime[], config: object) {
  let frame: FrameRequestCallback | null = null;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frame = cb;
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', () => (frame = null));
  const handlers: Record<string, Array<(e: unknown) => void>> = {};
  const doc = new EventTarget();
  const nodes = new Map<number, object>();
  let player = 'playing';
  let phase: CastPhase = 'timer';
  const scales: string[] = [];
  const replayer = {
    config,
    service: {
      state: {
        context: { events, baselineTime: 0 },
        matches: (s: string) => s === player,
      },
    },
    timer: {
      timeOffset: 0,
      active: true,
      isActive() {
        return this.active;
      },
      actions: [] as actionWithDelay[],
      addAction(a: actionWithDelay) {
        this.actions.push(a);
      },
    },
    iframe: {} as { contentDocument?: EventTarget },
    getMirror: () => ({ getNode: (id: number) => nodes.get(id) ?? null }),
    on(name: string, h: (e: unknown) => void) {
      (handlers[name] ??= []).push(h);
    },
  };
  const mouse = {
    classList: { toggle: () => undefined },
    style: {
      left: '',
      top: '',
      setProperty: (name: string, v: string) =>
        name === '--rr-cursor-scale' && scales.push(v),
    },
  };
  const smooth = new SmoothReplay(
    replayer as unknown as Replayer,
    mouse as unknown as HTMLElement,
    () => undefined,
  );
  return {
    smooth,
    nodes,
    element: () => ({
      ownerDocument: doc,
      scrollTo: vi.fn(),
      scrollLeft: 0,
      scrollTop: 0,
    }),
    setTime(t: number) {
      replayer.timer.timeOffset = t;
    },
    /** Casts while seeking are synchronous, and a Flush follows them. */
    setSeeking(seeking: boolean) {
      replayer.timer.active = !seeking;
      phase = seeking ? 'seek' : 'timer';
    },
    setPlayer(state: string) {
      player = state;
      handlers['state-change'].forEach((h) =>
        h({ player: { matches: (s: string) => s === state } }),
      );
    },
    scales,
    frameAt(t: number) {
      replayer.timer.timeOffset = t;
      frame?.(0);
    },
    runActions(t: number) {
      replayer.timer.timeOffset = t;
      const { actions } = replayer.timer;
      actions.sort((a, b) => a.delay - b.delay);
      while (actions.length && actions[0].delay <= t)
        actions.shift()!.doAction();
    },
    emit(name: ReplayerEvents, payload?: unknown) {
      (handlers[name] ?? []).forEach((h) => h(payload));
    },
    iframe: replayer.iframe,
    cast(e: eventWithTime, at = e.timestamp, as = phase) {
      replayer.timer.timeOffset = at;
      smooth.cast(e, as);
    },
    left: () => parseFloat(mouse.style.left),
  };
}

describe('SmoothReplay', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps gliding from a reached sample after its target is removed', () => {
    const h = harness([click(1000, 2, 100), move(1200, 3, 200)], {
      cursor: { smooth: true },
    });
    h.nodes.set(2, h.element());
    h.nodes.set(3, h.element());
    h.frameAt(1000);
    expect(h.left()).toBe(100);
    h.nodes.delete(2);
    h.frameAt(1050);
    const before = h.left();
    expect(before).toBeGreaterThan(100);
    h.setPlayer('paused');
    h.setTime(1100);
    h.setPlayer('playing');
    h.emit(ReplayerEvents.Start);
    h.frameAt(1150);
    expect(h.left()).toBeGreaterThan(before);
    expect(h.left()).toBeLessThan(200);
  });

  it('keeps gliding when a click target is removed before the next frame', () => {
    const events = [click(1000, 2, 100), move(1200, 3, 200)];
    const h = harness(events, { cursor: { smooth: true } });
    h.nodes.set(2, h.element());
    h.nodes.set(3, h.element());
    h.cast(events[0]);
    h.nodes.delete(2);
    h.frameAt(1100);
    expect(h.left()).toBeGreaterThan(120);
    expect(h.left()).toBeLessThan(180);
  });

  it('glides the cursor toward a sample added before its cast', () => {
    const events = [click(1000, 2, 100)];
    const h = harness(events, { cursor: { smooth: true } });
    h.nodes.set(2, h.element());
    h.frameAt(1000);
    h.setTime(1100);
    const added = move(1200, 2, 200);
    events.push(added);
    h.smooth.added(added);
    h.frameAt(1150);
    expect(h.left()).toBeGreaterThan(130);
    expect(h.left()).toBeLessThan(200);
  });

  it('keeps the spaces recorded while replaying up to a seek back', () => {
    const events = [click(1000, 2, 100), move(1200, 3, 200)];
    const h = harness(events, { cursor: { smooth: true } });
    h.nodes.set(2, h.element());
    h.nodes.set(3, h.element());
    h.frameAt(1000);
    h.frameAt(1300);
    expect(h.left()).toBe(200);
    // Seek back to 1100: the replayer rebuilds, casts the click, then the
    // removal of its target, which Flush applies, and only then emits Start.
    h.emit(ReplayerEvents.PlayBack);
    h.nodes.set(2, h.element());
    h.setSeeking(true);
    h.cast(events[0]);
    h.nodes.delete(2);
    h.emit(ReplayerEvents.Flush);
    h.setSeeking(false);
    h.setTime(1100);
    h.emit(ReplayerEvents.Start);
    h.frameAt(1150);
    expect(h.left()).toBeGreaterThan(100);
    expect(h.left()).toBeLessThan(200);
  });

  it('keeps the curve through a past batch after a pause', () => {
    // The batch's first sample is the control point before 1000.
    const events = () => [
      move(1000, 3, 100, [{ x: 0, timeOffset: -100 }]),
      move(1100, 3, 110),
    ];
    const run = (interrupt: (h: ReturnType<typeof harness>) => void) => {
      const h = harness(events(), { cursor: { smooth: true } });
      h.nodes.set(3, h.element());
      h.frameAt(900);
      h.frameAt(1000);
      h.frameAt(1030);
      interrupt(h);
      h.frameAt(1060);
      return h.left();
    };
    const played = run(() => undefined);
    expect(played).not.toBeCloseTo(100 + 0.6 * 10);
    const resumed = run((h) => {
      h.setPlayer('paused');
      h.setTime(1030);
      h.setPlayer('playing');
      h.emit(ReplayerEvents.Start);
    });
    expect(resumed).toBeCloseTo(played, 6);
  });
});

describe('SmoothReplay states', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  it('sorts the cursor samples once when a click falls inside a move batch', () => {
    const events: eventWithTime[] = [];
    for (let t = 1000; t < 1000 + 200 * 100; t += 100)
      events.push(
        click(t, 3, t),
        move(t + 50, 3, t + 50, [{ x: t - 10, timeOffset: -60 }]),
      );
    const h = harness(events, { cursor: { smooth: true } });
    h.nodes.set(3, h.element());
    const sort = vi.spyOn(Array.prototype, 'sort');
    h.emit(ReplayerEvents.Start);
    const long = sort.mock.instances.filter(
      (a) => (a as unknown[]).length > 10,
    ).length;
    sort.mockRestore();
    expect(long).toBe(1);
  });

  it('does not take a missing target as a tangent for another missing one', () => {
    const tangent = () => {
      const h = harness(
        [move(1000, 2, 0), move(1100, 2, 100), move(1150, 3, 0)],
        { cursor: { smooth: true } },
      );
      h.nodes.set(2, h.element());
      h.frameAt(1000);
      h.nodes.delete(2);
      h.frameAt(1050);
      return h.left();
    };
    // with no control point after the segment, its end is its own tangent
    expect(tangent()).toBeCloseTo(
      pos([s(1000, 0, 0, 2), s(1100, 100, 0, 2)], 1050)!.x,
      6,
    );
  });

  it('does not blend samples across a full snapshot', () => {
    const page = {
      type: EventType.FullSnapshot,
      timestamp: 1100,
      data: {},
    } as unknown as eventWithTime;
    const h = harness([move(1000, 3, 0), page, move(1200, 3, 100)], {
      cursor: { smooth: true },
    });
    h.nodes.set(3, h.element());
    h.frameAt(1000);
    h.frameAt(1050);
    expect(h.left()).toBe(0);
  });

  it('stops moving the cursor when the player pauses without a Pause event', () => {
    const h = harness([click(1000, 2, 100), move(1200, 2, 200)], {
      cursor: { smooth: true },
    });
    h.nodes.set(2, h.element());
    h.frameAt(1000);
    // a stylesheet that loads late pauses the player machine directly
    h.setPlayer('paused');
    h.frameAt(1150);
    expect(h.left()).toBe(100);
  });

  it('restores the halo after a seek back', () => {
    const h = harness([move(1000, 3, 0), move(1100, 3, 500)], {
      cursor: { smooth: true },
    });
    h.nodes.set(3, h.element());
    for (const t of [1000, 1050, 1100]) h.frameAt(t);
    expect(Number(h.scales[h.scales.length - 1])).toBeLessThan(1);
    h.setTime(1000);
    h.emit(ReplayerEvents.Start);
    h.frameAt(1000);
    expect(h.scales[h.scales.length - 1]).toBe('1.00');
  });
});

describe('cursor sampling', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  it('retires cursor samples without moving the buffer each frame', () => {
    const events: eventWithTime[] = [];
    for (let t = 1000; t < 1000 + 3000 * 10; t += 10)
      events.push(move(t, 3, t));
    const h = harness(events, { cursor: { smooth: true } });
    h.nodes.set(3, h.element());
    const shift = vi.spyOn(Array.prototype, 'shift');
    for (let t = 1000; t < 1000 + 3000 * 10; t += 50) h.frameAt(t);
    const long = shift.mock.instances.filter(
      (a) => (a as unknown[]).length > 100,
    ).length;
    shift.mockRestore();
    expect(long).toBe(0);
    expect(h.left()).toBeGreaterThan(30000);
  });

  it('measures at Flush a seek sample whose target Flush creates', () => {
    const events = [click(1000, 3, 20)];
    const h = harness(events, { cursor: { smooth: true } });
    const frame = {
      left: 300,
      clientHeight: 100,
      ownerDocument: {},
      getBoundingClientRect() {
        return { x: this.left, y: 0, height: 100 };
      },
    };
    // the seek casts the click before Flush creates its iframe target
    h.setSeeking(true);
    h.cast(events[0], 1100);
    h.nodes.set(3, { ownerDocument: { defaultView: { frameElement: frame } } });
    h.emit(ReplayerEvents.Flush);
    h.setSeeking(false);
    frame.left = 100; // the viewer scrolls the parent while paused
    h.emit(ReplayerEvents.Start);
    h.frameAt(1100);
    expect(h.left()).toBe(320);
  });

  it('does not blend samples on two different documents', () => {
    const h = harness([move(1000, 1, 20), move(1100, 2, 120)], {
      cursor: { smooth: true },
    });
    h.nodes.set(1, { ownerDocument: null });
    h.nodes.set(2, { ownerDocument: null });
    h.frameAt(1000);
    h.frameAt(1050);
    expect(h.left()).toBe(20);
  });
});

describe('SmoothReplay in a nested iframe', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A target inside an iframe whose left edge the test can move. */
  const framed = () => {
    const frame = {
      left: 300,
      clientHeight: 100,
      ownerDocument: {},
      getBoundingClientRect() {
        return { x: this.left, y: 0, height: 100 };
      },
    };
    return {
      frame,
      node: { ownerDocument: { defaultView: { frameElement: frame } } },
    };
  };

  it('measures each sample of a move batch at its own move', () => {
    const batch = move(1100, 3, 20, [{ x: 0, timeOffset: -100 }]);
    const h = harness([batch], { cursor: { smooth: true } });
    const { frame, node } = framed();
    h.nodes.set(3, node);
    h.cast(batch, 1000);
    h.frameAt(1000);
    expect(h.left()).toBe(300);
    frame.left = 100; // the parent page scrolls the iframe
    // Halfway between 300 and the next sample at 100 + 20.
    h.frameAt(1050);
    expect(h.left()).toBeCloseTo(210, 6);
    h.runActions(1100);
    h.frameAt(1100);
    expect(h.left()).toBe(120);
  });

  it('measures samples cast while seeking after Flush updates the page', () => {
    const events = [click(1000, 3, 20)];
    const h = harness(events, { cursor: { smooth: true } });
    const { frame, node } = framed();
    h.nodes.set(3, node);
    // A seek to 1100 casts the click before Flush applies the mutation that
    // moves the iframe to 100.
    h.setSeeking(true);
    h.cast(events[0], 1100);
    frame.left = 100;
    h.emit(ReplayerEvents.Flush);
    h.setSeeking(false);
    h.emit(ReplayerEvents.Start);
    h.frameAt(1100);
    expect(h.left()).toBe(120);
  });

  it('measures a past event added while paused when it is cast', () => {
    const events = [click(1000, 3, 20)];
    const h = harness(events, { cursor: { smooth: true } });
    const { frame, node } = framed();
    h.nodes.set(3, node);
    // the timer is stopped while paused, and addEvent casts the past event
    h.setSeeking(true);
    h.cast(events[0], 1100, 'catch-up');
    h.setSeeking(false);
    frame.left = 100;
    h.emit(ReplayerEvents.Flush);
    h.emit(ReplayerEvents.Start);
    h.frameAt(1100);
    expect(h.left()).toBe(320);
  });

  it('measures samples again after a seek back', () => {
    const events = [click(1000, 3, 0), click(1200, 3, 50)];
    const h = harness(events, { cursor: { smooth: true } });
    const { frame, node } = framed();
    h.nodes.set(3, node);
    h.frameAt(1000);
    expect(h.left()).toBe(300);
    h.frameAt(1300);
    frame.left = 100;
    h.emit(ReplayerEvents.PlayBack);
    h.setTime(900);
    h.emit(ReplayerEvents.Start);
    h.frameAt(1000);
    expect(h.left()).toBe(100);
  });

  it('measures samples again when playing after the end', () => {
    const events = [click(1000, 3, 0), click(1200, 3, 50)];
    const h = harness(events, { cursor: { smooth: true } });
    const { frame, node } = framed();
    h.nodes.set(3, node);
    h.frameAt(1000);
    expect(h.left()).toBe(300);
    h.frameAt(1300);
    h.emit(ReplayerEvents.Finish);
    frame.left = 100;
    // play(0) after the end sends no PlayBack.
    h.setTime(0);
    h.emit(ReplayerEvents.Start);
    h.frameAt(1000);
    expect(h.left()).toBe(100);
  });
});

describe('Replayer', () => {
  it('draws the tail from the smoothing mode in effect', () => {
    const drawMouseTail = vi.fn();
    // the nested option changed without setConfig, so smoothing is still off
    const fake = {
      config: { cursor: { smooth: true } },
      smooth: { mode: { cursor: false, scroll: false } },
      mirror: { getNode: () => ({}) },
      iframe: {},
      mouse: { style: {} },
      drawMouseTail,
      hoverElements: () => undefined,
    };
    (
      Replayer.prototype as unknown as {
        moveAndHover(...args: unknown[]): void;
      }
    ).moveAndHover.call(fake, 10, 10, 1, false, {});
    expect(drawMouseTail).toHaveBeenCalled();
  });

  it('passes added events to the smoothing after the player takes them', () => {
    const order: string[] = [];
    const first = move(1000, 1, 100);
    const added = move(1200, 2, 200);
    const events = [first];
    const fake = {
      config: {},
      service: { state: { context: { events, baselineTime: 1000 } } },
      getCurrentTime: () => 100,
      isStalled: () => false,
      registerEvent: () => order.push('registered'),
      getCastFn: () => () => undefined,
      timer: {},
      smooth: {
        added: (event: unknown) =>
          order.push(events.includes(event as never) ? 'added' : 'missing'),
      },
    };
    fake.service.state.context = Object.assign(fake.service.state.context, {
      timer: {
        isActive: () => true,
        addAction: () => order.push('scheduled'),
      },
    });
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    Replayer.prototype.addEvent.call(fake, added);
    expect(order).toEqual(['registered', 'scheduled', 'added']);
  });
});
