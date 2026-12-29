// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  EventType,
  IncrementalSource,
  MouseInteractions,
  ReplayerEvents,
} from '@rrweb/types';
import type { eventWithTime } from '@rrweb/types';
import { Replayer } from '../../src/replay';

let player: Replayer;
beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'performance',
      'setTimeout',
      'clearTimeout',
    ],
  });
});
afterEach(() => {
  player?.destroy();
  vi.useRealTimers();
});

const click = (timestamp: number): eventWithTime => ({
  type: EventType.IncrementalSnapshot,
  timestamp,
  data: {
    source: IncrementalSource.MouseInteraction,
    type: MouseInteractions.Click,
    id: -1,
    x: 1,
    y: 1,
  },
});

const custom = (timestamp: number): eventWithTime => ({
  type: EventType.Custom,
  timestamp,
  data: { tag: 'custom', payload: {} },
});

it('recomputes inactivity on play, seek and tempo changes and holds it through a pause', () => {
  player = new Replayer(
    [click(10000), click(130000), click(131000), click(300000)],
    { skipInactive: true },
  );
  player.play(20000);
  expect(player.speedService.state.value).toBe('skipping');
  player.setConfig({ speed: 2 });
  expect(player.speedService.state.value).toBe('skipping');
  // At 16x the threshold is 160 s, longer than this 120 s gap.
  player.setConfig({ speed: 16 });
  expect(player.speedService.state.value).toBe('normal');
  player.setConfig({ speed: 2 });
  expect(player.speedService.state.value).toBe('skipping');
  player.play(120500);
  expect(player.speedService.state.context.timer.speed).toBe(2);
  player.play(125000);
  expect(player.speedService.state.value).toBe('skipping');
  // An in-place pause freezes the skip and holds the playhead; resuming in
  // the gap keeps skipping.
  player.pause();
  expect(player.speedService.state.value).toBe('skipping');
  const pausedAt = player.getCurrentTime();
  vi.advanceTimersByTime(1000);
  expect(player.getCurrentTime()).toBe(pausedAt);
  player.play(player.getCurrentTime());
  expect(player.speedService.state.value).toBe('skipping');
});

it('casts every interaction due in a frame before skipping', () => {
  const first = click(10000);
  const second = click(10010);
  player = new Replayer([custom(9000), first, second, click(130000)], {
    skipInactive: true,
  });
  // A cast is reported after its skip decision, so the order shows which
  // cast started the skip: it must be the second click's.
  const order: string[] = [];
  player.on(ReplayerEvents.EventCast, (event) => {
    if (event === first) order.push('first');
    if (event === second) order.push('second');
  });
  player.on(ReplayerEvents.SkipStart, () => order.push('skip'));
  player.play(1000);
  vi.advanceTimersByTime(16);
  expect(order).toEqual(['first', 'skip', 'second']);
  expect(player.speedService.state.value).toBe('skipping');
});

it('keeps the inactivity threshold at speeds below 1x', () => {
  // Gaps at the default 10 s threshold and 1 ms above it.
  player = new Replayer([click(10000), click(20000), click(30001)], {
    skipInactive: true,
    speed: 0.25,
  });
  player.play(1000);
  expect(player.speedService.state.value).toBe('normal');
  player.play(11000);
  expect(player.speedService.state.value).toBe('skipping');
});

it('skips the gap after interactions that share a timestamp', () => {
  player = new Replayer(
    [custom(9000), click(10000), click(10000), click(130000)],
    { skipInactive: true },
  );
  player.play(1000);
  vi.advanceTimersByTime(16);
  expect(player.speedService.state.value).toBe('skipping');
});

it('resumes skipping once playback passes a resolved stall marker', async () => {
  const marker = custom(11000);
  let resolved = false;
  player = new Replayer([custom(10000), marker, click(3_610_000)], {
    skipInactive: true,
  });
  player.addStallController({
    registerEvent() {},
    isStallMarker: (event) => event === marker && !resolved,
    stallOnPlay: () => false,
    stallOnPause: () => false,
  });
  player.play(0);
  resolved = true;
  await vi.advanceTimersByTimeAsync(1100);
  expect(player.isStalled()).toBe(false);
  expect(player.speedService.state.value).toBe('skipping');
});

it('skips toward an interaction appended right after a skip lands', () => {
  player = new Replayer([click(10000), click(130103)], { skipInactive: true });
  player.play(120000);
  vi.advanceTimersByTime(64);
  expect(player.getCurrentTime()).toBeGreaterThanOrEqual(120103);
  player.addEvent(click(250000));
  expect(player.speedService.state.value).toBe('skipping');
});

it('treats a marker removed from the events as resolved', async () => {
  const marker = custom(11000);
  player = new Replayer([custom(10000), marker, click(3_610_000)], {
    skipInactive: true,
  });
  player.addStallController({
    registerEvent() {},
    isStallMarker: (event) => event === marker,
    stallOnPlay: () => false,
    stallOnPause: () => false,
  });
  player.play(0);
  player.events.splice(player.events.indexOf(marker), 1);
  await vi.advanceTimersByTimeAsync(1100);
  expect(player.isStalled()).toBe(false);
  expect(player.speedService.state.value).toBe('skipping');
});

it('does not skip the inactivity after the last interaction', () => {
  player = new Replayer([click(10000), custom(130000)], { skipInactive: true });
  player.play(20000);
  expect(player.speedService.state.value).toBe('normal');
});

