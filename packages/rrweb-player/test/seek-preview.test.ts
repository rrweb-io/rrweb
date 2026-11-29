// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import SeekPreview from '../src/components/SeekPreview.svelte';

let preview: SeekPreview | undefined;
afterEach(() => {
  preview?.$destroy();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('observes a box that appears after the line was drawn', async () => {
  const observed: Element[] = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(target: Element) {
        observed.push(target);
      }
      unobserve() {}
      disconnect() {}
    },
  );
  const track = document.body.appendChild(document.createElement('div'));
  preview = new SeekPreview({
    target: track,
    props: { time: 1000, position: 0.5, showTime: false },
  });
  await tick();
  expect(track.querySelector('.rr-seek-preview__box')).toBeNull();
  preview.$set({ title: { kind: 'chapter', text: 'Intro' } });
  await tick();
  const box = track.querySelector('.rr-seek-preview__box');
  expect(box).not.toBeNull();
  expect(observed).toContain(box);
});
