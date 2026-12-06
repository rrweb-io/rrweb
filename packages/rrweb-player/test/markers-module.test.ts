// @vitest-environment happy-dom
import { EventType } from '@rrweb/types';
import type { eventWithTime } from '@rrweb/types';
import { tick } from 'svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RRwebPlayerOptions } from '../src/types';

vi.mock('../src/advanced-features', () => import('../src/core-features'));
const { default: Player } = await import('../src/main');
const { markers } = await import('../src/markers');

const events: eventWithTime[] = [
  {
    type: EventType.Meta,
    timestamp: 10000,
    data: { href: 'https://example.com', width: 800, height: 400 },
  },
  {
    type: EventType.Annotation,
    timestamp: 12000,
    data: { type: 'timelineMarker', text: 'Recorded note' },
  },
  {
    type: EventType.Custom,
    timestamp: 20000,
    data: { tag: 'end', payload: {} },
  },
];
let target: HTMLDivElement;
let player: InstanceType<typeof Player> | undefined;

function mount(
  features: RRwebPlayerOptions['props']['features'] = {},
  modules: RRwebPlayerOptions['modules'] = {},
) {
  player = new Player({
    target,
    modules,
    props: { events, autoPlay: false, features },
  });
  return player;
}

beforeEach(() => {
  target = document.createElement('div');
  document.body.append(target);
});
afterEach(() => {
  player?.$destroy();
  player = undefined;
  target.remove();
});

const item = { id: 'a', timeOffset: 3000, text: 'Host marker' };
const enabled = [
  {
    name: 'markers',
    shown: 'button[aria-label^="Timeline marker: Host marker"]',
    timeline: { markers: { items: [item] } },
  },
  {
    name: 'selection',
    shown: '.rr-timeline-markers__rows-content',
    timeline: { selection: { onCreate() {} } },
  },
  {
    name: 'selection tracks',
    shown: '[data-rr-selection-track="a"] .rr-timeline-markers',
    timeline: { selectionTracks: [{ id: 'a', label: 'A', items: [item] }] },
  },
];

it.each(enabled)(
  'asks for the markers import when $name are turned on without it',
  ({ timeline }) => {
    expect(() => mount({ timeline })).toThrow('rrweb-player/markers');
    const plain = mount();
    expect(() => plain.$set({ features: { timeline } })).toThrow(
      'rrweb-player/markers',
    );
    expect(() => plain.setTimelineMarkers([item])).toThrow(
      'rrweb-player/markers',
    );
  },
);

it.each(enabled)('shows $name with the import', async ({ timeline, shown }) => {
  mount({ timeline }, { markers });
  await tick();
  expect(target.querySelector(shown)).not.toBeNull();
});

it('keeps recorded text markers without the import', async () => {
  const plain = mount();
  await tick();
  expect(target.querySelector('.rr-timeline-markers')).toBeNull();
  expect(target.querySelector('.rr-progress__handler--markers')).toBeNull();
  const marker = target.querySelector<HTMLButtonElement>(
    'button[aria-label="Timeline marker: Recorded note"]',
  )!;
  const panel = () => target.querySelector('[role="dialog"]');
  expect(panel()?.textContent).toContain('Recorded note');
  expect(marker.parentElement!.style.left).toBe('20%');
  marker.click();
  expect(plain.getReplayer().getCurrentTime()).toBe(2000);
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  await tick();
  expect(panel()).toBeNull();
});