it('casts an interaction at the seek position before skipping past it', () => {
  const second = click(130000);
  player = new Replayer([click(10000), second, click(250000)], {
    skipInactive: true,
  });
  const onEventCast = vi.fn();
  player.on(ReplayerEvents.EventCast, onEventCast);
  player.play(120000);
  vi.advanceTimersByTime(16);
  expect(onEventCast).toHaveBeenCalledWith(second);
  expect(player.speedService.state.value).toBe('skipping');
});

it('finishes after a late append that does not change the recording end', () => {
  player = new Replayer([click(10000), click(130103)], {
    skipInactive: true,
    speed: 4,
  });
  const onFinish = vi.fn();
  player.on(ReplayerEvents.Finish, onFinish);
  player.play(120000);
  vi.advanceTimersByTime(16);

  player.addEvent(custom(130102));
  vi.advanceTimersByTime(51);

  expect(player.service.state.value).toBe('paused');
  expect(onFinish).toHaveBeenCalledTimes(1);
});

it('keeps normal speed after a scroll that follows the final mouse batch cast', () => {
  const scroll: eventWithTime = {
    type: EventType.IncrementalSnapshot,
    timestamp: 110000,
    data: { source: IncrementalSource.Scroll, id: -1, x: 0, y: 100 },
  };
  const finalBatch: eventWithTime = {
    type: EventType.IncrementalSnapshot,
    timestamp: 125000,
    data: {
      source: IncrementalSource.MouseMove,
      positions: [
        { id: -1, x: 0, y: 0, timeOffset: -20000 },
        { id: -1, x: 5, y: 5, timeOffset: -10000 },
        { id: -1, x: 10, y: 10, timeOffset: 0 },
      ],
    },
  };
  player = new Replayer([custom(10000), scroll, finalBatch], {
    skipInactive: true,
  });
  const onCast = vi.fn();
  const onSkipStart = vi.fn();
  const onFinish = vi.fn();
  player.on(ReplayerEvents.EventCast, onCast);
  player.on(ReplayerEvents.SkipStart, onSkipStart);
  player.on(ReplayerEvents.Finish, onFinish);

  player.play(94000);
  vi.advanceTimersByTime(1200);
  expect(onCast).toHaveBeenCalledWith(finalBatch);
  expect(onCast).not.toHaveBeenCalledWith(scroll);
  expect(player.timer.speed).toBe(1);

  vi.advanceTimersByTime(5500);
  expect(onCast).toHaveBeenCalledWith(scroll);
  expect(onSkipStart).toHaveBeenCalledTimes(1);
  expect(player.timer.speed).toBe(1);
  expect(player.getCurrentTime()).toBeLessThan(105000);
  expect(onFinish).not.toHaveBeenCalled();

  vi.advanceTimersByTime(15000);
  expect(onFinish).toHaveBeenCalledTimes(1);
});

it('measures the gap from a late interaction applied behind the playhead', () => {
  player = new Replayer([click(10000), click(35000)], { skipInactive: false });
  player.play(20000);
  player.addEvent(click(29000));
  // From 29 s to 35 s is too short to skip; from 10 s it would not be.
  player.setConfig({ skipInactive: true });
  expect(player.speedService.state.value).toBe('normal');
});

it('keeps skipping when the current speed is set again', () => {
  player = new Replayer([click(10000), click(130000)], { skipInactive: true });
  const onSkipStart = vi.fn();
  const onSkipEnd = vi.fn();
  player.on(ReplayerEvents.SkipStart, onSkipStart);
  player.on(ReplayerEvents.SkipEnd, onSkipEnd);
  player.play(20000);
  player.setConfig({ speed: 1 });
  // The same skip resumes without being announced again.
  expect(onSkipStart).toHaveBeenCalledTimes(1);
  expect(onSkipEnd).not.toHaveBeenCalled();
  expect(player.speedService.state.value).toBe('skipping');
  vi.advanceTimersByTime(16);
  expect(player.getCurrentTime()).toBeGreaterThan(20016);
  // A speed whose threshold is longer than this gap ends the skip, which is
  // announced although the speed setting already left the skip state.
  player.setConfig({ speed: 16 });
  expect(player.speedService.state.value).toBe('normal');
  expect(onSkipEnd).toHaveBeenCalledTimes(1);
});

it('rechecks the skip when a late interaction shrinks the gap', () => {
  player = new Replayer([click(10000), click(35000)], { skipInactive: true });
  player.play(20000);
  expect(player.speedService.state.value).toBe('skipping');
  player.addEvent(click(29000));
  // Six seconds to the click at 35 s is below the threshold.
  expect(player.speedService.state.value).toBe('normal');
});

it('starts the gap at the interaction that ran last before a seek', () => {
  // The batch is stamped after the click but ran before it.
  const batch: eventWithTime = {
    type: EventType.IncrementalSnapshot,
    timestamp: 110100,
    data: {
      source: IncrementalSource.MouseMove,
      positions: [
        { id: -1, x: 0, y: 0, timeOffset: -200 },
        { id: -1, x: 5, y: 5, timeOffset: 0 },
      ],
    },
  };
  player = new Replayer([custom(10000), click(110000), batch, click(250000)], {
    skipInactive: true,
  });
  player.play(110000);
  // From the click at 110 s to the one at 250 s.
  expect(player.speedService.state.value).toBe('skipping');
});
