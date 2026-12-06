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
      .querySelector<HTMLButtonElement>('[aria-label="Timeline activity"]')!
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
      .querySelector<HTMLButtonElement>('[aria-label="Timeline activity"]')!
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
  // The timeline is 1000px wide here, so 100px is a tenth of the recording,
  // one second of its ten.
  const wide = () =>
    vi
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockReturnValue({ left: 0, width: 1000, top: 0, height: 20 } as DOMRect);
  const pointer = (
    type: string,
    clientX: number,
    on: EventTarget = markerLayer(),
  ) =>
    on.dispatchEvent(
      new PointerEvent(type, { clientX, button: 0, bubbles: true }),
    );
  const lane = () =>
    target.querySelector<HTMLElement>('.rr-timeline-markers__lane');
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

  it('report a section dragged in the lane, and the drag does not seek', async () => {
    const changes: unknown[] = [];
    await mount({
      features: {
        timeline: {
          selection: {
            onCreate: (selection: unknown) => changes.push(selection),
          },
        },
      },
    });
    wide();
    const before = player.getReplayer().getCurrentTime();
    pointer('pointerdown', 700, lane()!);
    pointer('pointermove', 400);
    pointer('pointerup', 300.06);
    markerLayer().click();
    // In whole milliseconds: 300.06px is 3000.6ms.
    expect(changes).toEqual([{ timeOffset: 3001, endOffset: 7000 }]);
    expect(player.getReplayer().getCurrentTime()).toBe(before);
  });

  it('seek on the scrubber when the selection lane is enabled', async () => {
    const changes: unknown[] = [];
    await mount({
      features: {
        timeline: {
          selection: {
            onCreate: (selection: unknown) => changes.push(selection),
          },
        },
      },
    });
    wide();
    target
      .querySelector('.rr-progress')!
      .dispatchEvent(new MouseEvent('click', { clientX: 502, bubbles: true }));
    expect(changes).toEqual([]);
    expect(player.getReplayer().getCurrentTime()).toBe(5020);
  });

  it('report a host range with the end dragged, its start kept', async () => {
    const changes: unknown[] = [];
    await mount({
      features: {
        timeline: {
          markers: {
            items: [range],
            onMarkerChange: (change: unknown) => changes.push(change),
          },
        },
      },
    });
    wide();
    const end = target.querySelector('.rr-custom-event__edge--end')!;
    pointer('pointerdown', 600, end);
    pointer('pointerup', 900);
    expect(changes).toEqual([
      { type: 'adjust', id: 'slow', timeOffset: 2000, endOffset: 9000 },
    ]);
  });

  it('report a host range moved by its bar, its length kept and within the recording', async () => {
    const changes: unknown[] = [];
    await mount({
      features: {
        timeline: {
          markers: {
            items: [range],
            onMarkerChange: (change: unknown) => changes.push(change),
          },
        },
      },
    });
    wide();
    const bar = button('Slow search');
    pointer('pointerdown', 300, bar);
    pointer('pointerup', 400);
    pointer('pointerdown', 300, bar);
    pointer('pointerup', 900);
    expect(changes).toEqual([
      { type: 'adjust', id: 'slow', timeOffset: 3000, endOffset: 7000 },
      { type: 'adjust', id: 'slow', timeOffset: 6000, endOffset: 10000 },
    ]);
  });

  it('select a host range on a click on its bar', async () => {
    const changes: unknown[] = [];
    const selected: TimelineMarkerSelection[] = [];
    await mount({
      features: {
        timeline: {
          markers: {
            items: [range],
            onMarkerChange: (change: unknown) => changes.push(change),
            onSelect: (selection: TimelineMarkerSelection) =>
              selected.push(selection),
          },
        },
      },
    });
    wide();
    const bar = button('Slow search');
    pointer('pointerdown', 300, bar);
    pointer('pointerup', 301);
    markerLayer().click();
    expect(changes).toEqual([]);
    expect(selected.map((selection) => selection.id)).toEqual(['slow']);
  });

  it('keep a short range clickable and resizable', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    const selected: TimelineMarkerSelection[] = [];
    const changes: unknown[] = [];
    await mount({
      features: {
        timeline: {
          markers: {
            // 2 px and 400 px wide on a 1000 px timeline.
            items: [
              { id: 'short', timeOffset: 1000, endOffset: 1020, text: 'Short' },
              range,
            ],
            onMarkerChange: (change: unknown) => changes.push(change),
            onSelect: (selection: TimelineMarkerSelection) =>
              selected.push(selection),
          },
        },
      },
    });
    wide();
    const bar = button('Short');
    const handles = bar.parentElement!.querySelectorAll(
      '.rr-custom-event__stretch',
    );
    expect(handles).toHaveLength(2);
    pointer('pointerdown', 104, bar);
    pointer('pointerup', 104);
    expect(selected.map((selection) => selection.id)).toEqual(['short']);
    pointer('pointerdown', 112, handles[1]);
    pointer('pointerup', 212);
    expect(changes).toEqual([
      { type: 'adjust', id: 'short', timeOffset: 1000, endOffset: 2020 },
    ]);
  });

  it('offer no lane or ends without onMarkerChange', async () => {
    await mount({ features: { timeline: { markers: { items: [range] } } } });
    expect(lane()).toBeNull();
    expect(target.querySelector('.rr-custom-event__edge')).toBeNull();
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

describe('moving a range on the compressed timeline', () => {
  it('slides with the pointer where idle time is drawn narrower', async () => {
    const move = (at: number): eventWithTime =>
      ({
        type: EventType.IncrementalSnapshot,
        timestamp: start + at,
        data: {
          source: 1,
          positions: [{ x: 1, y: 1, id: 1, timeOffset: 0 }],
        },
      } as eventWithTime);
    const changes: { timeOffset: number; endOffset: number }[] = [];
    await mount({
      events: [
        recording[0],
        move(500),
        move(1000),
        move(9000),
        move(9500),
        recording[2],
      ],
      inactivePeriodThreshold: 1000,
      features: {
        timeline: {
          // The 8 s idle stretch takes 20% of the width, from 40% to 60%.
          compressInactive: { maxIdleShare: 0.2 },
          markers: {
            items: [
              { id: 'late', timeOffset: 9000, endOffset: 9500, text: 'Late' },
            ],
            onMarkerChange: (change: {
              timeOffset: number;
              endOffset: number;
            }) => changes.push(change),
          },
        },
      },
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 1000,
      top: 0,
      height: 20,
    } as DOMRect);
    const bar = button('Late');
    bar.dispatchEvent(
      new PointerEvent('pointerdown', {
        clientX: 700,
        button: 0,
        bubbles: true,
      }),
    );
    const place = () => {
      const { left, width } = bar.parentElement!.style;
      return [parseFloat(left), parseFloat(width)];
    };
    const [left, width] = place();
    markerLayer().dispatchEvent(
      new PointerEvent('pointermove', {
        clientX: 500,
        button: 0,
        bubbles: true,
      }),
    );
    await tick();
    expect(place()[0]).toBeCloseTo(left - 20);
    expect(place()[1]).toBeCloseTo(width);
    markerLayer().dispatchEvent(
      new PointerEvent('pointerup', { clientX: 500, button: 0, bubbles: true }),
    );
    expect(changes).toHaveLength(1);
    // The same width covers more time in the idle stretch.
    expect(changes[0].endOffset - changes[0].timeOffset).toBeGreaterThan(500);
  });
});

describe('moving a range while the activity overview changes', () => {
  it('drops the drag, as the timeline under it changed', async () => {
    const onMarkerChange = vi.fn();
    const overview = {
      version: 1 as const,
      startTime: start,
      durationMs: 10000,
      buckets: [],
      clicks: [],
      navigations: [],
    };
    const features = (idlePeriods: [number, number][]) => ({
      timeline: {
        compressInactive: true,
        activityGraph: { overview: { ...overview, idlePeriods } },
        markers: {
          items: [
            { id: 'r', timeOffset: 1000, endOffset: 2000, text: 'Range' },
          ],
          onMarkerChange,
        },
      },
    });
    await mount({ features: features([]) });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 1000,
      top: 0,
      height: 20,
    } as DOMRect);
    const pointer = (type: string, clientX: number, on: EventTarget) =>
      on.dispatchEvent(
        new PointerEvent(type, { clientX, button: 0, bubbles: true }),
      );
    const drag = async (change: () => void) => {
      pointer('pointerdown', 150, button('Range'));
      pointer('pointermove', 300, markerLayer());
      await tick();
      change();
      await tick();
      pointer('pointerup', 250, markerLayer());
      await tick();
    };
    await drag(() => {});
    expect(onMarkerChange).toHaveBeenCalledTimes(1);
    await drag(() => player.$set({ features: features([[3000, 9000]]) }));
    expect(onMarkerChange).toHaveBeenCalledTimes(1);
  });
});

