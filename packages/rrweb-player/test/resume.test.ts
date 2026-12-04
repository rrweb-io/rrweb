// @vitest-environment happy-dom
import { EventType, IncrementalSource, MouseInteractions } from '@rrweb/types';
import type { eventWithTime } from '@rrweb/types';
import { tick } from 'svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Player from '../src/Player.svelte';

// A minute of inactivity ends with a click, then two seconds of playback.
const events: eventWithTime[] = [
  {
    type: EventType.Meta,
    timestamp: 10000,
    data: { href: 'https://example.com', width: 800, height: 400 },
  },
  {
    type: EventType.IncrementalSnapshot,
    timestamp: 70000,
    data: {
      source: IncrementalSource.MouseInteraction,
      type: MouseInteractions.Click,
      id: -1,
      x: 1,
      y: 1,
    },
  },
  {
    type: EventType.Custom,
    timestamp: 72000,
    data: { tag: 'end', payload: {} },
  },
];
let target: HTMLDivElement;
let player: Player;

function mount(props: Record<string, unknown>) {
  target = document.createElement('div');
  document.body.append(target);
  player = new Player({
    target,
    props: { events, autoPlay: false, skipInactive: true, ...props },
  });
}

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
  player?.$destroy();
  target?.remove();
  vi.useRealTimers();
});

it('resumes exactly where a pause during a skip stopped', async () => {
  mount({});
  await tick();
  const replayer = player.getReplayer();
  let pausedAt: number | undefined;
  // Pausing as an event is cast, before the controller samples the time for
  // that frame, leaves its time a frame behind.
  replayer.on('event-cast', () => {
    if (pausedAt !== undefined) return;
    player.pause();
    pausedAt = replayer.getCurrentTime();
  });
  player.play();
  for (let i = 0; i < 400 && pausedAt === undefined; i++)
    vi.advanceTimersByTime(16);
  await tick();
  expect(pausedAt).toBeGreaterThan(0);
  player.play();
  expect(replayer.getCurrentTime()).toBe(pausedAt);
});

it('resumes from where the replayer was positioned directly', async () => {
  mount({});
  await tick();
  const replayer = player.getReplayer();
  replayer.pause(30000);
  player.play();
  expect(replayer.getCurrentTime()).toBe(30000);
});

it('resumes a position a stall controller held before it started', async () => {
  mount({});
  await tick();
  const replayer = player.getReplayer();
  replayer.addStallController({
    registerEvent() {},
    isStallMarker: () => false,
    stallOnPlay: () => false,
    stallOnPause: (timeOffset) => {
      replayer.stall(timeOffset);
      return true;
    },
  });
  replayer.pause(30000);
  expect(replayer.isStalled()).toBe(true);
  player.play();
  expect(replayer.getCurrentTime()).toBe(30000);
});
