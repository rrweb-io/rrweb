// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import { EventType } from '@rrweb/types';

const keys = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../src/timeline-markers', async (importOriginal) => {
  const actual = await importOriginal<
    typeof import('../src/timeline-markers')
  >();
  return {
    ...actual,
    markerKey: (...args: Parameters<typeof actual.markerKey>) => {
      keys.calls++;
      return actual.markerKey(...args);
    },
  };
});
import Player from '../src/main';

const start = 1_700_000_000_000;
let player: Player | undefined;
afterEach(() => {
  player?.$destroy();
  document.body.replaceChildren();
});

it('updates nothing for chapters while the playhead stays in one', async () => {
  const meta = (timestamp: number) => ({
    type: EventType.Meta,
    timestamp,
    data: { href: 'https://example.com', width: 800, height: 400 },
  });
  const target = document.body.appendChild(document.createElement('div'));
  player = new Player({
    target,
    props: {
      events: [meta(start), meta(start + 500_000)],
      autoPlay: false,
      features: {
        toolbar: true,
        timeline: {
          markers: {
            kinds: { chapter: { label: 'Chapter', display: 'chapter' } },
            items: Array.from({ length: 500 }, (_, i) => ({
              id: String(i),
              timeOffset: i * 1000,
              endOffset: i * 1000 + 1000,
              text: `Chapter ${i}`,
              kind: 'chapter',
            })),
          },
        },
      },
    },
  });
  await tick();
  player.goto(250_100, false);
  await tick();
  keys.calls = 0;
  player.goto(250_600, false);
  await tick();
  expect(keys.calls).toBeLessThan(5);
});