describe('moving a short range', () => {
  it('reports at least a millisecond, also against the end of the recording', async () => {
    const changes: { timeOffset: number; endOffset: number }[] = [];
    await mount({
      features: {
        timeline: {
          markers: {
            items: [
              {
                id: 'short',
                timeOffset: 5000.5,
                endOffset: 5000.9,
                text: 'Short',
              },
            ],
            onMarkerChange: (change: {
              timeOffset: number;
              endOffset: number;
            }) => changes.push(change),
          },
        },
      },
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 1000,
      top: 0,
      height: 20,
    } as DOMRect);
    for (const clientX of [200, 1000]) {
      button('Short').dispatchEvent(
        new PointerEvent('pointerdown', {
          clientX: 500,
          button: 0,
          bubbles: true,
        }),
      );
      markerLayer().dispatchEvent(
        new PointerEvent('pointerup', { clientX, button: 0, bubbles: true }),
      );
      await tick();
    }
    expect(
      changes.map(({ timeOffset, endOffset }) => [timeOffset, endOffset]),
    ).toEqual([
      [2001, 2002],
      [9999, 10000],
    ]);
  });
});

describe('dragging a range', () => {
  it('closes the panel and keeps it closed until the drag ends', async () => {
    await mount({
      features: {
        timeline: {
          markers: {
            items: [
              { id: 'r', timeOffset: 2000, endOffset: 6000, text: 'Range' },
            ],
            onMarkerChange: () => {},
          },
        },
      },
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 1000,
      top: 0,
      height: 20,
    } as DOMRect);
    const bar = button('Range');
    const panel = () => target.querySelector('[role="tooltip"]');
    bar.dispatchEvent(new MouseEvent('mouseenter'));
    await tick();
    expect(panel()).not.toBeNull();
    target.querySelector('.rr-custom-event__edge--end')!.dispatchEvent(
      new PointerEvent('pointerdown', {
        clientX: 0,
        button: 0,
        bubbles: true,
      }),
    );
    await tick();
    expect(panel()).toBeNull();
    bar.dispatchEvent(new MouseEvent('mouseenter'));
    await tick();
    expect(panel()).toBeNull();
    markerLayer().dispatchEvent(
      new PointerEvent('pointerup', { clientX: 0, button: 0, bubbles: true }),
    );
    bar.dispatchEvent(new MouseEvent('mouseenter'));
    await tick();
    expect(panel()).not.toBeNull();
  });
});

