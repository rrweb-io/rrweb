import { vi } from 'vitest';
import { Timer } from '../src/replay/timer';

describe('replay timer queue', () => {
  let now: number;
  let frames: Map<number, FrameRequestCallback>;

  function advance(ms: number) {
    now += ms;
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach((callback) => callback(now));
  }

  beforeEach(() => {
    now = 0;
    frames = new Map();
    let id = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++id, callback);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('searches only pending actions when callbacks insert overdue and equal delays', () => {
    const log: string[] = [];
    const timer = new Timer([], { speed: 1 });
    const add = (delay: number, label: string) =>
      timer.addAction({ delay, doAction: () => log.push(label) });
    add(1, 'first');
    timer.addAction({
      delay: 2,
      doAction() {
        expect(timer.hasUpcomingActions()).toBe(true);
        add(0, 'late');
        add(3, 'equal');
        add(4, 'last');
      },
    });
    add(3, 'original');
    add(4, 'tail');
    timer.start();
    advance(2);
    expect(log).toEqual(['first', 'late']);
    advance(2);
    expect(log).toEqual(['first', 'late', 'original', 'equal', 'tail', 'last']);
  });

  it('resets on clear from a callback and restarts without stale work', () => {
    const timer = new Timer([], { speed: 1 });
    const stale = vi.fn();
    timer.addAction({ delay: 1, doAction: () => timer.clear() });
    timer.addAction({ delay: 1, doAction: stale });
    timer.start();
    advance(1);
    expect(timer.isActive()).toBe(false);
    expect(timer.hasUpcomingActions()).toBe(false);
    expect(frames.size).toBe(0);
    const fresh = vi.fn();
    timer.addAction({ delay: 2, doAction: fresh });
    timer.start();
    advance(1);
    expect(fresh).not.toHaveBeenCalled();
    timer.setSpeed(2);
    advance(1);
    expect(fresh).toHaveBeenCalledOnce();
    expect(stale).not.toHaveBeenCalled();
  });

  it('can refill from the last callback and wake after live exhaustion', () => {
    const onExhausted = vi.fn();
    const timer = new Timer([], { speed: 1, onExhausted });
    const next = vi.fn();
    timer.addAction({
      delay: 1,
      doAction() {
        expect(timer.hasUpcomingActions()).toBe(false);
        timer.addAction({ delay: 1, doAction: next });
      },
    });
    timer.start();
    advance(1);
    expect(next).toHaveBeenCalledOnce();
    expect(onExhausted).toHaveBeenCalledOnce();
    expect(frames.size).toBe(0);
    expect(timer.isActive()).toBe(true);
    advance(10);
    timer.updateLiveTime();
    expect(timer.timeOffset).toBe(11);
    timer.addAction({ delay: 12, doAction: next });
    expect(frames.size).toBe(1);
    advance(1);
    expect(next).toHaveBeenCalledTimes(2);
    expect(timer.hasUpcomingActions()).toBe(false);
  });

  it('releases consumed callbacks and bounds storage during continuous playback', () => {
    const seen: number[] = [];
    const action = (delay: number) => ({
      delay,
      doAction: () => seen.push(delay),
    });
    const queue = Array.from({ length: 2048 }, (_, i) => action(i + 1));
    const timer = new Timer(queue, { speed: 1 });
    timer.start();
    advance(1);
    expect(queue[0]).toBeUndefined();
    advance(1023);
    expect(queue).toHaveLength(1024);
    for (let i = 2049; i <= 6144; i++) {
      timer.addAction(action(i));
      advance(1);
    }
    expect(queue).toHaveLength(1024);
    advance(1024);
    expect(seen).toEqual(Array.from({ length: 6144 }, (_, i) => i + 1));
    expect(queue).toHaveLength(0);
  });
});
