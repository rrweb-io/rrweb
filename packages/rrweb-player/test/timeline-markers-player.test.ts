// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import { EventType } from '@rrweb/types';
import type { eventWithTime } from '@rrweb/types';
import { Replayer } from '@rrweb/replay';
import Player from '../src/main';
import CaptionsCoveredProbe from './fixtures/CaptionsCoveredProbe.svelte';
import type { TimelineMarkerSelection } from '../src/types';

const start = 1700000000000;
const recording: eventWithTime[] = [
  {
    type: EventType.Meta,
    timestamp: start,
    data: { href: 'https://example.com', width: 800, height: 400 },
  },
  {
    type: EventType.Annotation,
    timestamp: start + 2000,
    data: { type: 'timelineMarker', text: 'Recorded' },
  },
  {
    type: EventType.Custom,
    timestamp: start + 10000,
    data: { tag: 'end', payload: {} },
  },
];
let player: Player;
let target: HTMLDivElement;
async function mount(props = {}) {
  target = document.createElement('div');
  document.body.append(target);
  player = new Player({
    target,
    props: {
      events: recording,
      autoPlay: false,
      skipInactive: false,
      ...props,
    },
  });
  await tick();
  return player;
}
function button(text: string) {
  const found = [...target.querySelectorAll<HTMLButtonElement>('button')].find(
    (el) => el.getAttribute('aria-label') === `Timeline marker: ${text}`,
  );
  if (!found) throw new Error(`Missing marker ${text}`);
  return found;
}
/** A marker's button, opening the stacks one by one until it shows. */
async function reach(text: string) {
  const find = () =>
    [...target.querySelectorAll<HTMLButtonElement>('button')].find(
      (el) => el.getAttribute('aria-label') === `Timeline marker: ${text}`,
    );
  for (const stack of [
    null,
    ...target.querySelectorAll<HTMLButtonElement>(
      '.rr-custom-event[aria-haspopup]',
    ),
  ]) {
    stack?.click();
    await tick();
    const found = find();
    if (found) return found;
  }
  throw new Error(`Missing marker ${text}`);
}
afterEach(() => {
  if (target?.isConnected) player?.$destroy();
  target?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('external timeline markers', () => {
  it('replaces external markers, preserves recorded events and stable focused buttons', async () => {
    const original = JSON.stringify(recording);
    await mount();
    player.setTimelineMarkers([{ id: 'one', timeOffset: 4000, text: 'First' }]);
    await tick();
    const first = button('First');
    first.focus();
    player.setTimelineMarkers([
      { id: 'one', timeOffset: 4500, text: 'Updated', color: 'red' },
    ]);
    await tick();
    expect(button('Updated')).toBe(first);
    expect(document.activeElement).toBe(first);
    expect(button('Recorded')).toBeTruthy();
    player.setTimelineMarkers([]);
    await tick();
    expect(target.textContent).not.toContain('Updated');
    expect(button('Recorded')).toBeTruthy();
    expect(JSON.stringify(recording)).toBe(original);
  });

  it('rejects invalid replacements atomically and copies supplied values', async () => {
    await mount();
    const markers = [{ id: 'one', timeOffset: 4000, text: 'Original' }];
    player.setTimelineMarkers(markers);
    markers[0].text = 'Mutated';
    await tick();
    expect(button('Original')).toBeTruthy();
    for (const timeOffset of [-1, NaN, Infinity]) {
      expect(() =>
        player.setTimelineMarkers([{ id: 'bad', timeOffset, text: 'Bad' }]),
      ).toThrow();
    }
    expect(() =>
      player.setTimelineMarkers([{ id: '', timeOffset: 1, text: 'Bad' }]),
    ).toThrow();
    expect(() => player.setTimelineMarkers([markers[0], markers[0]])).toThrow();
    await tick();
    expect(button('Original')).toBeTruthy();
  });

  it('notifies selection, preserves pause/play, and clamps default seeking', async () => {
    const selections: TimelineMarkerSelection[] = [];
    await mount({
      features: {
        timeline: {
          markers: {
            onSelect: (selection: TimelineMarkerSelection) =>
              selections.push(selection),
            items: [{ id: 'last', timeOffset: 12000, text: 'After end' }],
          },
        },
      },
    });
    button('Recorded').click();
    expect(player.getReplayer().getCurrentTime()).toBe(2000);
    expect(player.getReplayer().service.state.value).toBe('paused');
    expect(selections[0]).toMatchObject({
      source: 'recorded',
      timeOffset: 2000,
      text: 'Recorded',
      defaultPrevented: false,
    });
    (await reach('After end')).click();
    expect(player.getReplayer().getCurrentTime()).toBe(10000);
    expect(selections[1]).toMatchObject({
      source: 'external',
      id: 'last',
      timeOffset: 12000,
    });
    player.play();
    button('Recorded').click();
    expect(player.getReplayer().service.state.value).toBe('playing');
  });

  it('lets applications cancel default seeking and play with a lead-in', async () => {
    const selected = vi.fn((selection: TimelineMarkerSelection) => {
      selection.preventDefault();
      player.goto(Math.max(0, selection.timeOffset - 300), true);
    });
    await mount({
      features: {
        timeline: {
          markers: {
            items: [{ id: 'one', timeOffset: 4000, text: 'First' }],
            onSelect: selected,
          },
        },
      },
    });
    button('First').click();
    expect(selected).toHaveBeenCalledOnce();
    expect(player.getReplayer().service.state.value).toBe('playing');
    expect(player.getReplayer().getCurrentTime()).toBeGreaterThanOrEqual(3700);
    expect(player.getReplayer().getCurrentTime()).toBeLessThan(3800);
  });

  it('clears removed active IDs and does not accumulate regenerated markers', async () => {
    await mount({
      features: {
        timeline: {
          markers: {
            items: [
              { id: 'one', timeOffset: 4000, text: 'First' },
              { id: 'two', timeOffset: 6000, text: 'Second' },
            ],
          },
        },
      },
    });
    player.setActiveTimelineMarker('two');
    await tick();
    expect(button('Second').getAttribute('aria-current')).toBe('true');
    expect(button('First').getAttribute('aria-current')).toBeNull();
    player.setTimelineMarkers([{ id: 'one', timeOffset: 4000, text: 'First' }]);
    await tick();
    expect(target.querySelector('[aria-current="true"]')).toBeNull();
    for (let revision = 0; revision < 3; revision++)
      player.setTimelineMarkers([
        { id: 'one', timeOffset: 4000, text: 'First' },
      ]);
    await tick();
    expect(target.querySelectorAll('.rr-custom-event')).toHaveLength(3);
  });
});

it('regroups dense recorded/external markers on resize and keeps every member selectable', async () => {
  let resize = () => {};
  // The player observes its frame too; this is the markers' own observer.
  let disconnect = vi.fn();
  class TestResizeObserver implements ResizeObserver {
    constructor(callback: ResizeObserverCallback) {
      resize = () => callback([], this);
      disconnect = this.disconnect;
    }
    observe() {}
    unobserve() {}
    disconnect = vi.fn();
  }
  vi.stubGlobal('ResizeObserver', TestResizeObserver);
  const selected: TimelineMarkerSelection[] = [];
  await mount({
    features: {
      timeline: {
        markers: {
          onSelect: (selection: TimelineMarkerSelection) => {
            selected.push(selection);
            selection.preventDefault();
          },
        },
      },
    },
  });
  const layer = target.querySelector<HTMLElement>('.rr-timeline-markers')!;
  let width = 100;
  Object.defineProperty(layer, 'clientWidth', { get: () => width });
  player.setTimelineMarkers(
    Array.from({ length: 100 }, (_, i) => ({
      id: String(i),
      timeOffset: 2000 + i * 10,
      text: `Step ${i}`,
    })),
  );
  resize();
  await tick();
  // The dense group, plus the recording's 'end' event at its far end.
  expect(target.querySelectorAll('.rr-custom-event')).toHaveLength(3);
  player.goto(0, false);
  (await reach('Step 40')).click();
  expect(selected[0]).toMatchObject({
    source: 'external',
    id: '40',
    timeOffset: 2400,
  });
  expect(player.getReplayer().getCurrentTime()).toBe(0);
  (await reach('Step 99')).focus();
  width = 10000;
  resize();
  await tick();
  expect(target.querySelectorAll('.rr-custom-event')).toHaveLength(101);
  expect(document.activeElement).toBe(button('Step 99'));
  expect(button('Step 99').type).toBe('button');
  player.setTimelineMarkers([]);
  await tick();
  expect(document.activeElement).toBe(target.querySelector('[role="slider"]'));
  expect(button('Recorded')).toBeTruthy();
  player.$destroy();
  target.remove();
  expect(disconnect).toHaveBeenCalledOnce();
});

it('keeps external IDs separate from recorded IDs and safely renders plain text', async () => {
  const selected: TimelineMarkerSelection[] = [];
  await mount({
    features: {
      timeline: {
        markers: {
          onSelect: (selection: TimelineMarkerSelection) =>
            selected.push(selection),
        },
      },
    },
  });
  button('Recorded').click();
  const id = selected[0].id;
  player.setTimelineMarkers([
    {
      id,
      timeOffset: 4000,
      label: '<b>label</b>',
      text: '<img src=x onerror=alert(1)>',
    },
  ]);
  await tick();
  expect(button('Recorded')).toBeTruthy();
  target
    .querySelector<HTMLButtonElement>(
      '[aria-label="<b>label</b>: <img src=x onerror=alert(1)>"]',
    )!
    .focus();
  await tick();
  expect(target.querySelector('b, img')).toBeNull();
  expect(target.textContent).toContain('<img src=x onerror=alert(1)>');
  player.setTimelineMarkers([]);
  await tick();
  button('Recorded').click();
  expect(selected[1].id).toBe(id);
});

it('validates public $set markers synchronously and keeps later updates working', async () => {
  await mount({
    features: {
      timeline: {
        markers: {
          items: [{ id: 'one', timeOffset: 4000, text: 'Original' }],
          active: 'one',
        },
      },
    },
  });
  expect(() =>
    player.$set({
      showController: false,
      features: {
        timeline: {
          markers: {
            items: [{ id: 'bad', timeOffset: -1, text: 'Invalid' }],
          },
        },
      },
    }),
  ).toThrow(TypeError);
  await tick();
  expect(button('Original').getAttribute('aria-current')).toBe('true');
  const replacement = [{ id: 'two', timeOffset: 5000, text: 'Replacement' }];
  player.$set({
    features: {
      timeline: {
        markers: {
          items: replacement,
        },
      },
    },
  });
  replacement[0].text = 'Mutated';
  await tick();
  expect(button('Replacement')).toBeTruthy();
  expect(target.querySelector('[aria-current="true"]')).toBeNull();
  player.$set({
    features: {
      timeline: {
        markers: {
          items: [{ id: 'one', timeOffset: 4000, text: 'Returned' }],
        },
      },
    },
  });
  await tick();
  expect(button('Returned').getAttribute('aria-current')).toBeNull();
  player.$set({ showController: false });
  await tick();
  expect(target.querySelector('.rr-controller')).toBeNull();
  player.$set({ showController: true });
  await tick();
  expect(button('Returned')).toBeTruthy();
});

it('mounts and selects markers without ResizeObserver', async () => {
  vi.stubGlobal('ResizeObserver', undefined);
  await mount({
    features: {
      timeline: {
        markers: {
          items: [{ id: 'one', timeOffset: 4000, text: 'Fallback' }],
        },
      },
    },
  });
  button('Fallback').click();
  expect(player.getReplayer().getCurrentTime()).toBe(4000);
  player.setTimelineMarkers([
    { id: 'one', timeOffset: 5000, text: 'Updated fallback' },
  ]);
  await tick();
  button('Updated fallback').click();
  expect(player.getReplayer().getCurrentTime()).toBe(5000);
});

it('rejects sparse replacements atomically through both public update paths', async () => {
  await mount({
    features: {
      timeline: {
        markers: {
          items: [{ id: 'one', timeOffset: 4000, text: 'Original' }],
        },
      },
    },
  });
  const sparse = [{ id: 'bad', timeOffset: 3000, text: 'Missing' }];
  delete sparse[0];
  expect(() => player.setTimelineMarkers(sparse)).toThrow(TypeError);
  expect(() =>
    player.$set({
      features: {
        timeline: {
          markers: {
            items: sparse,
          },
        },
      },
    }),
  ).toThrow(TypeError);
  await tick();
  expect(button('Original')).toBeTruthy();
  player.setTimelineMarkers([
    { id: 'two', timeOffset: 5000, text: 'Recovered' },
  ]);
  player.$set({ width: 640 });
  await tick();
  expect(button('Recovered')).toBeTruthy();
  expect(target.querySelector<HTMLElement>('.rr-player')?.style.width).toBe(
    '640px',
  );
});

it('renders repeated recorded event objects and retains each occurrence when re-added', async () => {
  const selected: TimelineMarkerSelection[] = [];
  const repeatedEvents = [
    recording[0],
    recording[1],
    recording[1],
    recording[2],
  ];
  await mount({
    events: repeatedEvents,
    features: {
      timeline: {
        markers: {
          onSelect: (selection: TimelineMarkerSelection) =>
            selected.push(selection),
        },
      },
    },
  });
  const choices = () => [
    ...target.querySelectorAll<HTMLButtonElement>(
      'button.rr-custom-event__choice',
    ),
  ];
  const open = async () => {
    if (target.querySelector('[role="dialog"]')) return;
    target
      .querySelector<HTMLButtonElement>('.rr-custom-event[aria-haspopup]')!
      .click();
    await tick();
  };
  const pickEach = async () => {
    await open();
    const count = choices().length;
    for (let i = 0; i < count; i++) {
      await open();
      choices()[i].click();
      await tick();
    }
  };
  await open();
  expect(choices()).toHaveLength(2);
  await pickEach();
  expect(new Set(selected.map(({ id }) => id)).size).toBe(2);
  const firstIds = selected.map(({ id }) => id);
  player.addEvent(recording[1]);
  await vi.waitFor(async () => {
    await open();
    expect(choices()).toHaveLength(3);
  });
  selected.length = 0;
  await pickEach();
  expect(new Set(selected.map(({ id }) => id)).size).toBe(3);
  expect(selected.slice(0, 2).map(({ id }) => id)).toEqual(firstIds);
  expect(selected.every(({ source }) => source === 'recorded')).toBe(true);
  expect(repeatedEvents.filter((event) => event === recording[1])).toHaveLength(
    2,
  );
});

describe('features.timeline.markers', () => {
  const tick_ = (text: string) =>
    button(text).querySelector<HTMLElement>('.rr-custom-event__tick')!;
  const left = (text: string) =>
    button(text).closest<HTMLElement>('.rr-custom-event-container')!.style.left;

  it('colors markers from markers.color, then the timelineMarkerColor prop', async () => {
    await mount({
      timelineMarkerColor: 'rgb(0, 128, 0)',
      features: {
        timeline: {
          markers: { items: [{ id: 'one', timeOffset: 4000, text: 'Host' }] },
        },
      },
    });
    expect(tick_('Recorded').style.background).toBe('rgb(0, 128, 0)');
    player.$set({
      features: {
        timeline: {
          markers: {
            color: 'rgb(255, 0, 0)',
            items: [{ id: 'one', timeOffset: 4000, text: 'Host' }],
          },
        },
      },
    });
    await tick();
    expect(tick_('Recorded').style.background).toBe('rgb(255, 0, 0)');
    expect(tick_('Host').style.background).toBe('rgb(255, 0, 0)');
  });

  it('hides every marker with the toolbar markers setting, and shows them again', async () => {
    await mount({
      features: {
        toolbar: true,
        timeline: {
          markers: { items: [{ id: 'one', timeOffset: 4000, text: 'Host' }] },
        },
      },
    });
    target
      .querySelector<HTMLButtonElement>('[aria-label="Timeline activity"]')!
      .click();
    await tick();
    const annotations = target.querySelector<HTMLInputElement>(
      '[aria-label="Timeline markers"]',
    )!;
    const markers = () => target.querySelectorAll('.rr-custom-event').length;
    expect(markers()).toBe(3);
    annotations.click();
    await tick();
    expect(markers()).toBe(0);
    annotations.click();
    await tick();
    expect(markers()).toBe(3);
  });

  it('offers the markers setting, and not captions, for the host markers alone', async () => {
    await mount({
      events: [recording[0], recording[2]],
      features: {
        toolbar: true,
        timeline: {
          markers: { items: [{ id: 'one', timeOffset: 4000, text: 'Host' }] },
        },
      },
    });
    target
      .querySelector<HTMLButtonElement>('[aria-label="Timeline activity"]')!
      .click();
    await tick();
    expect(
      target.querySelector('[aria-label="Timeline markers"]'),
    ).not.toBeNull();
    expect(target.querySelector('[aria-label="Captions"]')).toBeNull();
    target
      .querySelector<HTMLButtonElement>('[aria-label="Replay settings"]')!
      .click();
    await tick();
    expect(
      target.querySelectorAll('[aria-label="Timeline markers"]'),
    ).toHaveLength(0);
  });

  it('places markers on the compressed timeline where it draws their time', async () => {
    const move = (at: number): eventWithTime =>
      ({
        type: EventType.IncrementalSnapshot,
        timestamp: start + at,
        data: {
          source: 1,
          positions: [{ x: 1, y: 1, id: 1, timeOffset: 0 }],
        },
      } as eventWithTime);
    const events = [
      recording[0],
      move(500),
      move(1000),
      move(9000),
      move(9500),
      recording[2],
    ];
    const items = [{ id: 'one', timeOffset: 2000, text: 'Host' }];
    await mount({
      events,
      inactivePeriodThreshold: 1000,
      features: { timeline: { markers: { items } } },
    });
    const linear = parseFloat(left('Host'));
    expect(linear).toBeCloseTo(20, 1);
    player.$destroy();
    target.remove();
    await mount({
      events,
      inactivePeriodThreshold: 1000,
      features: {
        timeline: {
          compressInactive: { maxIdleShare: 0.2 },
          markers: { items },
        },
      },
    });
    // 2 s into the 8 s idle stretch, which is squeezed into 20% of the width.
    expect(parseFloat(left('Host'))).toBeGreaterThan(linear + 10);
  });
});

it('keeps what the setters changed when the same markers object is passed again', async () => {
  const markers = {
    items: [{ id: 'one', timeOffset: 4000, text: 'One' }],
    active: 'one',
  };
  await mount({ features: { timeline: { markers } } });
  player.setTimelineMarkers([{ id: 'two', timeOffset: 5000, text: 'Two' }]);
  player.setActiveTimelineMarker('two');
  player.$set({ features: { timeline: { markers } }, width: 640 });
  await tick();
  expect(() => button('One')).toThrow();
  expect(button('Two').getAttribute('aria-current')).toBe('true');
});

it('moves focus to a marker merged into another group inside a shadow root', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = host.attachShadow({ mode: 'open' });
  target = root.appendChild(document.createElement('div'));
  player = new Player({
    target,
    props: { events: recording, autoPlay: false, skipInactive: false },
  });
  await tick();
  player.setTimelineMarkers([
    { id: 'a', timeOffset: 4000, text: 'A' },
    { id: 'b', timeOffset: 6000, text: 'B' },
  ]);
  await tick();
  button('B').focus();
  expect(root.activeElement).toBe(button('B'));
  player.setTimelineMarkers([
    { id: 'a', timeOffset: 4000, text: 'A' },
    { id: 'b', timeOffset: 4000, text: 'B' },
  ]);
  await tick();
  await tick();
  const layer = target.querySelector('.rr-timeline-markers')!;
  expect(layer.contains(root.activeElement)).toBe(true);
  host.remove();
});

it('lets setters called right after $set have the last word', async () => {
  await mount();
  player.$set({
    features: {
      timeline: {
        markers: {
          items: [{ id: 'b', timeOffset: 5000, text: 'B' }],
          active: 'b',
        },
      },
    },
  });
  player.setTimelineMarkers([]);
  player.setActiveTimelineMarker(null);
  await tick();
  expect(() => button('B')).toThrow();
  expect(target.querySelector('[aria-current="true"]')).toBeNull();
});

it('seeks to a marker past the old end once streamed events extend the recording', async () => {
  await mount({
    features: {
      timeline: {
        markers: { items: [{ id: 'late', timeOffset: 15000, text: 'Late' }] },
      },
    },
  });
  player.addEvent({
    type: EventType.Custom,
    timestamp: start + 20000,
    data: { tag: 'more', payload: {} },
  } as eventWithTime);
  (await reach('Late')).click();
  expect(player.getReplayer().getCurrentTime()).toBe(15000);
});

describe('recorded custom events', () => {
  const bars = () =>
    [...target.querySelectorAll<HTMLElement>('.rr-progress div')].filter(
      (el) => el.title === 'end',
    );

  it('stay small bars unless the host opts into markers', async () => {
    await mount({ tags: { end: 'rgb(255, 0, 0)' } });
    expect(bars()).toHaveLength(1);
    expect(() => button('end')).toThrow();
  });

  it('show as markers in their tag color with features.timeline.markers', async () => {
    await mount({
      tags: { end: 'rgb(255, 0, 0)' },
      features: { timeline: { markers: {} } },
    });
    expect(bars()).toHaveLength(0);
    const end = [...target.querySelectorAll('button')].find(
      (el) => el.getAttribute('aria-label') === 'Custom event: end',
    )!;
    expect(
      end.querySelector<HTMLElement>('.rr-custom-event__tick')!.style
        .background,
    ).toBe('rgb(255, 0, 0)');
  });
});

describe('stacked markers', () => {
  const ticksOf = (label: string) =>
    [
      ...[...target.querySelectorAll('button')]
        .find((el) => el.getAttribute('aria-label')?.startsWith(label))!
        .querySelectorAll<HTMLElement>('.rr-custom-event__tick'),
    ].map((tick) => ({
      color: tick.style.background,
      active: tick.classList.contains('rr-custom-event__tick--active'),
    }));
  const moreOf = (label: string) =>
    [...target.querySelectorAll('button')]
      .find((el) => el.getAttribute('aria-label')?.startsWith(label))!
      .querySelector('.rr-custom-event__more')?.textContent ?? null;
  const at = (id: string, color: string) => ({
    id,
    timeOffset: 5000,
    text: id,
    color,
  });

  it('show each marker of a stack as its own tick, in its own color', async () => {
    await mount({
      features: {
        timeline: {
          markers: {
            items: [at('a', 'rgb(255, 0, 0)'), at('b', 'rgb(0, 128, 0)')],
            active: 'b',
          },
        },
      },
    });
    expect(ticksOf('2 timeline markers')).toEqual([
      { color: 'rgb(255, 0, 0)', active: false },
      { color: 'rgb(0, 128, 0)', active: true },
    ]);
  });

  it('show all of a three-marker stack', async () => {
    await mount({
      features: {
        timeline: {
          markers: {
            items: [
              at('a', 'rgb(1, 1, 1)'),
              at('b', 'rgb(2, 2, 2)'),
              at('c', 'rgb(3, 3, 3)'),
            ],
          },
        },
      },
    });
    expect(ticksOf('3 timeline markers')).toHaveLength(3);
    expect(moreOf('3 timeline markers')).toBeNull();
  });

  it('count what a larger stack leaves out, the active marker shown', async () => {
    await mount({
      features: {
        timeline: {
          markers: {
            items: [
              at('a', 'rgb(1, 1, 1)'),
              at('b', 'rgb(2, 2, 2)'),
              at('c', 'rgb(3, 3, 3)'),
              at('d', 'rgb(4, 4, 4)'),
              at('e', 'rgb(5, 5, 5)'),
            ],
            active: 'e',
          },
        },
      },
    });
    expect(ticksOf('5 timeline markers')).toEqual([
      { color: 'rgb(1, 1, 1)', active: false },
      { color: 'rgb(5, 5, 5)', active: true },
    ]);
    expect(moreOf('5 timeline markers')).toBe('+3');
  });
});

it('fits what a dense stack shows into its target, its name keeping the count', async () => {
  // Two four-marker stacks 10px apart on a 1000px timeline.
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
  const four = (from: number) =>
    Array.from({ length: 4 }, (_, i) => ({
      id: `${from}-${i}`,
      timeOffset: from + i,
      text: `M${from}-${i}`,
    }));
  await mount({
    features: {
      timeline: { markers: { items: [...four(5000), ...four(5100)] } },
    },
  });
  const stacks = [
    ...target.querySelectorAll<HTMLButtonElement>(
      '.rr-custom-event[aria-haspopup]',
    ),
  ].filter((button) =>
    button.getAttribute('aria-label')?.startsWith('4 timeline markers'),
  );
  expect(stacks).toHaveLength(2);
  for (const stack of stacks) {
    expect(stack.parentElement!.style.width).toBe('10px');
    // Two ticks fit in 10px; the count does not, so it is left out.
    expect(stack.querySelectorAll('.rr-custom-event__tick')).toHaveLength(2);
    expect(stack.querySelector('.rr-custom-event__more')).toBeNull();
  }
});

describe('a stack of markers', () => {
  const stack = {
    items: [
      { id: 'a', timeOffset: 5000, text: 'A', color: 'rgb(255, 0, 0)' },
      { id: 'b', timeOffset: 5000, text: 'B', color: 'rgb(0, 128, 0)' },
    ],
    active: 'b',
  };
  const choice = (text: string) =>
    [
      ...target.querySelectorAll<HTMLButtonElement>('.rr-custom-event__choice'),
    ].find(
      (el) => el.getAttribute('aria-label') === `Timeline marker: ${text}`,
    )!;

  it('opens its list on a click instead of selecting its first marker', async () => {
    const selected: TimelineMarkerSelection[] = [];
    await mount({
      features: {
        timeline: {
          markers: {
            ...stack,
            onSelect: (selection: TimelineMarkerSelection) =>
              selected.push(selection),
          },
        },
      },
    });
    target
      .querySelector<HTMLButtonElement>('[aria-label="2 timeline markers: A"]')!
      .click();
    await tick();
    await tick();
    expect(selected).toEqual([]);
    expect(document.activeElement).toBe(choice('A'));
    choice('B').click();
    expect(selected.map((selection) => selection.id)).toEqual(['b']);
  });

  it('labels the current marker in its list and shows each marker in its color', async () => {
    await mount({ features: { timeline: { markers: stack } } });
    target
      .querySelector<HTMLButtonElement>('[aria-label="2 timeline markers: A"]')!
      .click();
    await tick();
    const current = (text: string) =>
      choice(text).querySelector('.rr-custom-event__current')?.textContent;
    expect([current('A'), current('B')]).toEqual([undefined, 'Current']);
    expect(
      choice('A').querySelector<HTMLElement>('.rr-custom-event__choice-tick')!
        .style.background,
    ).toBe('rgb(255, 0, 0)');
    const dialog = target.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute('aria-label')).toBe('2 timeline markers');
    expect(dialog.textContent).not.toContain('2 timeline markers');
  });
});