describe('range drags, guarded', () => {
  const range = { id: 'r', timeOffset: 2000, endOffset: 6000, text: 'Range' };
  const wide = () =>
    vi
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockReturnValue({ left: 0, width: 1000, top: 0, height: 20 } as DOMRect);
  const pointer = (
    type: string,
    clientX: number,
    on: EventTarget = markerLayer(),
    pointerId = 1,
  ) =>
    on.dispatchEvent(
      new PointerEvent(type, { clientX, button: 0, bubbles: true, pointerId }),
    );
  const changes: { timeOffset: number; endOffset: number }[] = [];
  const mountRange = (items: object[] = [range]) =>
    mount({
      features: {
        timeline: {
          markers: {
            items,
            onMarkerChange: (change: {
              timeOffset: number;
              endOffset: number;
            }) => changes.push(change),
          },
          selection: {
            onCreate: (selection: { timeOffset: number; endOffset: number }) =>
              changes.push(selection),
          },
        },
      },
    });
  afterEach(() => {
    changes.length = 0;
  });

  it('recovers when capture fails and the first pointer releases elsewhere', async () => {
    await mountRange();
    wide();
    const layer = markerLayer();
    Object.defineProperty(layer, 'setPointerCapture', {
      configurable: true,
      value: () => {
        throw new Error('inactive pointer');
      },
    });
    pointer('pointerdown', 300, button('Range'), 1);
    pointer('pointerup', 530, document.body, 1);
    Object.defineProperty(layer, 'setPointerCapture', { value: () => {} });
    pointer('pointerdown', 300, button('Range'), 2);
    pointer('pointermove', 400, layer, 2);
    pointer('pointerup', 400, layer, 2);
    expect(changes).toHaveLength(1);
  });
  it('select a host range with the text it has at release', async () => {
    const selected: TimelineMarkerSelection[] = [];
    await mount({
      features: {
        timeline: {
          markers: {
            items: [range],
            onMarkerChange: () => {},
            onSelect: (selection: TimelineMarkerSelection) =>
              selected.push(selection),
          },
        },
      },
    });
    wide();
    pointer('pointerdown', 300, button('Range'));
    player.setTimelineMarkers([{ ...range, text: 'Range, renamed' }]);
    await tick();
    pointer('pointerup', 300);
    expect(selected.map((selection) => selection.text)).toEqual([
      'Range, renamed',
    ]);
  });

  it('show no seek preview while a drag follows the pointer', async () => {
    await mount({
      features: {
        timeline: {
          seekPreview: true,
          selection: { onCreate: () => {} },
        },
      },
    });
    wide();
    pointer(
      'pointermove',
      300,
      target.querySelector('.rr-timeline-markers__lane')!,
    );
    await tick();
    expect(
      target.querySelector('.rr-progress > .rr-seek-preview'),
    ).not.toBeNull();
    pointer(
      'pointerdown',
      100,
      target.querySelector('.rr-timeline-markers__lane')!,
    );
    pointer('pointermove', 500);
    await tick();
    expect(target.querySelector('.rr-progress > .rr-seek-preview')).toBeNull();
    pointer('pointerup', 500);
  });

  it('move the dragged bar itself, with guides to the track and their times', async () => {
    await mountRange();
    wide();
    const container = () => button('Range').parentElement!;
    const guides = () => [
      ...target.querySelectorAll<HTMLElement>(
        '.rr-timeline-markers .rr-seek-preview',
      ),
    ];
    pointer('pointerdown', 300, button('Range'));
    await tick();
    expect(guides()).toHaveLength(0);
    pointer('pointermove', 500);
    await tick();
    expect([container().style.left, container().style.width]).toEqual([
      '40%',
      '40%',
    ]);
    expect(
      guides().map((guide) => [guide.style.left, guide.textContent?.trim()]),
    ).toEqual([
      ['40%', '00:04'],
      ['80%', '00:08'],
    ]);
    expect(target.querySelector('.rr-timeline-markers__draft')).toBeNull();
    pointer('pointerup', 500);
    await tick();
    expect(guides()).toHaveLength(0);
  });

  it('fit drag guides to a track resized while the pointer holds still', async () => {
    const callbacks: (() => void)[] = [];
    class TestResizeObserver implements ResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        callbacks.push(() => callback([], this));
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    let width = 1000;
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(
      () => width,
    );
    await mountRange();
    wide();
    const boxes = () => [
      ...target.querySelectorAll<HTMLElement>(
        '.rr-timeline-markers .rr-seek-preview__box',
      ),
    ];
    pointer('pointerdown', 300, button('Range'));
    pointer('pointermove', 500);
    await tick();
    expect(boxes().map((box) => box.style.maxWidth)).toEqual([
      '1000px',
      '1000px',
    ]);
    width = 400;
    for (const resize of callbacks) resize();
    await tick();
    expect(boxes().map((box) => box.style.maxWidth)).toEqual([
      '400px',
      '400px',
    ]);
    pointer('pointerup', 500);
  });

  it('draw a new section in the first row, over a range it crosses', async () => {
    await mountRange();
    wide();
    const draft = () =>
      target.querySelector<HTMLElement>('.rr-timeline-markers__draft');
    const depth = () =>
      target
        .querySelector<HTMLElement>('.rr-controller')!
        .style.getPropertyValue('--rr-marker-depth');
    const before = depth();
    pointer(
      'pointerdown',
      300,
      target.querySelector('.rr-timeline-markers__lane')!,
    );
    pointer('pointermove', 500);
    await tick();
    const line = draft()?.closest('.rr-timeline-markers__rows-content');
    expect(line).not.toBeNull();
    expect(draft()?.style.top).toBe('2px');
    expect(line!.lastElementChild).toBe(draft());
    expect(depth()).toBe(before);
    pointer('pointerup', 500);
  });

  it('keep a range with movable: false in place, still selectable', async () => {
    const selected: TimelineMarkerSelection[] = [];
    await mount({
      features: {
        timeline: {
          markers: {
            items: [{ ...range, movable: false }],
            onMarkerChange: (change: {
              timeOffset: number;
              endOffset: number;
            }) => changes.push(change),
            onSelect: (selection: TimelineMarkerSelection) =>
              selected.push(selection),
          },
        },
      },
    });
    wide();
    expect(target.querySelector('.rr-custom-event__edge')).toBeNull();
    pointer('pointerdown', 300, button('Range'));
    pointer('pointermove', 600);
    pointer('pointerup', 600);
    button('Range').click();
    expect(changes).toEqual([]);
    expect(selected.map((selection) => selection.id)).toEqual(['r']);
    expect(() =>
      player.setTimelineMarkers([
        { ...range, movable: 'no' as unknown as boolean },
      ]),
    ).toThrow(TypeError);
  });

  it('leave the layout alone for a click in the lane', async () => {
    await mountRange([]);
    wide();
    const depth = () =>
      target
        .querySelector<HTMLElement>('.rr-controller')!
        .style.getPropertyValue('--rr-marker-depth');
    const before = depth();
    pointer(
      'pointerdown',
      300,
      target.querySelector('.rr-timeline-markers__lane')!,
    );
    await tick();
    expect(target.querySelector('.rr-timeline-markers__draft')).toBeNull();
    expect(depth()).toBe(before);
    pointer('pointerup', 301);
  });

  it('end without a report when the host makes the dragged range unmovable', async () => {
    await mountRange();
    wide();
    pointer('pointerdown', 300, button('Range'));
    pointer('pointermove', 500);
    player.setTimelineMarkers([{ ...range, movable: false }]);
    await tick();
    pointer('pointerup', 500);
    expect(changes).toEqual([]);
  });

  it('marks each lane click without moving the playhead', async () => {
    await mountRange([]);
    wide();
    const before = player.getReplayer().getCurrentTime();
    const lane = target.querySelector('.rr-timeline-markers__lane')!;
    for (const x of [300, 302, 700]) {
      pointer('pointerdown', x, lane);
      pointer('pointerup', x);
    }
    expect(changes).toEqual([
      { timeOffset: 3000 },
      { timeOffset: 3020 },
      { timeOffset: 7000 },
    ]);
    expect(player.getReplayer().getCurrentTime()).toBe(before);
  });

  it('stretches or moves a point through the same edit callback', async () => {
    const onChange = vi.fn();
    await mount({
      features: {
        timeline: {
          selectionTracks: [
            {
              id: 'notes',
              label: 'Notes',
              items: [{ id: 'p', timeOffset: 3000, text: 'Point' }],
              onChange,
            },
          ],
        },
      },
    });
    wide();
    const layer = target.querySelector(
      '[data-rr-selection-track] .rr-timeline-markers',
    )!;
    const drag = (selector: string, from: number, to: number) => {
      pointer('pointerdown', from, layer.querySelector(selector)!);
      pointer('pointermove', to, layer);
      pointer('pointerup', to, layer);
    };
    drag('.rr-custom-event__stretch--end', 306, 506);
    drag('button[data-marker-key]', 300, 400);
    expect(onChange.mock.calls).toEqual([
      [{ type: 'adjust', id: 'p', timeOffset: 3000, endOffset: 5000 }],
      [{ type: 'adjust', id: 'p', timeOffset: 4000 }],
    ]);
  });

  it('marks a lane click inside a closed shadow root', async () => {
    const host = document.body.appendChild(document.createElement('div'));
    const root = host.attachShadow({ mode: 'closed' });
    target = document.createElement('div');
    root.append(target);
    player = new Player({
      target,
      props: {
        events: recording,
        autoPlay: false,
        skipInactive: false,
        features: {
          timeline: {
            selection: {
              onCreate: (selection: {
                timeOffset: number;
                endOffset: number;
              }) => changes.push(selection),
            },
          },
        },
      },
    });
    await tick();
    wide();
    const lane = target.querySelector('.rr-timeline-markers__lane')!;
    const layer = target.querySelector('.rr-timeline-markers')!;
    // Browsers show listeners outside a closed root only its host.
    const press = (type: string, on: Element) => {
      const event = new PointerEvent(type, {
        clientX: 300,
        button: 0,
        bubbles: true,
        composed: true,
        pointerId: 1,
      });
      const path = event.composedPath.bind(event);
      event.composedPath = () =>
        event.currentTarget === document
          ? [host, document.body, document.documentElement, document, window]
          : path();
      on.dispatchEvent(event);
    };
    try {
      press('pointerdown', lane);
      press('pointerup', layer);
      expect(changes).toEqual([{ timeOffset: 3000 }]);
    } finally {
      player.$destroy();
      host.remove();
    }
  });

  it('report no drag in the lane right after live mode is set', async () => {
    await mountRange([]);
    wide();
    player.getReplayer().setConfig({ liveMode: true });
    const lane = target.querySelector('.rr-timeline-markers__lane')!;
    pointer('pointerdown', 300, lane);
    pointer('pointermove', 600);
    pointer('pointerup', 600);
    expect(changes).toEqual([]);
  });

  it('add no marker while Notes is off and the last note is gone', async () => {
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
            onMarkerChange: (change: {
              timeOffset: number;
              endOffset: number;
            }) => changes.push(change),
          },
        },
      },
    });
    target
      .querySelector<HTMLButtonElement>('[aria-label="Timeline activity"]')!
      .click();
    await tick();
    target
      .querySelector<HTMLElement>('[role="switch"][aria-label="Notes"]')!
      .click();
    await tick();
    player.setTimelineMarkers([]);
    await tick();
    target.querySelector('.rr-player')!.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'm',
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
    expect(changes).toEqual([]);
    expect(target.querySelector('.rr-timeline-markers__lane')).toBeNull();
  });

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
        '[aria-label="Timeline activity"]',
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

  it('add a point on M at the playhead moment right after earlier events arrive', async () => {
    const created: unknown[] = [];
    await mount({
      features: {
        timeline: {
          compressInactive: true,
          selection: {
            onCreate: (selection: unknown) => created.push(selection),
          },
        },
      },
    });
    // No frame passes, so the timeline has not caught up yet.
    player.addEvent({
      type: EventType.Custom,
      timestamp: start - 2000,
      data: { tag: 'early', payload: {} },
    });
    target.querySelector('.rr-player')!.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'm',
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
    expect(created).toEqual([{ timeOffset: 2000 }]);
  });

  it('stop a range drag when its kind makes it a chapter', async () => {
    await mount({
      features: {
        timeline: {
          markers: {
            kinds: {
              section: { label: 'Section' },
              chapter: { label: 'Chapter', display: 'chapter' },
            },
            items: [{ ...range, kind: 'section' }],
            onMarkerChange: (change: {
              timeOffset: number;
              endOffset: number;
            }) => changes.push(change),
          },
        },
      },
    });
    wide();
    pointer(
      'pointerdown',
      300,
      target.querySelector('[aria-label^="Section: Range. "]')!,
    );
    pointer('pointermove', 500);
    player.setTimelineMarkers([{ ...range, kind: 'chapter' }]);
    await tick();
    pointer('pointerup', 500);
    expect(changes).toEqual([]);
  });

  it('add no point on M right after live mode is set', async () => {
    await mountRange([]);
    player.getReplayer().setConfig({ liveMode: true });
    target.querySelector('.rr-player')!.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'm',
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
    expect(changes).toEqual([]);
  });

  it('stop drawing a drag the moment its range changes under it', async () => {
    await mountRange();
    wide();
    const guides = () =>
      target.querySelectorAll('.rr-timeline-markers .rr-seek-preview');
    pointer('pointerdown', 300, button('Range'));
    pointer('pointermove', 500);
    await tick();
    expect(guides()).toHaveLength(2);
    player.setTimelineMarkers([{ ...range, timeOffset: 1000 }]);
    await tick();
    expect(guides()).toHaveLength(0);
    pointer('pointerup', 500);
    expect(changes).toEqual([]);
  });

  it('offer the lane with the selection add-on alone, and never for onMarkerChange', async () => {
    await mount({
      features: {
        timeline: { markers: { items: [range], onMarkerChange: () => {} } },
      },
    });
    expect(target.querySelector('.rr-timeline-markers__lane')).toBeNull();
    player.$destroy();
    await mount({
      features: { timeline: { selection: { onCreate: () => {} } } },
    });
    expect(target.querySelector('.rr-timeline-markers__lane')).not.toBeNull();
    expect(target.querySelector('.rr-timeline--markers')).not.toBeNull();
  });

  it('add a point at the playhead on M, unless the key is typed into a field', async () => {
    await mountRange([]);
    player.goto(4321, false);
    await tick();
    const press = (on: Element, init: KeyboardEventInit = {}) =>
      on.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'm',
          bubbles: true,
          cancelable: true,
          composed: true,
          ...init,
        }),
      );
    const slider = target.querySelector('[role="slider"]')!;
    press(slider);
    press(slider, { ctrlKey: true });
    const field = document.createElement('input');
    target.querySelector('.rr-controller')!.append(field);
    press(field);
    expect(changes).toEqual([{ timeOffset: 4321 }]);
  });

  it("leave M to a field focused inside a web component's closed shadow root", async () => {
    await mountRange([]);
    player.goto(4321, false);
    await tick();
    // A web component in the player, with a field in its closed root.
    const host = document.createElement('div');
    target.querySelector('.rr-controller')!.append(host);
    const shadow = host.attachShadow({ mode: 'closed' });
    const field = document.createElement('input');
    shadow.append(field);
    field.focus();
    // Browsers retarget a key typed in a closed root to its host for
    // listeners outside; happy-dom does not, so the path is hidden by hand.
    const typed = new KeyboardEvent('keydown', {
      key: 'm',
      bubbles: true,
      cancelable: true,
      composed: true,
    });
    const path = typed.composedPath.bind(typed);
    let routed = false;
    typed.composedPath = () => {
      if (!routed) {
        routed = true;
        return path();
      }
      return path().filter(
        (node) =>
          !(node instanceof Node && node.getRootNode() === shadow) &&
          node !== shadow,
      );
    };
    try {
      expect(field.dispatchEvent(typed)).toBe(true);
      expect(changes).toEqual([]);
    } finally {
      field.blur();
      host.remove();
    }
    target.querySelector('.rr-player')!.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'm',
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
    expect(changes).toEqual([{ timeOffset: 4321 }]);
  });

  it('give M to the innermost player, also inside a closed shadow root', async () => {
    const outerChanges: unknown[] = [];
    const innerChanges: unknown[] = [];
    await mount({
      features: {
        timeline: {
          selection: {
            onCreate: (selection: unknown) => outerChanges.push(selection),
          },
        },
      },
    });
    const outer = target.querySelector('.rr-player')!;
    const press = (on: Element) =>
      on.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'm',
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
    const mountInner = (into: Element, timeline: object) =>
      new Player({
        target: into,
        props: {
          events: recording,
          autoPlay: false,
          features: { timeline },
        },
      });
    const plain = document.createElement('div');
    outer.append(plain);
    const quiet = mountInner(plain, { markers: {} });
    const host = document.createElement('div');
    outer.append(host);
    const shadow = host.attachShadow({ mode: 'closed' });
    const inner = document.createElement('div');
    shadow.append(inner);
    const taking = mountInner(inner, {
      selection: {
        onCreate: (selection: unknown) => innerChanges.push(selection),
      },
    });
    try {
      await tick();
      press(plain.querySelector('.rr-player')!);
      press(inner.querySelector('.rr-player')!);
      expect(outerChanges).toEqual([]);
      expect(innerChanges).toHaveLength(1);
      press(
        target.querySelector('.rr-player > .rr-controller [role="slider"]')!,
      );
      expect(outerChanges).toHaveLength(1);
    } finally {
      quiet.$destroy();
      taking.$destroy();
    }
  });

  it('report nothing for a drag whose pointer the browser takes back', async () => {
    await mountRange([]);
    wide();
    pointer(
      'pointerdown',
      100,
      target.querySelector('.rr-timeline-markers__lane')!,
    );
    pointer('pointermove', 500);
    await tick();
    expect(target.querySelector('.rr-timeline-markers__draft')).not.toBeNull();
    pointer('lostpointercapture', 500);
    await tick();
    expect(target.querySelector('.rr-timeline-markers__draft')).toBeNull();
    pointer('pointerup', 500);
    expect(changes).toEqual([]);
  });

  it('report nothing for an end dragged onto the other end', async () => {
    await mountRange();
    wide();
    pointer(
      'pointerdown',
      600,
      target.querySelector('.rr-custom-event__edge--end')!,
    );
    pointer('pointerup', 200);
    expect(changes).toEqual([]);
  });

  it('follow only the pointer that started the drag', async () => {
    await mountRange([]);
    wide();
    pointer(
      'pointerdown',
      100,
      target.querySelector('.rr-timeline-markers__lane')!,
      1,
    );
    pointer('pointerup', 900, markerLayer(), 2);
    expect(changes).toEqual([]);
    pointer('pointerup', 300, markerLayer(), 1);
    expect(changes).toEqual([{ timeOffset: 1000, endOffset: 3000 }]);
  });

  it('end without a report when the host replaces the dragged range', async () => {
    await mountRange();
    wide();
    pointer('pointerdown', 300, button('Range'));
    player.setTimelineMarkers([
      { ...range, timeOffset: 1000, endOffset: 3000 },
    ]);
    await tick();
    pointer('pointerup', 500);
    expect(changes).toEqual([]);
  });

  it('suppress the click after a drag that came back to its start', async () => {
    const selected: unknown[] = [];
    await mount({
      features: {
        timeline: {
          markers: {
            items: [range],
            onMarkerChange: () => {},
            onSelect: (selection: unknown) => selected.push(selection),
          },
        },
      },
    });
    wide();
    const bar = button('Range');
    pointer('pointerdown', 300, bar);
    pointer('pointermove', 600);
    pointer('pointerup', 301);
    markerLayer().click();
    expect(selected).toEqual([]);
  });

  it('keep a drag going when the host sets equal features during it', async () => {
    const features = () => ({
      timeline: {
        compressInactive: true,
        markers: {
          items: [range],
          onMarkerChange: (change: { timeOffset: number; endOffset: number }) =>
            changes.push(change),
        },
      },
    });
    await mount({ features: features() });
    wide();
    pointer('pointerdown', 300, button('Range'));
    pointer('pointermove', 500);
    await tick();
    player.$set({ features: features() });
    await tick();
    pointer('pointerup', 500);
    expect(changes).toHaveLength(1);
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

  it('keep a dragged range in its row when a range above it goes away', async () => {
    await mountRange([
      { id: 'a', timeOffset: 1000, endOffset: 5000, text: 'Above' },
      range,
    ]);
    wide();
    const row = () => button('Range').parentElement!.style.top;
    expect(row()).toBe('20px');
    pointer('pointerdown', 300, button('Range'));
    pointer('pointermove', 500);
    await tick();
    player.setTimelineMarkers([range]);
    await tick();
    expect(row()).toBe('20px');
    pointer('pointerup', 500);
    await tick();
    expect(row()).toBe('2px');
  });

  it('select a range from a press on its end that does not drag', async () => {
    const selected: TimelineMarkerSelection[] = [];
    await mount({
      features: {
        timeline: {
          markers: {
            items: [range],
            onMarkerChange: () => {},
            onSelect: (selection: TimelineMarkerSelection) =>
              selected.push(selection),
          },
        },
      },
    });
    wide();
    const end = button('Range').parentElement!.querySelector(
      '.rr-custom-event__edge--end',
    )!;
    pointer('pointerdown', 598, end);
    pointer('pointerup', 598);
    expect(selected.map(({ id }) => id)).toEqual(['r']);
  });

  it('move a range set past the end as the part the recording covers', async () => {
    await mountRange([
      { id: 'long', timeOffset: 0, endOffset: 20000, text: 'Long' },
    ]);
    wide();
    pointer('pointerdown', 500, button('Long'));
    pointer('pointerup', 300);
    expect(changes).toEqual([
      expect.objectContaining({ timeOffset: 0, endOffset: 10000 }),
    ]);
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

  it('resizes a range set past the end within the recording', async () => {
    const changes: { timeOffset: number; endOffset: number }[] = [];
    await mount({
      features: {
        timeline: {
          markers: {
            items: [
              { id: 'long', timeOffset: 2000, endOffset: 20000, text: 'Long' },
            ],
            onMarkerChange: (change: {
              timeOffset: number;
              endOffset: number;
            }) => changes.push(change),
          },
        },
      },
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 1000,
      top: 0,
      height: 20,
    } as DOMRect);
    target.querySelector('.rr-custom-event__edge--start')!.dispatchEvent(
      new PointerEvent('pointerdown', {
        clientX: 200,
        button: 0,
        bubbles: true,
      }),
    );
    markerLayer().dispatchEvent(
      new PointerEvent('pointerup', { clientX: 300, button: 0, bubbles: true }),
    );
    expect(changes).toEqual([
      expect.objectContaining({ timeOffset: 3000, endOffset: 10000 }),
    ]);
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

  it('does not open a different track tooltip under a dismissed panel until the pointer moves', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    await mount({
      features: {
        timeline: {
          selectionTracks: [
            {
              id: 'upper',
              label: 'Upper',
              items: [{ id: 'a', timeOffset: 5000, text: 'First' }],
            },
            {
              id: 'lower',
              label: 'Lower',
              items: [{ id: 'b', timeOffset: 5000, text: 'Second' }],
            },
          ],
        },
      },
    });
    const trigger = (id: string) =>
      target.querySelector<HTMLButtonElement>(
        `[data-rr-selection-track="${id}"] button`,
      )!;
    const panel = () => target.querySelector('[role="tooltip"]');
    trigger('lower').dispatchEvent(mouseAt('mouseenter', 75));
    await tick();
    mockHoverPath(trigger('lower'), panel()!);
    trigger('lower').dispatchEvent(mouseAt('mouseleave', 65));
    panel()!.dispatchEvent(mouseAt('mouseenter', 45));

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await tick();
    trigger('upper').dispatchEvent(mouseAt('mouseenter', 45));
    await tick();
    expect(panel()).toBeNull();

    document.dispatchEvent(mouseAt('mousemove', 46));
    trigger('upper').dispatchEvent(mouseAt('mouseenter', 45));
    await tick();
    expect(panel()?.textContent).toContain('First');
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

  it('swallows the click that ends a drag the host cancelled', async () => {
    const selected: unknown[] = [];
    const range = { id: 'r', timeOffset: 2000, endOffset: 6000, text: 'Range' };
    await mount({
      features: {
        timeline: {
          markers: {
            items: [range],
            onMarkerChange: () => {},
            onSelect: (selection: unknown) => selected.push(selection),
          },
        },
      },
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 1000,
      top: 0,
      height: 20,
    } as DOMRect);
    const pointer = (
      type: string,
      clientX: number,
      on: EventTarget = markerLayer(),
    ) =>
      on.dispatchEvent(
        new PointerEvent(type, { clientX, button: 0, bubbles: true }),
      );
    pointer('pointerdown', 300, button('Range'));
    pointer('pointermove', 500);
    player.setTimelineMarkers([{ ...range, timeOffset: 1000 }]);
    await tick();
    pointer('pointerup', 500);
    markerLayer().click();
    expect(selected).toEqual([]);
  });
});

describe('removing markers', () => {
  const removals: string[] = [];
  const items = [
    { id: 'point', timeOffset: 4000, text: 'Point' },
    { id: 'range', timeOffset: 6000, endOffset: 8000, text: 'Range' },
    { id: 'a', timeOffset: 9000, text: 'A' },
    { id: 'b', timeOffset: 9000, text: 'B' },
  ];
  const mountRemovable = (onRemove?: (removal: { id: string }) => void) => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    return mount({
      features: {
        timeline: { markers: { items, ...(onRemove ? { onRemove } : {}) } },
      },
    });
  };
  const press = (element: Element, key: string) =>
    element.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    );
  afterEach(() => {
    removals.length = 0;
  });

  it('reports Delete or Backspace on a focused host marker, and only on one', async () => {
    await mountRemovable(({ id }) => removals.push(id));
    expect(press(button('Point'), 'Delete')).toBe(false);
    press(button('Range'), 'Backspace');
    // A recorded marker, and a stack's button that stands for two markers.
    press(button('Recorded'), 'Delete');
    press(
      target.querySelector('[aria-label^="2 timeline markers: A. "]')!,
      'Delete',
    );
    expect(removals).toEqual(['point', 'range']);
    expect(button('Point').getAttribute('aria-keyshortcuts')).toBe('Delete');
  });

  it('removes from the list with Delete on a choice or its Remove button', async () => {
    await mountRemovable(({ id }) => removals.push(id));
    target
      .querySelector<HTMLButtonElement>(
        '[aria-label^="2 timeline markers: A. "]',
      )!
      .click();
    await tick();
    press(button('A'), 'Delete');
    target
      .querySelector<HTMLButtonElement>(
        '[aria-label="Remove Timeline marker: B"]',
      )!
      .click();
    expect(removals).toEqual(['a', 'b']);
  });

  it('keeps a preview with a Remove button open while the pointer moves to it', async () => {
    vi.useFakeTimers();
    try {
      await mountRemovable(({ id }) => removals.push(id));
      const point = button('Point');
      point.dispatchEvent(new MouseEvent('mouseenter'));
      await tick();
      const panel = () => target.querySelector('[role="tooltip"]');
      mockHoverPath(point, panel()!);
      point.dispatchEvent(mouseAt('mouseleave', 65));
      await tick();
      expect(panel()).not.toBeNull();
      panel()!.dispatchEvent(mouseAt('mouseenter', 45));
      vi.advanceTimersByTime(1000);
      await tick();
      expect(panel()).not.toBeNull();
      target
        .querySelector<HTMLButtonElement>(
          '[aria-label="Remove Timeline marker: Point"]',
        )!
        .click();
      expect(removals).toEqual(['point']);
      panel()!.dispatchEvent(new MouseEvent('mouseleave'));
      vi.advanceTimersByTime(300);
      await tick();
      expect(panel()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers no removal without onRemove', async () => {
    await mountRemovable();
    const point = button('Point');
    expect(point.hasAttribute('aria-keyshortcuts')).toBe(false);
    expect(press(point, 'Delete')).toBe(true);
    point.dispatchEvent(new MouseEvent('mouseenter'));
    await tick();
    expect(target.querySelector('.rr-custom-event__remove')).toBeNull();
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
      .querySelector<HTMLButtonElement>('[aria-label="Timeline activity"]')!
      .click();
    await tick();
    expect(
      switches().filter(
        ([label]) =>
          label !== 'Activity graph' &&
          !String(label).match(/^(Input|Scroll|Mouse|Clicks|Page changes)/),
      ),
    ).toEqual([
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

  it('remove a chapter from the list with Delete or its trash can, when the host allows', async () => {
    const removed: string[] = [];
    await mount({
      features: {
        toolbar: true,
        timeline: {
          markers: {
            items,
            kinds,
            onRemove: ({ id }: { id: string }) => removed.push(id),
          },
        },
      },
    });
    target
      .querySelector<HTMLButtonElement>(
        '.rr-toolbar button[aria-label^="Chapters"]',
      )!
      .click();
    await tick();
    const rows = [
      ...target.querySelectorAll<HTMLButtonElement>(
        '.rr-control-panel .rr-chapter',
      ),
    ];
    rows[1].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }),
    );
    target
      .querySelector<HTMLButtonElement>(
        '[aria-label="Remove chapter: Browse"]',
      )!
      .click();
    expect(removed).toEqual(['c2', 'c1']);
  });

  it('move focus to the timeline when the last chapter is removed', async () => {
    let shown = items.filter((item) => item.id === 'c1');
    await mount({
      features: {
        toolbar: true,
        timeline: {
          markers: {
            items: shown,
            kinds,
            onRemove: ({ id }: { id: string }) => {
              shown = shown.filter((item) => item.id !== id);
              player.setTimelineMarkers(shown);
            },
          },
        },
      },
    });
    target
      .querySelector<HTMLButtonElement>(
        '.rr-toolbar button[aria-label^="Chapters"]',
      )!
      .click();
    await tick();
    const row = target.querySelector<HTMLButtonElement>(
      '.rr-control-panel .rr-chapter',
    )!;
    row.focus();
    row.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }),
    );
    await tick();
    expect(
      target.querySelector('.rr-toolbar button[aria-label^="Chapters"]'),
    ).toBeNull();
    expect(document.activeElement).toBe(
      target.querySelector('[role="slider"][aria-label="Playback position"]'),
    );
  });

  it('offer no removal in the chapter list without onRemove', async () => {
    await mount({
      features: {
        toolbar: true,
        timeline: { markers: { items, kinds, onRemove: undefined } },
      },
    });
    target
      .querySelector<HTMLButtonElement>(
        '.rr-toolbar button[aria-label^="Chapters"]',
      )!
      .click();
    await tick();
    expect(target.querySelector('[aria-label^="Remove chapter"]')).toBeNull();
    const row = target.querySelector<HTMLButtonElement>(
      '.rr-control-panel .rr-chapter',
    )!;
    const event = new KeyboardEvent('keydown', {
      key: 'Delete',
      bubbles: true,
      cancelable: true,
    });
    row.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it('close the lane while the Selection switch is off', async () => {
    await mount({
      features: {
        toolbar: true,
        timeline: {
          selection: {
            items: [
              { id: 's', timeOffset: 2000, endOffset: 4000, text: 'Picked' },
            ],
            onCreate: () => {},
          },
        },
      },
    });
    const lane = () => target.querySelector('.rr-timeline-markers__lane');
    expect(lane()).not.toBeNull();
    target
      .querySelector<HTMLButtonElement>('[aria-label="Timeline activity"]')!
      .click();
    await tick();
    const selection = () =>
      target.querySelector<HTMLInputElement>(
        '[role="switch"][aria-label="Selection"]',
      )!;
    selection().click();
    await tick();
    expect(lane()).toBeNull();
    selection().click();
    await tick();
    expect(lane()).not.toBeNull();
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
      .querySelector<HTMLButtonElement>('[aria-label="Timeline activity"]')!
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
      .querySelector<HTMLButtonElement>('[aria-label="Timeline activity"]')!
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
      .querySelector<HTMLButtonElement>('[aria-label="Timeline activity"]')!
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

describe('renaming markers', () => {
  const host = { id: 'h', timeOffset: 4000, endOffset: 6000, text: 'Checkout' };
  const mountEditable = async () => {
    const changes: unknown[] = [];
    await mount({
      features: {
        timeline: {
          markers: {
            items: [host],
            onMarkerChange: (change: unknown) => changes.push(change),
          },
          // The lane, for the test of a drag that starts mid-edit.
          selection: { onCreate: () => {} },
        },
      },
    });
    return { changes };
  };
  const field = () =>
    target.querySelector<HTMLInputElement>('.rr-custom-event__field');
  const openEditor = async () => {
    button('Checkout').dispatchEvent(new MouseEvent('mouseenter'));
    await tick();
    target
      .querySelector<HTMLButtonElement>(
        '[aria-label="Edit Timeline marker: Checkout"]',
      )!
      .click();
    await tick();
  };
  const type = (text: string) => {
    field()!.value = text;
    field()!.dispatchEvent(new Event('input'));
  };
  const key = (name: string) =>
    field()!.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: name,
        bubbles: true,
        cancelable: true,
      }),
    );

  it('report the new text on Enter', async () => {
    const { changes } = await mountEditable();
    await openEditor();
    expect(field()!.value).toBe('Checkout');
    type('  Paid checkout ');
    key('Enter');
    await tick();
    expect(changes).toEqual([
      { type: 'rename', id: 'h', text: 'Paid checkout' },
    ]);
    expect(field()).toBeNull();
  });

  it('return focus to the marker row after Enter, where Escape closes the panel', async () => {
    await mountEditable();
    await openEditor();
    type('Paid');
    key('Enter');
    await tick();
    const row = document.activeElement as HTMLElement;
    expect(row.classList.contains('rr-custom-event__choice')).toBe(true);
    // In the open list, Edit is reachable with Tab.
    expect(
      target
        .querySelector('[aria-label^="Edit Timeline marker"]')!
        .hasAttribute('tabindex'),
    ).toBe(false);
    row.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await tick();
    expect(target.querySelector('[role="dialog"]')).toBeNull();
  });

  it('open the text of a focused marker with F2', async () => {
    const { changes } = await mountEditable();
    const marker = button('Checkout');
    expect(marker.getAttribute('aria-keyshortcuts')).toBe('F2');
    marker.focus();
    await tick();
    // With its preview dismissed, F2 still opens the panel.
    marker.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await tick();
    expect(target.querySelector('[role="tooltip"]')).toBeNull();
    marker.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'F2', bubbles: true }),
    );
    await tick();
    expect(document.activeElement).toBe(field());
    type('Paid');
    key('Enter');
    expect(changes).toEqual([{ type: 'rename', id: 'h', text: 'Paid' }]);
  });

  it('report the new text from the checkmark, at the width the panel had', async () => {
    const { changes } = await mountEditable();
    button('Checkout').dispatchEvent(new MouseEvent('mouseenter'));
    await tick();
    const panel = target.querySelector<HTMLElement>('[role="tooltip"]')!;
    vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 240, 60),
    );
    target
      .querySelector<HTMLButtonElement>(
        '[aria-label="Edit Timeline marker: Checkout"]',
      )!
      .click();
    await tick();
    expect(panel.style.minWidth).toBe('240px');
    type('Paid');
    const confirm = target.querySelector<HTMLButtonElement>(
      '[aria-label^="Confirm new text for Timeline marker"]',
    )!;
    confirm.click();
    await tick();
    expect(changes).toEqual([{ type: 'rename', id: 'h', text: 'Paid' }]);
    expect(field()).toBeNull();
    expect(panel.style.minWidth).toBe('');
    expect(
      (document.activeElement as HTMLElement).classList.contains(
        'rr-custom-event__choice',
      ),
    ).toBe(true);
  });

  it('keep the first draft when another marker in the list is edited', async () => {
    const changes: unknown[] = [];
    await mount({
      features: {
        timeline: {
          markers: {
            items: [
              { id: 'a', timeOffset: 4000, text: 'First' },
              { id: 'b', timeOffset: 4000, text: 'Second' },
            ],
            onMarkerChange: (change: unknown) => changes.push(change),
          },
        },
      },
    });
    target
      .querySelector(
        '[aria-label^="Timeline markers"], [aria-haspopup="dialog"]',
      )!
      .dispatchEvent(new MouseEvent('mouseenter'));
    await tick();
    const edit = (text: string) =>
      target.querySelector<HTMLButtonElement>(
        `[aria-label="Edit Timeline marker: ${text}"]`,
      )!;
    edit('First').click();
    await tick();
    type('Draft');
    edit('Second').click();
    await tick();
    expect(changes).toEqual([{ type: 'rename', id: 'a', text: 'Draft' }]);
    expect(field()!.value).toBe('Second');
  });

  it('let Tab reach the checkmark without ending the edit', async () => {
    const { changes } = await mountEditable();
    await openEditor();
    type('Paid');
    const confirm = target.querySelector<HTMLButtonElement>(
      '[aria-label^="Confirm new text for Timeline marker"]',
    )!;
    field()!.dispatchEvent(
      new FocusEvent('focusout', { bubbles: true, relatedTarget: confirm }),
    );
    await tick();
    expect(field()).not.toBeNull();
    expect(changes).toEqual([]);
    confirm.dispatchEvent(
      new FocusEvent('focusout', { bubbles: true, relatedTarget: null }),
    );
    await tick();
    expect(changes).toEqual([{ type: 'rename', id: 'h', text: 'Paid' }]);
  });

  it('keep a text being edited when a drag starts in the lane', async () => {
    const { changes } = await mountEditable();
    await openEditor();
    type('Paid');
    field()!.focus();
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 1000,
      top: 0,
      height: 20,
    } as DOMRect);
    target.querySelector('.rr-timeline-markers__lane')!.dispatchEvent(
      new PointerEvent('pointerdown', {
        clientX: 100,
        button: 0,
        bubbles: true,
      }),
    );
    await tick();
    expect(changes).toEqual([{ type: 'rename', id: 'h', text: 'Paid' }]);
  });

  it('end an edit without a report when the marker stops being renamable', async () => {
    const { changes } = await mountEditable();
    await openEditor();
    type('Paid');
    player.setTimelineMarkers([{ ...host, renamable: false }]);
    await tick();
    expect(field()).toBeNull();
    expect(changes).toEqual([]);
  });

  it('keep the old text on Escape, with the panel still open', async () => {
    const { changes } = await mountEditable();
    await openEditor();
    type('Other');
    key('Escape');
    await tick();
    expect(changes).toEqual([]);
    expect(field()).toBeNull();
    expect(target.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it('keep the panel open while the pointer leaves it during an edit', async () => {
    await mountEditable();
    await openEditor();
    button('Checkout').dispatchEvent(new MouseEvent('mouseleave'));
    await new Promise((resolve) => setTimeout(resolve, 350));
    await tick();
    expect(field()).not.toBeNull();
  });

  it('report nothing for empty or unchanged text', async () => {
    const { changes } = await mountEditable();
    await openEditor();
    type('   ');
    key('Enter');
    await openEditor();
    key('Enter');
    expect(changes).toEqual([]);
  });

  it('offer no edit without onMarkerChange, or for recorded notes', async () => {
    await mount({
      features: { timeline: { markers: { items: [host] } } },
    });
    button('Checkout').dispatchEvent(new MouseEvent('mouseenter'));
    await tick();
    expect(target.querySelector('[aria-label^="Edit "]')).toBeNull();
    player.$set({
      features: {
        timeline: { markers: { items: [], onMarkerChange: () => {} } },
      },
    });
    await tick();
    // Only the recording's own markers are left.
    const note = target.querySelector<HTMLElement>(
      '.rr-custom-event-container--below .rr-custom-event',
    )!;
    note.dispatchEvent(new MouseEvent('mouseenter'));
    await tick();
    expect(target.querySelector('[role="tooltip"]')).not.toBeNull();
    expect(target.querySelector('[aria-label^="Edit "]')).toBeNull();
  });
});

describe('the selection add-on', () => {
  const wide = () =>
    vi
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockReturnValue({ left: 0, width: 1000, top: 0, height: 20 } as DOMRect);
  const pointer = (
    type: string,
    clientX: number,
    on: EventTarget = markerLayer(),
  ) =>
    on.dispatchEvent(
      new PointerEvent(type, { clientX, button: 0, bubbles: true }),
    );

  it('uses the named tracks in host order and lets an empty list replace the legacy lane', async () => {
    const selection = { label: 'Legacy', onCreate: vi.fn() };
    const selectionTracks = [
      { id: 'pages', label: 'Page views' },
      { id: 'errors', label: 'Errors' },
      { id: 'notes', label: 'Notes', onCreate: vi.fn() },
    ];
    await mount({
      features: { toolbar: true, timeline: { selection, selectionTracks } },
    });
    const labels = () =>
      [...target.querySelectorAll('.rr-timeline__selection-label')].map(
        (label) => label.textContent,
      );
    expect(labels()).toEqual(['Page views', 'Errors', 'Notes']);
    expect(target.querySelector('.rr-timeline-markers__lane')).toBeNull();
    expect(target.querySelector('.rr-timeline--tracks')).not.toBeNull();

    expect(() =>
      player.$set({
        features: {
          timeline: {
            selectionTracks: [selectionTracks[0], selectionTracks[0]],
          },
        },
      }),
    ).toThrow(/unique nonempty IDs/);
    await tick();
    expect(labels()).toEqual(['Page views', 'Errors', 'Notes']);

    player.$set({ features: { timeline: { selection, selectionTracks: [] } } });
    await tick();
    expect(labels()).toEqual([]);
    expect(
      target.querySelector('.rr-timeline--tracks, .rr-timeline-markers__lane'),
    ).toBeNull();
  });

  it('routes gestures and edit callbacks by track even when items share an ID', async () => {
    const onCreate = vi.fn();
    const onChange = vi.fn();
    const onRemove = vi.fn();
    const item = {
      id: 'shared',
      timeOffset: 2000,
      endOffset: 4000,
      text: 'Example',
    };
    await mount({
      features: {
        timeline: {
          selectionTracks: [
            { id: 'pages', label: 'Page views', items: [item] },
            {
              id: 'notes',
              label: 'Notes',
              items: [item],
              onCreate,
              onChange,
              onRemove,
            },
          ],
        },
      },
    });
    wide();
    const row = (id: string) =>
      target.querySelector<HTMLElement>(`[data-rr-selection-track="${id}"]`)!;
    const press = (key: string, element: EventTarget) =>
      element.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true }),
      );
    const pages = row('pages');
    const notes = row('notes');
    const editableLayer = notes.querySelector<HTMLElement>(
      '.rr-timeline-markers',
    )!;
    const readOnlyItem = pages.querySelector('button')!;
    const note = notes.querySelector('button')!;
    const seek = vi.spyOn(player.getReplayer(), 'pause');
    readOnlyItem.click();
    expect(seek).toHaveBeenCalledWith(2000);
    press('Delete', readOnlyItem);
    expect(onRemove).not.toHaveBeenCalled();

    pointer(
      'pointerdown',
      600,
      notes.querySelector('.rr-timeline-markers__rows-content')!,
    );
    pointer('pointermove', 800, editableLayer);
    pointer('pointerup', 800, editableLayer);
    expect(onCreate).toHaveBeenCalledWith({
      timeOffset: 6000,
      endOffset: 8000,
    });

    pointer('pointerdown', 300, note);
    pointer('pointermove', 400, editableLayer);
    pointer('pointerup', 400, editableLayer);
    expect(onChange).toHaveBeenCalledWith({
      id: 'shared',
      type: 'adjust',
      timeOffset: 3000,
      endOffset: 5000,
    });
    press('Delete', note);
    expect(onRemove.mock.calls).toEqual([[{ id: 'shared' }]]);
  });

  it('shows the seek line over the rows and their markers', async () => {
    const timeline = {
      selectionTracks: [
        {
          id: 'pages',
          label: 'Page views',
          items: [{ id: 'p', timeOffset: 2000, endOffset: 4000, text: 'Home' }],
        },
        { id: 'notes', label: 'Notes', onCreate: vi.fn() },
      ],
    };
    // A host's own attribute of the same name as the markers' changes nothing.
    await mount({ features: { timeline: { ...timeline, seekPreview: true } } });
    target.dataset.gesture = 'swipe';
    wide();
    vi.spyOn(
      target.querySelector('.rr-progress')!,
      'getBoundingClientRect',
    ).mockReturnValue(new DOMRect(0, 0, 1000, 10));
    const stack = target.querySelector<HTMLElement>(
      '.rr-timeline__selection-tracks',
    )!;
    const notes = stack.querySelector<HTMLElement>(
      '[data-rr-selection-track="notes"] .rr-timeline-markers__rows-content',
    )!;
    const bar = stack.querySelector<HTMLElement>('button.rr-custom-event')!;
    const line = async (clientX: number, on: EventTarget) => {
      pointer('pointermove', clientX, on);
      await tick();
      const shown = target.querySelector<HTMLElement>(
        '.rr-progress > .rr-seek-preview',
      );
      return shown ? shown.style.left : 'hidden';
    };
    expect(await line(500, notes)).toBe('50%');
    expect(await line(300, bar)).toBe('30%');
    // The row labels sit left of the track.
    expect(await line(-20, stack)).toBe('hidden');

    // A drag shows its own preview.
    pointer('pointerdown', 600, notes);
    pointer('pointermove', 700, notes);
    await tick();
    expect(await line(800, notes)).toBe('hidden');
    pointer('pointerup', 800, notes);
    await tick();
    expect(await line(500, notes)).toBe('50%');
    stack.dispatchEvent(new PointerEvent('pointerleave'));
    await tick();
    expect(target.querySelector('.rr-seek-preview')).toBeNull();

    // A click seeks to the line's time, except on an item or to mark a point.
    const now = () => player.getReplayer().getCurrentTime();
    const click = async (clientX: number, on: HTMLElement) => {
      player.goto(0, false);
      await line(clientX, on);
      on.dispatchEvent(new MouseEvent('click', { clientX, bubbles: true }));
      await tick();
      return now();
    };
    const pages = stack.querySelector<HTMLElement>(
      '[data-rr-selection-track="pages"] .rr-timeline-markers__rows-content',
    )!;
    expect(await click(700, pages)).toBe(7000);
    expect(await click(-20, stack)).toBe(0);
    expect(await click(700, notes)).toBe(0);
    expect(await click(300, bar)).not.toBe(3000);

    // Without the preview, chapters still only follow the pointer over the track.
    const kinds = { c: { label: 'Chapters', display: 'chapter' as const } };
    const items = [
      { id: 'c', timeOffset: 0, endOffset: 10000, text: 'C', kind: 'c' },
    ];
    player.$set({
      features: { timeline: { ...timeline, markers: { items, kinds } } },
    });
    await tick();
    expect(await line(500, notes)).toBe('hidden');
    expect(target.querySelector('.rr-timeline-markers__chapter')).toBeTruthy();
    expect(
      target.querySelector('.rr-timeline-markers__chapter--hovered'),
    ).toBeNull();
    expect(await click(700, pages)).toBe(0);
  });

  it('sends M to the focused editable track or to the only track that can create', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const selectionTracks = [
      { id: 'notes', label: 'Notes', onCreate: first },
      { id: 'review', label: 'Review', onCreate: second },
    ];
    await mount({ features: { timeline: { selectionTracks } } });
    const slider = target.querySelector<HTMLElement>('.rr-progress__slider')!;
    const send = (element: HTMLElement) => {
      element.focus();
      element.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'm',
          bubbles: true,
          cancelable: true,
        }),
      );
    };
    send(slider);
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
    send(
      target.querySelector<HTMLElement>('[role="group"][aria-label="Review"]')!,
    );
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    player.$set({
      features: { timeline: { selectionTracks: [selectionTracks[0]] } },
    });
    await tick();
    send(slider);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('cancels a pending gesture when its track is removed', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const selectionTracks = [
      { id: 'notes', label: 'Notes', onCreate: first },
      { id: 'review', label: 'Review', onCreate: second },
    ];
    await mount({ features: { timeline: { selectionTracks } } });
    wide();
    const layer = (id: string) =>
      target.querySelector<HTMLElement>(
        `[data-rr-selection-track="${id}"] .rr-timeline-markers`,
      )!;
    const rows = (parent: HTMLElement) =>
      parent.querySelector('.rr-timeline-markers__rows-content')!;
    const notes = layer('notes');
    pointer('pointerdown', 300, rows(notes));
    pointer('pointermove', 500, notes);
    await tick();
    expect(notes.querySelector('.rr-timeline-markers__draft')).not.toBeNull();
    player.$set({
      features: { timeline: { selectionTracks: [selectionTracks[1]] } },
    });
    await tick();
    const review = layer('review');
    pointer('pointerup', 500, review);
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
    pointer('pointerdown', 600, rows(review));
    pointer('pointermove', 800, review);
    pointer('pointerup', 800, review);
    expect(second.mock.calls).toEqual([
      [{ timeOffset: 6000, endOffset: 8000 }],
    ]);
  });

  it('report a dragged section to onCreate alone, never to onMarkerChange', async () => {
    const created: unknown[] = [];
    const changed: unknown[] = [];
    await mount({
      features: {
        timeline: {
          markers: {
            onMarkerChange: (change: unknown) => changed.push(change),
          },
          selection: {
            onCreate: (selection: unknown) => created.push(selection),
          },
        },
      },
    });
    wide();
    pointer(
      'pointerdown',
      300,
      target.querySelector('.rr-timeline-markers__lane')!,
    );
    pointer('pointermove', 600);
    pointer('pointerup', 600);
    expect(created).toEqual([{ timeOffset: 3000, endOffset: 6000 }]);
    expect(changed).toEqual([]);
  });

  it('keeps a saved selection when markers are replaced and a host kind is named selection', async () => {
    const selection = {
      label: 'Picks',
      color: '#123456',
      items: [{ id: 'p', timeOffset: 3000, text: 'Moment' }],
    };
    await mount({ features: { timeline: { selection } } });
    player.$set({
      features: {
        timeline: {
          selection,
          markers: {
            kinds: { selection: { label: 'Host', placement: 'above' } },
          },
        },
      },
    });
    await tick();
    player.setTimelineMarkers([
      { id: 'p', kind: 'selection', timeOffset: 6500, text: 'Host moment' },
    ]);
    await tick();
    expect(
      target.querySelector('[aria-label^="Host: Host moment. "]'),
    ).not.toBeNull();
    const point = target.querySelector<HTMLElement>(
      '[aria-label^="Picks: Moment. "]',
    )!;
    expect(
      point.parentElement!.classList.contains(
        'rr-custom-event-container--ranges',
      ),
    ).toBe(true);
    expect(
      point.querySelector<HTMLElement>('.rr-custom-event__tick')!.style
        .background,
    ).toBe('#123456');
  });

  it('keeps selection creation available when the viewer hides timeline markers', async () => {
    const onCreate = vi.fn();
    await mount({
      features: {
        toolbar: true,
        timeline: {
          markers: { color: '#ff0000' },
          selection: { onCreate, color: '#123456' },
        },
      },
    });
    target
      .querySelector<HTMLButtonElement>('[aria-label="Timeline activity"]')!
      .click();
    await tick();
    target
      .querySelector<HTMLInputElement>(
        '[role="switch"][aria-label="Timeline markers"]',
      )!
      .click();
    await tick();
    expect(
      target.querySelector('[role="switch"][aria-label="Selection"]'),
    ).not.toBeNull();
    wide();
    pointer(
      'pointerdown',
      300,
      target.querySelector('.rr-timeline-markers__lane')!,
    );
    pointer('pointermove', 500);
    await tick();
    expect(
      target.querySelector<HTMLElement>('.rr-timeline-markers__draft')!.style
        .background,
    ).toBe('#123456');
    pointer('pointerup', 500);
    expect(onCreate).toHaveBeenCalledWith({
      timeOffset: 3000,
      endOffset: 5000,
    });
  });

  it('routes edits and removals by source when a marker and a selection share an ID', async () => {
    const onChange = vi.fn();
    const onRemove = vi.fn();
    const onMarkerChange = vi.fn();
    const removeMarker = vi.fn();
    await mount({
      features: {
        timeline: {
          markers: {
            items: [{ id: 'x', timeOffset: 8000, text: 'Host' }],
            onMarkerChange,
            onRemove: removeMarker,
          },
          selection: {
            items: [
              { id: 'x', timeOffset: 2000, endOffset: 4000, text: 'Saved' },
            ],
            onChange,
            onRemove,
          },
        },
      },
    });
    wide();
    const saved = target.querySelector<HTMLButtonElement>(
      '[aria-label^="Selection: Saved. "]',
    )!;
    pointer('pointerdown', 300, saved);
    pointer('pointermove', 500);
    pointer('pointerup', 500);
    expect(onChange).toHaveBeenCalledWith({
      id: 'x',
      type: 'adjust',
      timeOffset: 4000,
      endOffset: 6000,
    });
    expect(onMarkerChange).not.toHaveBeenCalled();
    saved.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }),
    );
    expect(onRemove).toHaveBeenCalledWith({ id: 'x' });
    expect(removeMarker).not.toHaveBeenCalled();
    button('Host').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }),
    );
    expect(removeMarker).toHaveBeenCalledWith({ id: 'x' });
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it('marks the first click after selection is enabled again', async () => {
    const onCreate = vi.fn();
    const features = { timeline: { selection: { onCreate } } };
    await mount({ features });
    wide();
    const clickLane = () => {
      pointer(
        'pointerdown',
        300,
        target.querySelector('.rr-timeline-markers__lane')!,
      );
      pointer('pointerup', 300);
    };
    clickLane();
    player.$set({ features: {} });
    await tick();
    player.$set({ features });
    await tick();
    clickLane();
    expect(onCreate).toHaveBeenCalledTimes(2);
  });

  it('let viewers drag host ranges with onMarkerChange and no add-on', async () => {
    const changed: unknown[] = [];
    await mount({
      features: {
        timeline: {
          markers: {
            items: [
              { id: 'r', timeOffset: 2000, endOffset: 6000, text: 'Range' },
            ],
            onMarkerChange: (change: unknown) => changed.push(change),
          },
        },
      },
    });
    wide();
    pointer('pointerdown', 300, button('Range'));
    pointer('pointermove', 500);
    pointer('pointerup', 500);
    expect(changed).toEqual([
      { type: 'adjust', id: 'r', timeOffset: 4000, endOffset: 8000 },
    ]);
  });
  it('keep a selection lane with nothing selected yet, with a tooltip saying what it does', async () => {
    await mount({
      features: { timeline: { selection: { onCreate: () => {} } } },
    });
    const rows = target.querySelector<HTMLElement>(
      '.rr-timeline-markers__rows-content',
    )!;
    expect(
      target
        .querySelector<HTMLElement>('.rr-controller')!
        .style.getPropertyValue('--rr-marker-depth'),
    ).not.toBe('0px');
    expect(rows.title).toBe('Click to mark, drag to select');
    expect(
      target.querySelector<HTMLElement>('.rr-timeline-markers__lane')!.title,
    ).toBe('Click to mark, drag to select');
    player.$set({
      features: {
        timeline: {
          selection: {
            onCreate: () => {},
            items: [
              { id: 's', timeOffset: 2000, endOffset: 4000, text: 'Picked' },
              { id: 'p', timeOffset: 7000, text: 'Moment' },
            ],
          },
        },
      },
    });
    await tick();
    for (const label of ['Selection: Picked', 'Selection: Moment'])
      expect(
        target
          .querySelector<HTMLElement>(`[aria-label^="${label}. "]`)!
          .getAttribute('title'),
      ).toBe('');
  });

  it('give no tooltip where viewers cannot select', async () => {
    await mount({
      features: {
        timeline: {
          markers: {
            items: [
              { id: 'r', timeOffset: 2000, endOffset: 6000, text: 'Range' },
            ],
          },
        },
      },
    });
    expect(
      target
        .querySelector<HTMLElement>('.rr-timeline-markers__rows-content')!
        .hasAttribute('title'),
    ).toBe(false);
  });
});

