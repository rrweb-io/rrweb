// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import { EventType, IncrementalSource } from '@rrweb/types';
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
/** Where a captured pointer's events, and the click after it, arrive. */
const markerLayer = () =>
  target.querySelector<HTMLElement>('.rr-timeline-markers')!;

function button(text: string) {
  const found = [...target.querySelectorAll<HTMLButtonElement>('button')].find(
    (el) =>
      el.getAttribute('aria-label')?.startsWith(`Timeline marker: ${text}. `),
  );
  if (!found) throw new Error(`Missing marker ${text}`);
  return found;
}
function mockHoverPath(trigger: HTMLElement, panel: Element) {
  vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(40, 70, 20, 10),
  );
  vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(20, 20, 60, 40),
  );
}
const mouseAt = (type: string, clientY: number, clientX = 50) =>
  new MouseEvent(type, { clientX, clientY, bubbles: type === 'mousemove' });

/** A marker's button, opening the stacks one by one until it shows. */
async function reach(text: string) {
  const find = () =>
    [...target.querySelectorAll<HTMLButtonElement>('button')].find((el) =>
      el.getAttribute('aria-label')?.startsWith(`Timeline marker: ${text}. `),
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
      '[aria-label="<b>label</b>: <img src=x onerror=alert(1)>. At 00:04"]',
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

  it('hides markers by kind with the toolbar switches, and shows them again', async () => {
    await mount({
      features: {
        toolbar: true,
        timeline: {
          markers: {
            kinds: { bug: { label: 'Bug' } },
            items: [{ id: 'one', timeOffset: 4000, text: 'Host' }],
          },
        },
      },
    });
    target
      .querySelector<HTMLButtonElement>('[aria-label="Timeline tracks"]')!
      .click();
    await tick();
    const notes = target.querySelector<HTMLInputElement>(
      '[aria-label="Notes"]',
    )!;
    const customEvents = target.querySelector<HTMLInputElement>(
      '[aria-label="Custom events"]',
    )!;
    const markers = () => target.querySelectorAll('.rr-custom-event').length;
    expect(markers()).toBe(3);
    notes.click();
    await tick();
    expect(markers()).toBe(1);
    customEvents.click();
    await tick();
    expect(markers()).toBe(0);
    notes.click();
    customEvents.click();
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
      .querySelector<HTMLButtonElement>('[aria-label="Timeline tracks"]')!
      .click();
    await tick();
    expect(
      target.querySelector('[aria-label="Timeline markers"]'),
    ).not.toBeNull();
    expect(target.querySelector('[aria-label="Notes"]')).toBeNull();
    expect(target.querySelector('[aria-label="Custom events"]')).toBeNull();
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
    const end = [...target.querySelectorAll('button')].find((el) =>
      el.getAttribute('aria-label')?.startsWith('Custom event: end. '),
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
    ].find((el) =>
      el.getAttribute('aria-label')?.startsWith(`Timeline marker: ${text}. `),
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
      .querySelector<HTMLButtonElement>(
        '[aria-label^="2 timeline markers: A. "]',
      )!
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
      .querySelector<HTMLButtonElement>(
        '[aria-label^="2 timeline markers: A. "]',
      )!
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
    '[aria-label^="2 timeline markers: A. "]',
  )!;
  trigger.click();
  await tick();
  await tick();
  target
    .querySelector<HTMLButtonElement>(
      '.rr-custom-event__choice[aria-label^="Timeline marker: B. "]',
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

describe('range markers', () => {
  const range = {
    id: 'slow',
    timeOffset: 2000,
    endOffset: 6000,
    text: 'Slow search',
  };

  it('draw a range marker across its section, apart from point markers nearby', async () => {
    await mount({
      features: {
        timeline: {
          markers: {
            items: [range, { id: 'near', timeOffset: 2000, text: 'Near' }],
          },
        },
      },
    });
    const container = button('Slow search').parentElement!;
    expect(container.style.left).toBe('20%');
    expect(container.style.width).toBe('40%');
    expect(container.querySelector('.rr-custom-event__range')).not.toBeNull();
    expect(await reach('Near')).toBeTruthy();
  });

  it('reject a range that ends before it starts', async () => {
    await mount();
    expect(() =>
      player.setTimelineMarkers([{ ...range, endOffset: 2000 }]),
    ).toThrow(TypeError);
  });
});

describe('range markers', () => {
  const lineOf = (text: string) => button(text).parentElement!.style.top;
  const depth = () =>
    target
      .querySelector<HTMLElement>('.rr-controller')!
      .style.getPropertyValue('--rr-marker-depth');
  const mountRanges = (items: object[]) =>
    mount({ features: { timeline: { markers: { items } } } });

  it('take the first row below the track they fit in, and grow the controls by each row', async () => {
    await mountRanges([
      { id: 'a', timeOffset: 1000, endOffset: 4000, text: 'A' },
      { id: 'b', timeOffset: 3000, endOffset: 6000, text: 'B' },
      { id: 'c', timeOffset: 5000, endOffset: 8000, text: 'C' },
    ]);
    // B overlaps A, so it takes the second row. C starts after A ends.
    expect(['A', 'B', 'C'].map(lineOf)).toEqual(['2px', '20px', '2px']);
    // The default 576px replay, 80px of controls and two 18px rows.
    expect(depth()).toBe('36px');
    expect(target.querySelector<HTMLElement>('.rr-player')!.style.height).toBe(
      `${576 + 80 + 36}px`,
    );
  });

  it('grow the controls by four rows at most, the rest scrolling', async () => {
    await mountRanges(
      [0, 1, 2, 3, 4, 5].map((index) => ({
        id: `r${index}`,
        timeOffset: 1000,
        endOffset: 6000,
        text: `R${index}`,
      })),
    );
    expect(lineOf('R5')).toBe(`${5 * 18 + 2}px`);
    expect(depth()).toBe(`${4 * 18}px`);
    expect(
      target.querySelector<HTMLElement>('.rr-timeline-markers__rows-extent')!
        .style.height,
    ).toBe(`${6 * 18}px`);
  });

  it('show their text along the bar', async () => {
    await mountRanges([
      { id: 'a', timeOffset: 1000, endOffset: 4000, text: 'Slow search' },
    ]);
    expect(
      button('Slow search').querySelector('.rr-custom-event__range-title')!
        .textContent,
    ).toBe('Slow search');
  });

  it('sit just under the track while no point markers show', async () => {
    // A recording with nothing that shows as a point marker.
    const events = [
      recording[0],
      {
        type: EventType.IncrementalSnapshot,
        timestamp: start + 10000,
        data: {
          source: IncrementalSource.MouseMove,
          positions: [{ x: 0, y: 0, id: 1, timeOffset: 0 }],
        },
      },
    ] as eventWithTime[];
    await mount({
      events,
      features: {
        timeline: {
          markers: {
            items: [{ id: 'a', timeOffset: 1000, endOffset: 4000, text: 'A' }],
          },
        },
      },
    });
    const lane = () => markerLayer().style.getPropertyValue('--rr-marker-lane');
    expect(lane()).toBe('4px');
    expect(depth()).toBe('2px');
    player.setTimelineMarkers([
      { id: 'a', timeOffset: 1000, endOffset: 4000, text: 'A' },
      { id: 'p', timeOffset: 8000, text: 'Point' },
    ]);
    await tick();
    expect(lane()).toBe('20px');
    expect(depth()).toBe('18px');
  });

  it('write their text dark on light bars and light on dark ones', async () => {
    await mountRanges([
      {
        id: 'a',
        timeOffset: 1000,
        endOffset: 3000,
        text: 'Light',
        color: '#fdba74',
      },
      {
        id: 'b',
        timeOffset: 4000,
        endOffset: 6000,
        text: 'Dark',
        color: 'rgb(30, 58, 138)',
      },
      // Nearly clear, so the white controls show through.
      {
        id: 'c',
        timeOffset: 7000,
        endOffset: 9000,
        text: 'Faint',
        color: 'rgba(0, 0, 0, 0.05)',
      },
    ]);
    const dark = (text: string) =>
      button(text)
        .querySelector('.rr-custom-event__range-title')!
        .classList.contains('rr-custom-event__range-title--dark');
    expect([dark('Light'), dark('Dark'), dark('Faint')]).toEqual([
      true,
      false,
      true,
    ]);
    player.setTimelineMarkers([
      {
        id: 'a',
        timeOffset: 1000,
        endOffset: 3000,
        text: 'Light',
        color: '#1e3a8a',
      },
    ]);
    await tick();
    expect(dark('Light')).toBe(false);
  });

  it("let the pointer cross a range on the way to another range's panel", async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    vi.useFakeTimers();
    try {
      await mountRanges([
        { id: 'a', timeOffset: 1000, endOffset: 6000, text: 'Outer' },
        { id: 'b', timeOffset: 2000, endOffset: 5000, text: 'Inner' },
      ]);
      const panel = () => target.querySelector<HTMLElement>('[role="tooltip"]');
      const inner = button('Inner');
      const outer = button('Outer');
      inner.dispatchEvent(mouseAt('mouseenter', 75));
      await tick();
      mockHoverPath(inner, panel()!);
      // The Outer row is on the path from Inner to its tooltip.
      inner.dispatchEvent(mouseAt('mouseleave', 65));
      outer.dispatchEvent(mouseAt('mouseenter', 65));
      vi.advanceTimersByTime(1000);
      await tick();
      expect(panel()!.textContent).toContain('Inner');
      panel()!.dispatchEvent(mouseAt('mouseenter', 45));
      panel()!.dispatchEvent(mouseAt('mouseleave', 65, 100));
      outer.dispatchEvent(mouseAt('mouseenter', 65, 100));
      await tick();
      expect(panel()!.textContent).toContain('Outer');
    } finally {
      vi.useRealTimers();
    }
  });

  it('move a range that would cover a point placed with them to the next row', async () => {
    const features = (placement: 'ranges' | 'below') => ({
      timeline: {
        markers: {
          kinds: { tag: { label: 'Tags', placement } },
          items: [
            { id: 't', kind: 'tag', timeOffset: 3000, text: 'Moment' },
            {
              id: 'r',
              kind: 'tag',
              timeOffset: 2000,
              endOffset: 6000,
              text: 'Section',
            },
          ],
        },
      },
    });
    const row = () =>
      target.querySelector<HTMLElement>('[aria-label^="Tags: Section. "]')!
        .parentElement!.style.top;
    await mount({ features: features('ranges') });
    expect(row()).toBe('20px');
    expect(depth()).toBe('36px');
    // A point below the track leaves the first row to the range.
    player.$set({ features: features('below') });
    await tick();
    expect(row()).toBe('2px');
  });

  it('scroll points placed with them together with the bars', async () => {
    await mount({
      features: {
        timeline: {
          markers: {
            kinds: { tag: { label: 'Tags', placement: 'ranges' as const } },
            items: [{ id: 't', kind: 'tag', timeOffset: 1000, text: 'Moment' }],
          },
        },
      },
    });
    expect(
      target
        .querySelector('[aria-label^="Tags: Moment. "]')!
        .closest('.rr-timeline-markers__rows-content'),
    ).not.toBeNull();
  });

  it('keep a range at or past the end in view, at its minimum width', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    await mountRanges([
      { id: 'late', timeOffset: 12000, endOffset: 14000, text: 'Late' },
    ]);
    const bar = button('Late').parentElement!;
    // 8px of 1000px, ending at the end of the timeline.
    expect(parseFloat(bar.style.left)).toBeCloseTo(99.2);
    expect(parseFloat(bar.style.width)).toBeCloseTo(0.8);
  });

  it("hold a kind's points placed with them, even with no ranges", async () => {
    await mount({
      features: {
        timeline: {
          markers: {
            kinds: { tag: { label: 'Tags', placement: 'ranges' as const } },
            items: [{ id: 't', kind: 'tag', timeOffset: 1000, text: 'Moment' }],
          },
        },
      },
    });
    expect(
      target
        .querySelector('[aria-label^="Tags: Moment. "]')!
        .parentElement!.classList.contains('rr-custom-event-container--ranges'),
    ).toBe(true);
    expect(depth()).toBe('18px');
    player.setTimelineMarkers([]);
    await tick();
    expect(depth()).toBe('0px');
  });
});

describe('markers as the recording changes', () => {
  it('keep kind switches the viewer used, also after the toolbar comes back', async () => {
    await mount({
      events: [recording[0], { ...recording[0], timestamp: start + 10000 }],
      features: {
        toolbar: true,
        timeline: {
          markers: {
            kinds: { bug: { label: 'Bug' } },
            items: [
              { id: 'n', timeOffset: 3000, text: 'Note' },
              { id: 'b', timeOffset: 6000, text: 'Bug', kind: 'bug' },
            ],
          },
        },
      },
    });
    const open = async () => {
      const trigger = target.querySelector<HTMLButtonElement>(
        '[aria-label="Timeline tracks"]',
      )!;
      if (trigger.getAttribute('aria-expanded') !== 'true') trigger.click();
      await tick();
    };
    await open();
    const notes = () =>
      target.querySelector<HTMLElement>('[role="switch"][aria-label="Notes"]');
    notes()!.click();
    await tick();
    notes()!.click();
    await tick();
    player.setTimelineMarkers([{ id: 'n', timeOffset: 3000, text: 'Note' }]);
    await tick();
    expect(notes()).not.toBeNull();
    player.$set({ features: { timeline: { markers: {} } } });
    await tick();
    player.$set({
      features: {
        toolbar: true,
        timeline: { markers: { kinds: { bug: { label: 'Bug' } } } },
      },
    });
    await tick();
    player.setTimelineMarkers([{ id: 'n', timeOffset: 3000, text: 'Note' }]);
    await tick();
    await open();
    expect(notes()).not.toBeNull();
  });

  it('place markers anew when events arrive with compression on', async () => {
    await mount({
      features: {
        timeline: {
          compressInactive: true,
          markers: { items: [{ id: 'p', timeOffset: 5000, text: 'Five' }] },
        },
      },
    });
    const left = () => button('Five').parentElement!.style.left;
    const before = left();
    player.getReplayer().addEvent({
      type: EventType.Custom,
      timestamp: start + 20000,
      data: { tag: 'later', payload: {} },
    } as eventWithTime);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await tick();
    expect(left()).not.toBe(before);
  });

  it('place markers anew when arriving events change the last activity alone', async () => {
    await mount({
      inactivePeriodThreshold: 5000,
      events: [
        recording[0],
        {
          type: EventType.IncrementalSnapshot,
          timestamp: start + 1000,
          data: {
            source: IncrementalSource.MouseMove,
            positions: [{ x: 0, y: 0, id: 1, timeOffset: 0 }],
          },
        },
        recording[2],
      ] as eventWithTime[],
      features: {
        timeline: {
          compressInactive: true,
          markers: { items: [{ id: 'p', timeOffset: 5000, text: 'Five' }] },
        },
      },
    });
    const left = () => parseFloat(button('Five').parentElement!.style.left);
    const before = left();
    // Moves sampled from 1s to 10s, sent at the recording's end, which stays.
    player.getReplayer().addEvent({
      type: EventType.IncrementalSnapshot,
      timestamp: start + 10000,
      data: {
        source: IncrementalSource.MouseMove,
        positions: [-9000, -6000, -3000, 0].map((timeOffset) => ({
          x: 0,
          y: 0,
          id: 1,
          timeOffset,
        })),
      },
    } as eventWithTime);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await tick();
    expect(left()).not.toBeCloseTo(before);
    expect(left()).toBeCloseTo(50);
  });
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
      .querySelector<HTMLButtonElement>(
        '[aria-label^="2 timeline markers: A. "]',
      )!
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
        '[aria-label^="2 timeline markers: A. "]',
      )!;
      stack.click();
      await tick();
      const choice = inner.querySelector<HTMLButtonElement>(
        'button.rr-custom-event__choice[aria-label^="Timeline marker: B. "]',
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
      .querySelector<HTMLButtonElement>(
        '[aria-label^="2 timeline markers: A. "]',
      )!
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
      .querySelector<HTMLButtonElement>(
        '[aria-label^="2 timeline markers: A. "]',
      )!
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
    expect(current()).toBe('Timeline marker: A. At 00:05');
    player.setActiveTimelineMarker('b');
    await tick();
    expect(current()).toBe('Timeline marker: B. At 00:05');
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
        '[aria-label^="2 timeline markers: A. "]',
      )!;
      const dialog = () => target.querySelector('[role="dialog"]');
      trigger.dispatchEvent(new MouseEvent('mouseenter'));
      await tick();
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      mockHoverPath(trigger, dialog()!);
      trigger.dispatchEvent(mouseAt('mouseleave', 65));
      dialog()!.dispatchEvent(mouseAt('mouseenter', 45));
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
        .querySelector('[aria-label^="2 timeline markers: A. "]')!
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
        '[aria-label^="2 timeline markers: A. "]',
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
      '[aria-label^="2 timeline markers: A. "]',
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
      'Timeline marker: A, renamed. At 00:05',
    );
    player.setTimelineMarkers([
      { id: 'a', timeOffset: 5000, text: 'A' },
      { id: 'b', timeOffset: 5000, text: 'B' },
      { id: 'c', timeOffset: 5000, text: 'C' },
    ]);
    await tick();
    expect(target.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement?.getAttribute('aria-label')).toBe(
      '3 timeline markers: A. At 00:05. Timeline marker: B. At 00:05. Timeline marker: C. At 00:05',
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
      const trigger = button('Long note');
      mockHoverPath(trigger, panel()!);
      trigger.dispatchEvent(mouseAt('mouseleave', 65));
      document.dispatchEvent(mouseAt('mousemove', 65));
      vi.advanceTimersByTime(1000);
      await tick();
      expect(panel()).not.toBeNull();
      panel()!.dispatchEvent(mouseAt('mouseenter', 45));
      panel()!.dispatchEvent(mouseAt('mouseleave', 65));
      document.dispatchEvent(mouseAt('mousemove', 65, 100));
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
      target.querySelector('[aria-label="Timeline tracks"]');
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

describe('marker kinds', () => {
  const kinds = {
    chapter: { label: 'Chapters', display: 'chapter' as const },
    pageview: {
      label: 'Page views',
      color: '#378add',
      display: 'dot' as const,
    },
    error: { label: 'Errors', color: '#e24b4a', hidden: true },
  };
  const items = [
    {
      id: 'c1',
      kind: 'chapter',
      timeOffset: 0,
      endOffset: 4000,
      text: 'Browse',
    },
    {
      id: 'c2',
      kind: 'chapter',
      timeOffset: 4000,
      endOffset: 10000,
      text: 'Checkout',
    },
    { id: 'p1', kind: 'pageview', timeOffset: 1000, text: '/home' },
    { id: 'e1', kind: 'error', timeOffset: 6000, text: 'TypeError' },
    { id: 'n1', timeOffset: 8000, text: 'Plain note' },
  ];
  const mountKinds = (props: object = {}) => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    return mount({
      features: { toolbar: true, timeline: { markers: { items, kinds } } },
      ...props,
    });
  };
  const switches = () =>
    [
      ...target.querySelectorAll<HTMLInputElement>(
        '.rr-toolbar [role="switch"]',
      ),
    ].map((input) => [input.getAttribute('aria-label'), input.checked]);

  it("place a kind's point markers below the track, on it or above it", async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    await mount({
      features: {
        timeline: {
          markers: {
            kinds: {
              pageview: { label: 'Page views', placement: 'track' as const },
              error: { label: 'Errors', placement: 'above' as const },
            },
            items: [
              { id: 'p1', kind: 'pageview', timeOffset: 1000, text: '/home' },
              { id: 'e1', kind: 'error', timeOffset: 1000, text: 'TypeError' },
              { id: 'n1', timeOffset: 1000, text: 'Plain note' },
            ],
          },
        },
      },
    });
    const placementOf = (label: string) =>
      [
        ...target.querySelector(`[aria-label^="${label}. "]`)!.parentElement!
          .classList,
      ].find((name) => name.startsWith('rr-custom-event-container--'));
    expect(placementOf('Page views: /home')).toBe(
      'rr-custom-event-container--track',
    );
    expect(placementOf('Errors: TypeError')).toBe(
      'rr-custom-event-container--above',
    );
    expect(placementOf('Timeline marker: Plain note')).toBe(
      'rr-custom-event-container--below',
    );
    const room = () =>
      target
        .querySelector<HTMLElement>('.rr-controller')!
        .style.getPropertyValue('--rr-marker-above');
    expect(room()).toBe('20px');
    target
      .querySelector('[aria-label^="Errors: TypeError. "]')!
      .dispatchEvent(new MouseEvent('mouseenter'));
    await tick();
    expect(
      target
        .querySelector<HTMLElement>('[role="tooltip"]')!
        .style.getPropertyValue('--rr-marker-raised'),
    ).toBe('20px');
    target
      .querySelector('[aria-label^="Errors: TypeError. "]')!
      .dispatchEvent(new MouseEvent('mouseleave'));
    target
      .querySelector('[aria-label^="Page views: /home. "]')!
      .dispatchEvent(new MouseEvent('mouseenter'));
    await tick();
    expect(
      target
        .querySelector<HTMLElement>('[role="tooltip"]')!
        .style.getPropertyValue('--rr-marker-raised'),
    ).toBe('');
    player.setTimelineMarkers([
      { id: 'p1', kind: 'pageview', timeOffset: 1000, text: '/home' },
    ]);
    await tick();
    expect(room()).toBe('0px');
  });

  it('place point markers without a kind placement where markers.placement says', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    await mount({
      features: {
        timeline: {
          markers: {
            placement: 'track' as const,
            kinds: {
              pageview: { label: 'Page views' },
              error: { label: 'Errors', placement: 'above' as const },
            },
            items: [
              { id: 'p1', kind: 'pageview', timeOffset: 4000, text: '/home' },
              { id: 'e1', kind: 'error', timeOffset: 6000, text: 'TypeError' },
              { id: 'n1', timeOffset: 8000, text: 'Plain note' },
            ],
          },
        },
      },
    });
    const placementOf = (label: string) =>
      [
        ...target.querySelector(`[aria-label^="${label}. "]`)!.parentElement!
          .classList,
      ].find((name) => name.startsWith('rr-custom-event-container--'));
    expect(placementOf('Timeline marker: Plain note')).toBe(
      'rr-custom-event-container--track',
    );
    expect(placementOf('Page views: /home')).toBe(
      'rr-custom-event-container--track',
    );
    expect(placementOf('Timeline marker: Recorded')).toBe(
      'rr-custom-event-container--track',
    );
    expect(placementOf('Custom event: end')).toBe(
      'rr-custom-event-container--track',
    );
    expect(placementOf('Errors: TypeError')).toBe(
      'rr-custom-event-container--above',
    );
  });

  it('offer a switch per kind, the host kinds first, with hidden kinds off', async () => {
    await mountKinds();
    target
      .querySelector<HTMLButtonElement>('[aria-label="Timeline tracks"]')!
      .click();
    await tick();
    expect(switches()).toEqual([
      ['Timeline markers', true],
      ['Chapters', true],
      ['Page views', true],
      ['Errors', false],
      ['Notes', true],
      ['Custom events', true],
    ]);
    const error = () =>
      target.querySelector('[aria-label^="Errors: TypeError. "]');
    expect(error()).toBeNull();
    target
      .querySelector<HTMLInputElement>('[role="switch"][aria-label="Errors"]')!
      .click();
    await tick();
    expect(error()).not.toBeNull();
    target
      .querySelector<HTMLInputElement>(
        '[role="switch"][aria-label="Page views"]',
      )!
      .click();
    await tick();
    expect(
      target.querySelector('[aria-label^="Page views: /home. "]'),
    ).toBeNull();
    target
      .querySelector<HTMLInputElement>(
        '[role="switch"][aria-label="Timeline markers"]',
      )!
      .click();
    await tick();
    expect(
      target.querySelectorAll('.rr-timeline-markers .rr-custom-event'),
    ).toHaveLength(0);
    expect(
      target.querySelector('[role="switch"][aria-label="Chapters"]'),
    ).toBeNull();
    target
      .querySelector<HTMLInputElement>(
        '[role="switch"][aria-label="Timeline markers"]',
      )!
      .click();
    await tick();
    expect(
      target.querySelector('[aria-label^="Page views: /home. "]'),
    ).toBeNull();
    expect(
      target.querySelector('[aria-label^="Errors: TypeError. "]'),
    ).not.toBeNull();
  });

  it('give markers their kind’s label, color and look, unless they set their own', async () => {
    await mountKinds({ features: { timeline: { markers: { items, kinds } } } });
    const pageview = target.querySelector<HTMLButtonElement>(
      '[aria-label^="Page views: /home. "]',
    )!;
    const tick0 = pageview.querySelector<HTMLElement>(
      '.rr-custom-event__tick',
    )!;
    expect(tick0.classList.contains('rr-custom-event__tick--dot')).toBe(true);
    expect(tick0.style.background).toBe('#378add');
    expect(
      target.querySelector('[aria-label^="Errors: TypeError. "]'),
    ).not.toBeNull();
    expect(
      target.querySelector('[aria-label^="Timeline marker: Plain note. "]'),
    ).not.toBeNull();
  });

  it('draw chapters as segments of the track, named by the seek preview', async () => {
    await mount({
      features: { timeline: { seekPreview: true, markers: { items, kinds } } },
    });
    const segments = [
      ...target.querySelectorAll<HTMLElement>('.rr-timeline-markers__chapter'),
    ];
    expect(segments).toHaveLength(2);
    expect(
      target.querySelector('.rr-timeline-markers__chapter button'),
    ).toBeNull();
    expect(
      target.querySelector('.rr-timeline-markers__rows-content'),
    ).toBeNull();
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 1000,
      top: 0,
      height: 12,
    } as DOMRect);
    target.querySelector('.rr-progress')!.dispatchEvent(
      new PointerEvent('pointermove', {
        clientX: 500,
        pointerType: 'mouse',
        bubbles: true,
      }),
    );
    await tick();
    expect(
      target.querySelector(
        '.rr-progress > .rr-seek-preview .rr-seek-preview__title',
      )?.textContent,
    ).toBe('Checkout');
    expect(
      segments.map((segment) =>
        segment.classList.contains('rr-timeline-markers__chapter--hovered'),
      ),
    ).toEqual([false, true]);
  });

  it('name every chapter for screen readers, without the toolbar or room for a title', async () => {
    // A narrow track leaves no room for titles.
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(40);
    await mount({ features: { timeline: { markers: { items, kinds } } } });
    expect(
      target.querySelector('.rr-timeline-markers__chapter-title'),
    ).toBeNull();
    expect(
      [...target.querySelectorAll('.rr-timeline-markers__chapter-name')].map(
        (name) => name.textContent,
      ),
    ).toEqual(['Chapters: Browse', 'Chapters: Checkout']);
  });

  it('give a chapter inside another the title and the highlight there', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    await mount({
      features: {
        timeline: {
          seekPreview: true,
          markers: {
            kinds,
            items: [
              {
                id: 'a',
                kind: 'chapter',
                timeOffset: 0,
                endOffset: 10000,
                text: 'Whole',
              },
              {
                id: 'b',
                kind: 'chapter',
                timeOffset: 2000,
                endOffset: 4000,
                text: 'Inner',
              },
            ],
          },
        },
      },
    });
    const titles = [
      ...target.querySelectorAll<HTMLElement>(
        '.rr-timeline-markers__chapter-title',
      ),
    ].map((title) => [title.textContent, title.style.left, title.style.width]);
    expect(titles).toEqual([
      ['Whole', '0%', '20%'],
      ['Inner', '20%', '20%'],
    ]);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 1000,
      top: 0,
      height: 12,
    } as DOMRect);
    target.querySelector('.rr-progress')!.dispatchEvent(
      new PointerEvent('pointermove', {
        clientX: 300,
        pointerType: 'mouse',
        bubbles: true,
      }),
    );
    await tick();
    expect(
      [...target.querySelectorAll('.rr-timeline-markers__chapter')].map(
        (segment) =>
          segment.classList.contains('rr-timeline-markers__chapter--hovered'),
      ),
    ).toEqual([false, true]);
  });

  it('make room above the track for the titles of chapters alone', async () => {
    const chaptersOnly = (chapterTitles?: object) =>
      mount({
        features: {
          timeline: {
            markers: {
              kinds,
              ...(chapterTitles ? { chapterTitles } : {}),
              items: [
                {
                  id: 'a',
                  kind: 'chapter',
                  timeOffset: 0,
                  endOffset: 4000,
                  text: 'Browse',
                },
                {
                  id: 'b',
                  kind: 'chapter',
                  timeOffset: 4000,
                  endOffset: 10000,
                  text: 'Checkout',
                },
              ],
            },
          },
        },
      });
    const raised = () =>
      target
        .querySelector('.rr-timeline')!
        .classList.contains('rr-timeline--raised');
    await chaptersOnly();
    expect(raised()).toBe(true);
    player.$destroy();
    await chaptersOnly({ timeline: false });
    expect(raised()).toBe(false);
  });

  describe('chapter titles', () => {
    const titles = () =>
      [
        ...target.querySelectorAll<HTMLElement>(
          '.rr-timeline-markers__chapter-title',
        ),
      ].map((title) => [
        title.textContent,
        title.classList.contains('current'),
      ]);
    const chapterButton = () =>
      target.querySelector('.rr-toolbar button[aria-label^="Chapters"]');
    const room = () =>
      target
        .querySelector<HTMLElement>('.rr-controller')!
        .style.getPropertyValue('--rr-marker-above');
    const mountTitles = (chapterTitles?: object, trackWidth = 1000) => {
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(
        trackWidth,
      );
      return mount({
        features: {
          toolbar: true,
          timeline: { markers: { items, kinds, chapterTitles } },
        },
      });
    };

    it('title each chapter above the track and name the current one in the toolbar', async () => {
      await mountTitles();
      expect(titles()).toEqual([
        ['Browse', true],
        ['Checkout', false],
      ]);
      expect(chapterButton()).not.toBeNull();
      expect(room()).toBe('16px');
      player.goto(5000, false);
      await tick();
      expect(titles()).toEqual([
        ['Browse', false],
        ['Checkout', true],
      ]);
    });

    it('leave out a title too narrow to read', async () => {
      // Browse spans 40% of a 100px track, under the 48px a title needs.
      await mountTitles(undefined, 100);
      expect(titles().map(([text]) => text)).toEqual(['Checkout']);
    });

    it('turn the titles on the timeline off on their own', async () => {
      await mountTitles({ timeline: false });
      expect(titles()).toEqual([]);
      expect(room()).toBe('0px');
      expect(chapterButton()).not.toBeNull();
    });

    it('turn the chapter in the toolbar off on its own', async () => {
      await mountTitles({ toolbar: false });
      expect(chapterButton()).toBeNull();
      expect(titles().map(([text]) => text)).toEqual(['Browse', 'Checkout']);
    });
  });

  it('name the chapter alone in a seek preview without the time', async () => {
    await mount({
      features: {
        timeline: {
          seekPreview: { time: false },
          markers: {
            items: [
              {
                id: 'c1',
                kind: 'chapter',
                timeOffset: 0,
                endOffset: 4000,
                text: 'Browse',
              },
            ],
            kinds,
          },
        },
      },
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 1000,
      top: 0,
      height: 12,
    } as DOMRect);
    const hover = async (x: number) => {
      target.querySelector('.rr-progress')!.dispatchEvent(
        new PointerEvent('pointermove', {
          clientX: x,
          pointerType: 'mouse',
          bubbles: true,
        }),
      );
      await tick();
    };
    const preview = () =>
      target.querySelector('.rr-progress > .rr-seek-preview');
    await hover(200);
    expect(preview()).not.toBeNull();
    expect(preview()!.querySelector('.rr-seek-preview__box')?.textContent).toBe(
      'Browse',
    );
    expect(preview()!.querySelector('.rr-seek-preview__time')).toBeNull();
    await hover(800);
    expect(preview()).not.toBeNull();
    expect(preview()!.querySelector('.rr-seek-preview__box')).toBeNull();
  });

  it('thicken the chapter under the pointer without the seek preview', async () => {
    // The documented chapter setup, with seekPreview left out.
    await mount({ features: { timeline: { markers: { items, kinds } } } });
    const segments = [
      ...target.querySelectorAll<HTMLElement>('.rr-timeline-markers__chapter'),
    ];
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 1000,
      top: 0,
      height: 12,
    } as DOMRect);
    target.querySelector('.rr-progress')!.dispatchEvent(
      new PointerEvent('pointermove', {
        clientX: 500,
        pointerType: 'mouse',
        bubbles: true,
      }),
    );
    await tick();
    expect(
      segments.map((segment) =>
        segment.classList.contains('rr-timeline-markers__chapter--hovered'),
      ),
    ).toEqual([false, true]);
    expect(target.querySelector('.rr-seek-preview')).toBeNull();
    target
      .querySelector('.rr-progress')!
      .dispatchEvent(new PointerEvent('pointerleave'));
    await tick();
    expect(
      segments.some((segment) =>
        segment.classList.contains('rr-timeline-markers__chapter--hovered'),
      ),
    ).toBe(false);
  });

  it('name the chapter that still covers the playhead past a shorter one inside it', async () => {
    await mount({
      features: {
        toolbar: true,
        timeline: {
          markers: {
            kinds,
            items: [
              {
                id: 'a',
                kind: 'chapter',
                timeOffset: 0,
                endOffset: 10000,
                text: 'Whole',
              },
              {
                id: 'b',
                kind: 'chapter',
                timeOffset: 2000,
                endOffset: 4000,
                text: 'Inner',
              },
            ],
          },
        },
      },
    });
    const current = () =>
      target
        .querySelector('.rr-toolbar button[aria-label^="Chapters"]')!
        .getAttribute('aria-label');
    player.goto(3000, false);
    await tick();
    expect(current()).toBe('Chapters, current: Inner');
    player.goto(5000, false);
    await tick();
    expect(current()).toBe('Chapters, current: Whole');
  });

  it('name the chapter the playhead is in beside the time, and go to the start of a picked one', async () => {
    const selected: TimelineMarkerSelection[] = [];
    await mount({
      features: {
        toolbar: true,
        timeline: {
          markers: {
            items,
            kinds,
            onSelect: (selection: TimelineMarkerSelection) =>
              selected.push(selection),
          },
        },
      },
    });
    const trigger = () =>
      target.querySelector<HTMLButtonElement>(
        '.rr-toolbar button[aria-label^="Chapters"]',
      )!;
    expect(trigger().getAttribute('aria-label')).toBe(
      'Chapters, current: Browse',
    );
    expect(trigger().textContent).toBe('Browse');
    player.goto(5000, false);
    await tick();
    expect(trigger().getAttribute('aria-label')).toBe(
      'Chapters, current: Checkout',
    );
    trigger().click();
    await tick();
    const rows = [
      ...target.querySelectorAll<HTMLButtonElement>(
        '.rr-control-panel .rr-chapter',
      ),
    ];
    expect(rows.map((row) => row.textContent)).toEqual([
      '00:00Browse',
      '00:04Checkout',
    ]);
    expect(rows.map((row) => row.getAttribute('aria-current'))).toEqual([
      null,
      'true',
    ]);
    rows[0].click();
    await tick();
    expect(selected.map(({ id, kind }) => [id, kind])).toEqual([
      ['c1', 'chapter'],
    ]);
    expect(target.querySelector('.rr-control-panel')).toBeNull();
    expect(document.activeElement).toBe(trigger());
    expect(player.getReplayer().getCurrentTime()).toBe(0);
    expect(trigger().getAttribute('aria-label')).toBe(
      'Chapters, current: Browse',
    );
  });

  it('keep a long chapter title within the track, the time still shown', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300);
    await mount({
      features: {
        timeline: {
          seekPreview: true,
          markers: {
            kinds,
            items: [
              {
                id: 'c',
                kind: 'chapter',
                timeOffset: 0,
                endOffset: 10000,
                text: 'A very long chapter title '.repeat(8),
              },
            ],
          },
        },
      },
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 300,
      top: 0,
      height: 12,
    } as DOMRect);
    target.querySelector('.rr-progress')!.dispatchEvent(
      new PointerEvent('pointermove', {
        clientX: 150,
        pointerType: 'mouse',
        bubbles: true,
      }),
    );
    await tick();
    await tick();
    const box = target.querySelector<HTMLElement>(
      '.rr-progress > .rr-seek-preview .rr-seek-preview__box',
    )!;
    expect(box.style.maxWidth).toBe('300px');
    expect(box.querySelector('.rr-seek-preview__time')?.textContent).toMatch(
      /^\d\d:\d\d$/,
    );
  });

  it('hide the markers of a kind declared hidden after they show', async () => {
    const features = (kinds: object) => ({
      toolbar: true,
      timeline: {
        markers: {
          kinds,
          items: [
            { id: 'e', kind: 'error', timeOffset: 4000, text: 'TypeError' },
          ],
        },
      },
    });
    await mount({ features: features({}) });
    const marker = () =>
      target.querySelector('.rr-custom-event[aria-label*=": TypeError. "]');
    expect(marker()).not.toBeNull();
    player.$set({
      features: features({ error: { label: 'Errors', hidden: true } }),
    });
    await tick();
    expect(marker()).toBeNull();
  });

  it('offer a way back on for a sole kind that starts hidden', async () => {
    await mount({
      // No recorded notes or custom events: the host's kind is the only one.
      events: [
        ...recording.filter(
          (event) =>
            event.type !== EventType.Annotation &&
            event.type !== EventType.Custom,
        ),
        {
          type: EventType.IncrementalSnapshot,
          timestamp: start + 10000,
          data: {
            source: 1,
            positions: [{ x: 1, y: 1, id: 1, timeOffset: 0 }],
          },
        } as eventWithTime,
      ],
      features: {
        toolbar: true,
        timeline: {
          markers: {
            kinds: { error: { label: 'Errors', hidden: true } },
            items: [
              { id: 'e', kind: 'error', timeOffset: 4000, text: 'TypeError' },
            ],
          },
        },
      },
    });
    target
      .querySelector<HTMLButtonElement>('[aria-label="Timeline tracks"]')!
      .click();
    await tick();
    const errors = target.querySelector<HTMLInputElement>(
      '[role="switch"][aria-label="Errors"]',
    );
    expect(errors?.checked).toBe(false);
    errors!.click();
    await tick();
    expect(
      target.querySelector('[aria-label^="Errors: TypeError. "]'),
    ).not.toBeNull();
    expect(target.querySelector('[role="switch"][aria-label="Errors"]')).toBe(
      errors,
    );
  });

  it('keep the switch of a kind the viewer hid when the other kinds go away', async () => {
    await mount({
      events: [
        ...recording.filter(
          (event) =>
            event.type !== EventType.Annotation &&
            event.type !== EventType.Custom,
        ),
        {
          type: EventType.IncrementalSnapshot,
          timestamp: start + 10000,
          data: {
            source: 1,
            positions: [{ x: 1, y: 1, id: 1, timeOffset: 0 }],
          },
        } as eventWithTime,
      ],
      features: {
        toolbar: true,
        timeline: {
          markers: {
            kinds: { a: { label: 'Alpha' }, b: { label: 'Beta' } },
            items: [
              { id: 'a1', kind: 'a', timeOffset: 3000, text: 'A' },
              { id: 'b1', kind: 'b', timeOffset: 6000, text: 'B' },
            ],
          },
        },
      },
    });
    target
      .querySelector<HTMLButtonElement>('[aria-label="Timeline tracks"]')!
      .click();
    await tick();
    const alpha = () =>
      target.querySelector<HTMLInputElement>(
        '[role="switch"][aria-label="Alpha"]',
      );
    alpha()!.click();
    await tick();
    player.setTimelineMarkers([
      { id: 'a1', kind: 'a', timeOffset: 3000, text: 'A' },
    ]);
    await tick();
    expect(alpha()?.checked).toBe(false);
    const sw = alpha()!;
    sw.click();
    await tick();
    expect(target.querySelector('[aria-label^="Alpha: A. "]')).not.toBeNull();
    expect(alpha()).toBe(sw);
  });

  it('make room in a stack for dots, wider than ticks and wider still when active', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    await mount({
      features: {
        timeline: {
          markers: {
            kinds,
            active: 'p2',
            items: ['p1', 'p2', 'p3'].map((id) => ({
              id,
              kind: 'pageview',
              timeOffset: 5000,
              text: id,
            })),
          },
        },
      },
    });
    const stack = target.querySelector<HTMLButtonElement>(
      '[aria-label^="3 timeline markers: p1. "], [aria-label^="3 "]',
    )!;
    // Two 7px dots, a 10px active one and two 2px gaps.
    expect(stack.parentElement!.style.width).toBe('28px');
    expect(stack.querySelectorAll('.rr-custom-event__tick--dot')).toHaveLength(
      3,
    );
  });

  it('keep host kinds apart from the built-in ones, whatever their names', async () => {
    await mount({
      features: {
        toolbar: true,
        timeline: {
          markers: {
            kinds: {
              'builtin:notes': { label: 'Mine', hidden: true },
              'rr-notes': { label: 'Also mine' },
            },
            items: [
              { id: 'a', kind: 'builtin:notes', timeOffset: 3000, text: 'A' },
              { id: 'b', kind: 'rr-notes', timeOffset: 6000, text: 'B' },
            ],
          },
        },
      },
    });
    target
      .querySelector<HTMLButtonElement>('[aria-label="Timeline tracks"]')!
      .click();
    await tick();
    expect(
      ['Mine', 'Also mine', 'Notes'].map(
        (label) =>
          target.querySelector<HTMLInputElement>(
            `[role="switch"][aria-label="${label}"]`,
          )?.checked,
      ),
    ).toEqual([false, true, true]);
    expect(target.querySelector('[aria-label^="Mine: A. "]')).toBeNull();
    expect(
      target.querySelector('[aria-label^="Also mine: B. "]'),
    ).not.toBeNull();
  });

  it('reject a kind that is not a string', async () => {
    await mount();
    expect(() =>
      player.setTimelineMarkers([
        { id: 'x', timeOffset: 1, text: 'X', kind: 3 as unknown as string },
      ]),
    ).toThrow(TypeError);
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