it("closes a stack's list after a pick and returns focus to the stack", async () => {
  await mount({
    features: {
      timeline: {
        markers: {
          items: [
            { id: 'a', timeOffset: 5000, text: 'A' },
            { id: 'b', timeOffset: 5000, text: 'B' },
          ],
        },
      },
    },
  });
  const trigger = target.querySelector<HTMLButtonElement>(
    '[aria-label="2 timeline markers: A"]',
  )!;
  trigger.click();
  await tick();
  await tick();
  target
    .querySelector<HTMLButtonElement>(
      '.rr-custom-event__choice[aria-label="Timeline marker: B"]',
    )!
    .click();
  await tick();
  expect(player.getReplayer().getCurrentTime()).toBe(5000);
  expect(target.querySelector('[role="dialog"]')).toBeNull();
  expect(target.querySelector('[role="tooltip"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);

  trigger.click();
  await tick();
  await tick();
  target
    .querySelector<HTMLElement>('.rr-custom-event__choice')!
    .dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
  await tick();
  expect(target.querySelector('[role="dialog"]')).toBeNull();
  expect(target.querySelector('[role="tooltip"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  trigger.blur();
  trigger.focus();
  await tick();
  expect(target.querySelector('[role="tooltip"]')).not.toBeNull();
});

describe("a stack's list", () => {
  it('stays open while focus moves inside it, and closes when focus leaves', async () => {
    await mount({
      features: {
        timeline: {
          markers: {
            items: [
              { id: 'a', timeOffset: 5000, text: 'A' },
              { id: 'b', timeOffset: 5000, text: 'B' },
            ],
          },
        },
      },
    });
    target
      .querySelector<HTMLButtonElement>('[aria-label="2 timeline markers: A"]')!
      .click();
    await tick();
    const dialog = () => target.querySelector('[role="dialog"]');
    const choices = target.querySelectorAll<HTMLButtonElement>(
      'button.rr-custom-event__choice',
    );
    expect(document.activeElement).toBe(choices[0]);
    choices[1].focus();
    await tick();
    expect(dialog()).not.toBeNull();
    const elsewhere = document.createElement('button');
    document.body.append(elsewhere);
    try {
      elsewhere.focus();
      await tick();
      expect(dialog()).toBeNull();
      expect(document.activeElement).toBe(elsewhere);
    } finally {
      elsewhere.remove();
    }
  });
});

describe('the panel, kept in step', () => {
  it("keeps a stack's list open as focus moves in it inside a closed shadow root", async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const shadow = host.attachShadow({ mode: 'closed' });
    const inner = document.createElement('div');
    shadow.append(inner);
    const selected: string[] = [];
    const shadowPlayer = new Player({
      target: inner,
      props: {
        events: recording,
        autoPlay: false,
        features: {
          timeline: {
            markers: {
              items: [
                { id: 'a', timeOffset: 5000, text: 'A' },
                { id: 'b', timeOffset: 5000, text: 'B' },
              ],
              onSelect: (selection: TimelineMarkerSelection) =>
                selected.push(selection.id),
            },
          },
        },
      },
    });
    const elsewhere = document.createElement('button');
    document.body.append(elsewhere);
    try {
      await tick();
      const stack = inner.querySelector<HTMLButtonElement>(
        '[aria-label="2 timeline markers: A"]',
      )!;
      stack.click();
      await tick();
      const choice = inner.querySelector<HTMLButtonElement>(
        'button.rr-custom-event__choice[aria-label="Timeline marker: B"]',
      )!;
      choice.focus();
      await tick();
      expect(inner.querySelector('[role="dialog"]')).not.toBeNull();
      choice.click();
      expect(selected).toEqual(['b']);
      stack.click();
      await tick();
      expect(inner.querySelector('[role="dialog"]')).not.toBeNull();
      elsewhere.focus();
      await tick();
      expect(inner.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      elsewhere.remove();
      shadowPlayer.$destroy();
      host.remove();
    }
  });

  it('closes a list whose markers are removed, so previews show again', async () => {
    await mount({
      features: {
        timeline: {
          markers: {
            items: [
              { id: 'a', timeOffset: 5000, text: 'A' },
              { id: 'b', timeOffset: 5000, text: 'B' },
            ],
          },
        },
      },
    });
    target
      .querySelector<HTMLButtonElement>('[aria-label="2 timeline markers: A"]')!
      .click();
    await tick();
    player.setTimelineMarkers([{ id: 'c', timeOffset: 8000, text: 'C' }]);
    await tick();
    button('C').dispatchEvent(new MouseEvent('mouseenter'));
    await tick();
    expect(target.querySelector('[role="tooltip"]')?.textContent).toContain(
      'C',
    );
  });
});

describe('the panel as the markers change', () => {
  const stack = {
    items: [
      { id: 'a', timeOffset: 5000, text: 'A' },
      { id: 'b', timeOffset: 5000, text: 'B' },
    ],
  };
  const open = async () => {
    target
      .querySelector<HTMLButtonElement>('[aria-label="2 timeline markers: A"]')!
      .click();
    await tick();
  };
  const current = () =>
    target
      .querySelector('button.rr-custom-event__choice[aria-current="true"]')
      ?.getAttribute('aria-label');

  it('moves the Current label in an open list with setActiveTimelineMarker()', async () => {
    await mount({
      features: { timeline: { markers: { ...stack, active: 'a' } } },
    });
    await open();
    expect(current()).toBe('Timeline marker: A');
    player.setActiveTimelineMarker('b');
    await tick();
    expect(current()).toBe('Timeline marker: B');
  });

  it("shows a stack's list on hover, to pick from without a click", async () => {
    vi.useFakeTimers();
    try {
      const selected: string[] = [];
      await mount({
        features: {
          timeline: {
            markers: {
              ...stack,
              onSelect: (selection: TimelineMarkerSelection) =>
                selected.push(selection.id),
            },
          },
        },
      });
      const trigger = target.querySelector<HTMLButtonElement>(
        '[aria-label="2 timeline markers: A"]',
      )!;
      const dialog = () => target.querySelector('[role="dialog"]');
      trigger.dispatchEvent(new MouseEvent('mouseenter'));
      await tick();
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      trigger.dispatchEvent(new MouseEvent('mouseleave'));
      dialog()!.dispatchEvent(new MouseEvent('mouseenter'));
      vi.advanceTimersByTime(1000);
      await tick();
      expect(dialog()).not.toBeNull();
      button('B').click();
      await tick();
      expect(selected).toEqual(['b']);
      expect(dialog()).toBeNull();
      expect(target.querySelector('[role="tooltip"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports the caption area covered while a panel is open', async () => {
    const root = document.body.appendChild(document.createElement('div'));
    const container = document.body.appendChild(document.createElement('div'));
    const replayer = new Replayer(recording, { root });
    const probe = new CaptionsCoveredProbe({
      target: container,
      props: {
        props: {
          replayer,
          container,
          showController: true,
          autoPlay: false,
          skipInactive: false,
          speedOption: [1],
          inactiveColor: '#D4D4D4',
          features: { timeline: { markers: {} } },
          timelineMarkers: stack.items,
        },
      },
    });
    const covered = () =>
      container.querySelector('.captions-covered')?.textContent === 'true';
    try {
      await tick();
      expect(covered()).toBe(false);
      container
        .querySelector('[aria-label="2 timeline markers: A"]')!
        .dispatchEvent(new MouseEvent('mouseenter'));
      await tick();
      expect(covered()).toBe(true);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await tick();
      expect(covered()).toBe(false);
    } finally {
      probe.$destroy();
      replayer.destroy();
      root.remove();
      container.remove();
    }
  });

  it('keeps a hovered list open once focus moves into it', async () => {
    vi.useFakeTimers();
    try {
      await mount({ features: { timeline: { markers: stack } } });
      const trigger = target.querySelector<HTMLButtonElement>(
        '[aria-label="2 timeline markers: A"]',
      )!;
      trigger.dispatchEvent(new MouseEvent('mouseenter'));
      await tick();
      button('B').focus();
      trigger.dispatchEvent(new MouseEvent('mouseleave'));
      vi.advanceTimersByTime(1000);
      await tick();
      expect(target.querySelector('[role="dialog"]')).not.toBeNull();
      expect(document.activeElement).toBe(button('B'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a summary, not the list, while a stack has keyboard focus', async () => {
    await mount({ features: { timeline: { markers: stack } } });
    const trigger = target.querySelector<HTMLButtonElement>(
      '[aria-label="2 timeline markers: A"]',
    )!;
    trigger.focus();
    await tick();
    expect(target.querySelector('[role="tooltip"]')).not.toBeNull();
    expect(target.querySelector('button.rr-custom-event__choice')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps an open list through text changes, and closes it when its stack regroups', async () => {
    await mount({ features: { timeline: { markers: stack } } });
    await open();
    player.setTimelineMarkers([
      { id: 'a', timeOffset: 5000, text: 'A, renamed' },
      { id: 'b', timeOffset: 5000, text: 'B' },
    ]);
    await tick();
    expect(target.querySelector('[role="dialog"]')?.textContent).toContain(
      'A, renamed',
    );
    expect(document.activeElement?.getAttribute('aria-label')).toBe(
      'Timeline marker: A, renamed',
    );
    player.setTimelineMarkers([
      { id: 'a', timeOffset: 5000, text: 'A' },
      { id: 'b', timeOffset: 5000, text: 'B' },
      { id: 'c', timeOffset: 5000, text: 'C' },
    ]);
    await tick();
    expect(target.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement?.getAttribute('aria-label')).toBe(
      '3 timeline markers: A',
    );
  });

  it('hands the preview back to the focused marker when the pointer leaves', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    await mount({
      features: {
        timeline: {
          markers: {
            items: [
              { id: 'a', timeOffset: 4000, text: 'Focused' },
              { id: 'b', timeOffset: 8000, text: 'Hovered' },
            ],
          },
        },
      },
    });
    button('Focused').focus();
    await tick();
    button('Hovered').dispatchEvent(new MouseEvent('mouseenter'));
    await tick();
    expect(target.querySelector('[role="tooltip"]')?.textContent).toContain(
      'Hovered',
    );
    vi.useFakeTimers();
    try {
      button('Hovered').dispatchEvent(new MouseEvent('mouseleave'));
      vi.advanceTimersByTime(300);
      await tick();
      expect(target.querySelector('[role="tooltip"]')?.textContent).toContain(
        'Focused',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a hovered preview open when focus leaves the same marker', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    await mount({
      features: {
        timeline: {
          markers: { items: [{ id: 'a', timeOffset: 4000, text: 'Note' }] },
        },
      },
    });
    const elsewhere = document.body.appendChild(
      document.createElement('button'),
    );
    try {
      button('Note').dispatchEvent(new MouseEvent('mouseenter'));
      button('Note').focus();
      await tick();
      elsewhere.focus();
      await tick();
      expect(target.querySelector('[role="tooltip"]')?.textContent).toContain(
        'Note',
      );
    } finally {
      elsewhere.remove();
    }
  });

  it("keeps a single marker's hovered preview open while the pointer is on it", async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    vi.useFakeTimers();
    try {
      await mount({
        features: {
          timeline: {
            markers: {
              items: [{ id: 'a', timeOffset: 4000, text: 'Long note' }],
            },
          },
        },
      });
      const panel = () => target.querySelector<HTMLElement>('[role="tooltip"]');
      button('Long note').dispatchEvent(new MouseEvent('mouseenter'));
      await tick();
      expect(
        panel()!.classList.contains(
          'rr-custom-event__timeline-marker-panel--interactive',
        ),
      ).toBe(true);
      button('Long note').dispatchEvent(new MouseEvent('mouseleave'));
      panel()!.dispatchEvent(new MouseEvent('mouseenter'));
      vi.advanceTimersByTime(1000);
      await tick();
      expect(panel()).not.toBeNull();
      panel()!.dispatchEvent(new MouseEvent('mouseleave'));
      vi.advanceTimersByTime(300);
      await tick();
      expect(panel()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers the Timeline markers switch only while there are markers', async () => {
    await mount({
      features: {
        toolbar: true,
        timeline: {
          markers: { items: [{ id: 'a', timeOffset: 4000, text: 'A' }] },
        },
      },
      events: [recording[0], { ...recording[0], timestamp: start + 10000 }],
    });
    const trigger = () =>
      target.querySelector('[aria-label="Timeline activity"]');
    expect(trigger()).not.toBeNull();
    player.setTimelineMarkers([]);
    await tick();
    expect(trigger()).toBeNull();
  });

  it('stops after onSelect when the host destroys the player in it', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    const goto = vi.fn();
    await mount({
      features: {
        timeline: {
          markers: {
            items: [{ id: 'a', timeOffset: 4000, text: 'A' }],
            onSelect: () => {
              const replayer = player.getReplayer();
              player.$destroy();
              vi.spyOn(replayer, 'pause').mockImplementation(goto);
              vi.spyOn(replayer, 'play').mockImplementation(goto);
            },
          },
        },
      },
    });
    button('A').click();
    expect(goto).not.toHaveBeenCalled();
  });
});

it('rejects a marker collection that is not an array and keeps the markers', async () => {
  await mount({
    features: {
      timeline: {
        markers: { items: [{ id: 'a', timeOffset: 4000, text: 'Kept' }] },
      },
    },
  });
  expect(() =>
    player.setTimelineMarkers({ items: [] } as unknown as never[]),
  ).toThrow(TypeError);
  expect(() =>
    player.$set({
      features: {
        timeline: { markers: { items: null as unknown as never[] } },
      },
    }),
  ).toThrow(TypeError);
  await tick();
  expect(button('Kept')).toBeTruthy();
});

it('clears the host markers when the host sets features to undefined', async () => {
  await mount({
    features: {
      timeline: {
        markers: { items: [{ id: 'a', timeOffset: 4000, text: 'Host' }] },
      },
    },
  });
  expect(button('Host')).toBeTruthy();
  player.$set({ features: undefined });
  await tick();
  expect(() => button('Host')).toThrow();
  expect(button('Recorded')).toBeTruthy();
});