describe('scrolled rows', () => {
  it('stay scrolled for a press that only seeks, with selecting off', async () => {
    await mount({
      features: {
        timeline: {
          markers: {
            items: [0, 1, 2, 3, 4, 5].map((index) => ({
              id: `r${index}`,
              timeOffset: 1000,
              endOffset: 3000,
              text: `R${index}`,
            })),
          },
        },
      },
    });
    const rows = target.querySelector<HTMLElement>(
      '.rr-timeline-markers__rows-content',
    )!;
    rows.scrollTop = 18;
    rows.dispatchEvent(
      new PointerEvent('pointerdown', {
        clientX: 800,
        button: 0,
        bubbles: true,
      }),
    );
    expect(rows.scrollTop).toBe(18);
  });
});

describe('the selection add-on, with no markers option', () => {
  it('leave recorded custom events as bars', async () => {
    await mount({
      features: { timeline: { selection: { onCreate: () => {} } } },
    });
    expect(
      target.querySelector('[aria-label^="Custom event: end. "]'),
    ).toBeNull();
    expect(target.querySelector('.rr-timeline [title="end"]')).not.toBeNull();
  });

  it('keep the selection switch after the hidden selections are all removed', async () => {
    await mount({
      features: {
        toolbar: true,
        timeline: {
          selection: {
            items: [
              { id: 's', timeOffset: 2000, endOffset: 4000, text: 'Picked' },
            ],
            onCreate: () => {},
          },
        },
      },
    });
    target
      .querySelector<HTMLButtonElement>('[aria-label="Timeline activity"]')!
      .click();
    await tick();
    const selection = () =>
      target.querySelector<HTMLInputElement>(
        '[role="switch"][aria-label="Selection"]',
      );
    selection()!.click();
    await tick();
    player.$set({
      features: {
        toolbar: true,
        timeline: { selection: { items: [], onCreate: () => {} } },
      },
    });
    await tick();
    expect(selection()).not.toBeNull();
    selection()!.click();
    await tick();
    expect(target.querySelector('.rr-timeline-markers__lane')).not.toBeNull();
  });

  it('scroll back to the first row for a drag, never for a click', async () => {
    await mount({
      features: {
        timeline: {
          markers: {
            items: [0, 1, 2, 3, 4, 5].map((index) => ({
              id: `r${index}`,
              timeOffset: 1000,
              endOffset: 3000,
              text: `R${index}`,
            })),
          },
          selection: { onCreate: () => {} },
        },
      },
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 1000,
      top: 0,
      height: 20,
    } as DOMRect);
    const rows = target.querySelector<HTMLElement>(
      '.rr-timeline-markers__rows-content',
    )!;
    const press = (type: string, clientX: number) =>
      (type === 'pointerdown' ? rows : markerLayer()).dispatchEvent(
        new PointerEvent(type, { clientX, button: 0, bubbles: true }),
      );
    rows.scrollTop = 18;
    press('pointerdown', 800);
    press('pointerup', 800);
    expect(rows.scrollTop).toBe(18);
    press('pointerdown', 800);
    press('pointermove', 900);
    expect(rows.scrollTop).toBe(0);
    press('pointerup', 900);
  });
});

