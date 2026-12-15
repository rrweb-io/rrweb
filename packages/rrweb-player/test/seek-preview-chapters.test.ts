// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import { EventType } from '@rrweb/types';
import Player from '../src/main';

const start = 1_700_000_000_000;
let player: Player | undefined;
afterEach(() => {
  player?.$destroy();
  document.body.replaceChildren();
});

it('titles the seek preview with the chapter, not another marker there', async () => {
  const meta = (timestamp: number) => ({
    type: EventType.Meta,
    timestamp,
    data: { href: 'https://example.com', width: 800, height: 400 },
  });
  const target = document.body.appendChild(document.createElement('div'));
  player = new Player({
    target,
    props: {
      events: [meta(start), meta(start + 10_000)],
      autoPlay: false,
      features: {
        timeline: {
          seekPreview: true,
          markers: {
            kinds: { chapter: { label: 'Chapter', display: 'chapter' } },
            items: [
              {
                id: 'c',
                timeOffset: 0,
                endOffset: 6000,
                text: 'Intro',
                kind: 'chapter',
              },
              // A range starting later, inside the chapter.
              { id: 'r', timeOffset: 4000, endOffset: 5000, text: 'Bug' },
            ],
          },
        },
      },
    },
  });
  await tick();
  const track = target.querySelector<HTMLElement>('.rr-progress')!;
  vi.spyOn(track, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 1000, 12),
  );
  track.dispatchEvent(
    new PointerEvent('pointermove', { clientX: 450, pointerType: 'mouse' }),
  );
  await tick();
  expect(target.querySelector('.rr-seek-preview__title')?.textContent).toBe(
    'Intro',
  );
});