describe('per-marker opt-outs', () => {
  it('keep a marker with removable: false or renamable: false from those edits', async () => {
    const removed: string[] = [];
    await mount({
      features: {
        timeline: {
          markers: {
            items: [
              // Apart from the recording's own note at 2s.
              { id: 'k', timeOffset: 4000, text: 'Kept', removable: false },
              { id: 'n', timeOffset: 7000, text: 'Named', renamable: false },
            ],
            onMarkerChange: () => {},
            onRemove: ({ id }: { id: string }) => removed.push(id),
          },
        },
      },
    });
    const kept = button('Kept');
    expect(kept.getAttribute('aria-keyshortcuts')).toBe('F2');
    kept.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }),
    );
    expect(removed).toEqual([]);
    kept.dispatchEvent(new MouseEvent('mouseenter'));
    await tick();
    expect(target.querySelector('[aria-label^="Remove "]')).toBeNull();
    expect(
      target.querySelector('[aria-label="Edit Timeline marker: Kept"]'),
    ).not.toBeNull();
    kept.dispatchEvent(new MouseEvent('mouseleave'));
    const named = button('Named');
    expect(named.getAttribute('aria-keyshortcuts')).toBe('Delete');
    named.dispatchEvent(new MouseEvent('mouseenter'));
    await tick();
    expect(
      target.querySelector('[aria-label="Edit Timeline marker: Named"]'),
    ).toBeNull();
    expect(
      target.querySelector('[aria-label="Remove Timeline marker: Named"]'),
    ).not.toBeNull();
  });

  it('reject removable or renamable that is not a boolean', async () => {
    await mount();
    for (const flag of ['removable', 'renamable'])
      expect(() =>
        player.setTimelineMarkers([
          { id: 'x', timeOffset: 0, text: 'X', [flag]: 'no' } as never,
        ]),
      ).toThrow(TypeError);
  });
});
