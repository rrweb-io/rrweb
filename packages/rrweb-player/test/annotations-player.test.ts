// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pack } from '@rrweb/packer';
import { tick } from 'svelte';
import { EventType, IncrementalSource } from '@rrweb/types';
import type { eventWithTime } from '@rrweb/types';
import Player from '../src/Player.svelte';
import PublicPlayer from '../src/main';
import * as annotations from '../src/annotations';
import { formatTime } from '../src/utils';

const start = 1700000000000;
const annotation = (offset: number, text: string): eventWithTime => ({
  type: EventType.Annotation,
  timestamp: start + offset,
  data: { type: 'caption', text },
});
const timelineMarker = (offset: number, text: string): eventWithTime => ({
  type: EventType.Annotation,
  timestamp: start + offset,
  data: { type: 'timelineMarker', text },
});
const clear = (offset: number): eventWithTime => ({
  type: EventType.Annotation,
  timestamp: start + offset,
  data: { type: 'caption', text: null },
});
const recording = (): eventWithTime[] => [
  {
    type: EventType.Meta,
    timestamp: start,
    data: { href: 'https://example.com', width: 800, height: 400 },
  },
  annotation(2000, 'Click Save\n<b>project</b>'),
  timelineMarker(2000, 'Click Save to create your project.'),
  clear(5000),
  {
    type: EventType.Custom,
    timestamp: start + 6000,
    data: { tag: 'ordinary', payload: { text: 'unrelated' } },
  },
  {
    type: EventType.IncrementalSnapshot,
    timestamp: start + 10000,
    data: {
      source: IncrementalSource.Mutation,
      texts: [],
      attributes: [],
      removes: [],
      adds: [],
    },
  },
];
let player: Player | undefined;
let target: HTMLDivElement;
async function mount(props = {}) {
  target = document.createElement('div');
  document.body.append(target);
  player = new Player({
    target,
    props: {
      events: recording(),
      autoPlay: false,
      skipInactive: false,
      ...props,
    },
  });
  await tick();
  return player;
}
const markerContainer = () =>
  target.querySelector('.rr-custom-event-container')!;
const coverCaptions = () =>
  markerContainer().dispatchEvent(new Event('mouseenter'));
const uncoverCaptions = () =>
  markerContainer().dispatchEvent(new Event('mouseleave'));
const raised = () =>
  target
    .querySelector('.rr-player__caption')
    ?.classList.contains('rr-player__caption--raised');
const twoCaptions = () =>
  [...recording(), annotation(3000, 'Next caption')].sort(
    (a, b) => a.timestamp - b.timestamp,
  );
function click(selector: string) {
  const element = target.querySelector(selector);
  expect(element).toBeInstanceOf(HTMLElement);
  if (element instanceof HTMLElement) element.click();
}
afterEach(() => {
  player?.$destroy();
  target?.remove();
  vi.useRealTimers();
});

it('keeps the public API working through a proxy', async () => {
  const target = document.createElement('div');
  document.body.append(target);
  const props = { events: recording(), autoPlay: false, width: 800 };
  const instance = new PublicPlayer({
    target,
    props,
    data: { ...props, width: 720 },
  });
  // Vue wraps a player kept in component state like this.
  const player = new Proxy(instance, {});
  const width = () =>
    target.querySelector<HTMLElement>('.rr-player')?.style.width;
  const onTime = vi.fn();

  expect(player).toBeInstanceOf(PublicPlayer);
  expect(player.width).toBeUndefined();
  expect(width()).toBe('720px');
  player.addEventListener('ui-update-current-time', onTime);
  player.goto(4000, false);
  await tick();
  expect(onTime).toHaveBeenLastCalledWith({ payload: 4000 });
  player.$set({ width: 640 });
  await tick();
  expect(width()).toBe('640px');
  player.$destroy();
  expect(target.childElementCount).toBe(0);
  expect(player.getReplayer()).toBeUndefined();
  player.$destroy();
  target.remove();
});

it('keeps skipping inactivity when a form around the player resets', async () => {
  const player = await mount({ skipInactive: true });
  const form = document.createElement('form');
  target.replaceWith(form);
  form.append(target);
  const skips = async () => {
    await new Promise((resolve) => setTimeout(resolve));
    return player.getReplayer().config.skipInactive;
  };
  click('.switch input');
  expect(await skips()).toBe(false);
  click('.switch input');
  expect(await skips()).toBe(true);
  form.reset();
  expect(await skips()).toBe(true);
  form.remove();
});

describe('player annotations', () => {
  it('keeps scrollable timeline marker panels outside the seek button and prevents timeline marker panel clicks from seeking', async () => {
    const player = await mount();
    player.goto(3000, false);
    await tick();
    const tooltip = target.querySelector('[role="dialog"]');
    expect(tooltip?.closest('button')).toBeNull();
    expect(tooltip?.getAttribute('tabindex')).toBe('0');
    tooltip?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    tooltip?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
    );
    await tick();
    expect(player.getReplayer().getCurrentTime()).toBe(3000);
  });

  it('shows escaped captions on seek and clears them at their end', async () => {
    const player = await mount();
    const region = target.querySelector('[role="status"]');
    expect(region).not.toBeNull();
    expect(region?.textContent?.trim()).toBe('');
    expect(target.querySelector('.rr-player__caption')).toBeNull();
    player.goto(2000, false);
    await tick();
    expect(target.querySelector('[role="status"]')).toBe(region);
    expect(target.querySelector('.rr-player__caption')?.textContent).toBe(
      'Click Save\n<b>project</b>',
    );
    expect(target.querySelector('.rr-player__caption b')).toBeNull();
    player.goto(5000, false);
    await tick();
    expect(target.querySelector('.rr-player__caption')).toBeNull();
    expect(target.querySelector('[role="status"]')).toBe(region);
    expect(region?.textContent?.trim()).toBe('');
    player.goto(2500, false);
    await tick();
    expect(target.querySelector('.rr-player__caption')?.textContent).toContain(
      'Click Save',
    );
  });

  it('shows captions by default at the recording start when mounted paused', async () => {
    const events: eventWithTime[] = [
      recording()[0],
      annotation(0, 'Intro caption'),
      { ...recording().at(-1)!, timestamp: start + 10000 },
    ];
    await mount({ events, autoPlay: false });
    expect(target.querySelector('.rr-player__caption')?.textContent).toBe(
      'Intro caption',
    );
  });

  it('shows a caption queued before meta immediately when mounted paused', async () => {
    const events: eventWithTime[] = [
      annotation(0, 'Queued intro caption'),
      {
        type: EventType.Meta,
        timestamp: start + 5,
        data: { href: 'https://example.com', width: 800, height: 400 },
      },
      { ...recording().at(-1)!, timestamp: start + 10000 },
    ];
    await mount({ events, autoPlay: false });
    expect(target.querySelector('.rr-player__caption')?.textContent).toBe(
      'Queued intro caption',
    );
  });

  it('toggles captions independently of timeline markers and preserves ordinary markers', async () => {
    const player = await mount({ showCaptions: false });
    player.goto(2500, false);
    await tick();
    expect(target.querySelector('.rr-player__caption')).toBeNull();
    expect(target.querySelector('[role="dialog"]')?.textContent).toContain(
      'Click Save',
    );
    expect(target.querySelector('[title="ordinary"]')).not.toBeNull();
    const captionsToggle = target.querySelector<HTMLButtonElement>(
      'button[aria-label="CC captions"]',
    );
    expect(captionsToggle?.getAttribute('aria-pressed')).toBe('false');
    captionsToggle?.click();
    await tick();
    expect(captionsToggle?.getAttribute('aria-pressed')).toBe('true');
    expect(target.querySelector('.rr-player__caption')).not.toBeNull();
    captionsToggle?.click();
    await tick();
    expect(captionsToggle?.getAttribute('aria-pressed')).toBe('false');
    expect(target.querySelector('.rr-player__caption')).toBeNull();
  });

  it('supports accessible keyboard seeking on the timeline slider', async () => {
    const player = await mount();
    player.goto(3000, false);
    await tick();

    const timeline = target.querySelector<HTMLElement>('[role="slider"]');
    expect(timeline).not.toBeNull();
    expect(timeline?.getAttribute('aria-label')).toBe('Playback position');
    expect(timeline?.tabIndex).toBe(0);
    expect(timeline?.getAttribute('aria-valuemin')).toBe('0');
    expect(timeline?.getAttribute('aria-valuemax')).toBe('10000');
    expect(timeline?.getAttribute('aria-valuenow')).toBe('3000');
    const marker = target.querySelector<HTMLElement>('.rr-custom-event');
    expect(timeline?.contains(marker)).toBe(false);

    const press = async (key: string, handled: boolean) => {
      const event = new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
      });
      timeline?.dispatchEvent(event);
      await tick();
      expect(event.defaultPrevented).toBe(handled);
    };

    await press('ArrowRight', true);
    expect(player.getReplayer().getCurrentTime()).toBe(8000);
    expect(timeline?.getAttribute('aria-valuenow')).toBe('8000');
    await press('ArrowRight', true);
    expect(player.getReplayer().getCurrentTime()).toBe(10000);
    await press('ArrowRight', true);
    expect(player.getReplayer().getCurrentTime()).toBe(10000);
    await press('ArrowLeft', true);
    expect(player.getReplayer().getCurrentTime()).toBe(5000);
    await press('Home', true);
    expect(player.getReplayer().getCurrentTime()).toBe(0);
    await press('ArrowLeft', true);
    expect(player.getReplayer().getCurrentTime()).toBe(0);
    await press('End', true);
    expect(player.getReplayer().getCurrentTime()).toBe(10000);

    await press('x', false);
    expect(player.getReplayer().getCurrentTime()).toBe(10000);
    const descendantKey = new KeyboardEvent('keydown', {
      key: 'ArrowLeft',
      bubbles: true,
      cancelable: true,
    });
    marker?.dispatchEvent(descendantKey);
    await tick();
    expect(descendantKey.defaultPrevented).toBe(false);
    expect(player.getReplayer().getCurrentTime()).toBe(10000);
  });

  it('seeks to the exact recording end with a whole-second accessible range', async () => {
    const events = recording();
    events[events.length - 1] = {
      ...events.at(-1)!,
      timestamp: start + 10543,
    };
    const player = await mount({ events });
    const timeline = target.querySelector<HTMLElement>('[role="slider"]');
    expect(timeline?.getAttribute('aria-valuemax')).toBe('10000');

    timeline?.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'End',
        bubbles: true,
        cancelable: true,
      }),
    );
    await tick();

    expect(player.getReplayer().getCurrentTime()).toBe(10543);
    expect(timeline?.getAttribute('aria-valuenow')).toBe('10000');
  });

  it('focuses the timeline slider after scrubbing so keyboard seeking works', async () => {
    const player = await mount();
    const progress = target.querySelector<HTMLElement>('.rr-progress');
    const timeline = target.querySelector<HTMLElement>('[role="slider"]');
    expect(progress).not.toBeNull();
    expect(timeline).not.toBeNull();
    if (!progress || !timeline) return;

    vi.spyOn(progress, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 100,
    } as DOMRect);
    progress.dispatchEvent(
      new MouseEvent('click', { bubbles: true, clientX: 20 }),
    );
    await tick();

    expect(player.getReplayer().getCurrentTime()).toBe(2000);
    expect(document.activeElement).toBe(timeline);

    timeline.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        bubbles: true,
        cancelable: true,
      }),
    );
    await tick();
    expect(player.getReplayer().getCurrentTime()).toBe(7000);
  });

  it('reports the floored whole-second timeline value while keeping exact replay time', async () => {
    const player = await mount();
    const timeline = target.querySelector<HTMLElement>('[role="slider"]');

    player.goto(3000, false);
    await tick();
    expect(timeline?.getAttribute('aria-valuenow')).toBe('3000');
    player.goto(3100, false);
    await tick();
    expect(player.getReplayer().getCurrentTime()).toBe(3100);
    expect(timeline?.getAttribute('aria-valuenow')).toBe('3000');
    player.goto(3200, false);
    await tick();
    expect(player.getReplayer().getCurrentTime()).toBe(3200);
    expect(timeline?.getAttribute('aria-valuenow')).toBe('3000');
    player.goto(4000, false);
    await tick();
    expect(player.getReplayer().getCurrentTime()).toBe(4000);
    expect(timeline?.getAttribute('aria-valuenow')).toBe('4000');
  });

  it('seeks exactly to a timeline marker and supports captions without controls', async () => {
    const player = await mount();
    click('.rr-custom-event');
    await tick();
    expect(player.getReplayer().getCurrentTime()).toBe(2000);
    expect(target.querySelector('.rr-player__caption')).not.toBeNull();
    player.$set({ showController: false });
    await tick();
    expect(target.querySelector('.rr-controller')).toBeNull();
    expect(target.querySelector('.rr-player__caption')).not.toBeNull();
  });

  it('refreshes annotations when events are added after mounting', async () => {
    const player = await mount();
    const updated = new Promise((r) =>
      player.getReplayer().on('events-updated', () => r(undefined)),
    );
    player.addEvent(annotation(7000, 'Added later'));
    player.addEvent(timelineMarker(7000, 'A new timeline marker'));
    await updated;
    await tick();
    await tick();
    player.goto(7000, false);
    await tick();
    expect(target.querySelectorAll('.rr-custom-event')).toHaveLength(2);
    expect(target.querySelector('.rr-player__caption')?.textContent).toBe(
      'Added later',
    );
  });

  async function expectPausedCaptionUpdate(
    addedEvent: eventWithTime,
    expectedCaption: string | null,
  ) {
    const endSnapshot: eventWithTime = {
      ...recording().at(-1)!,
      timestamp: start + 10000,
    };
    const player = await mount({
      events: [
        recording()[0],
        annotation(1000, 'Existing caption'),
        endSnapshot,
      ],
    });
    player.getReplayer().pause(7000);
    await tick();
    expect(target.querySelector('.rr-player__caption')?.textContent).toBe(
      'Existing caption',
    );

    const updated = new Promise((r) =>
      player.getReplayer().on('events-updated', () => r(undefined)),
    );
    player.addEvent(addedEvent);
    await updated;
    await tick();
    await tick();

    expect(player.getReplayer().getCurrentTime()).toBe(7000);
    expect(
      target.querySelector('.rr-player__caption')?.textContent ?? null,
    ).toBe(expectedCaption);
  }

  it('refreshes a paused caption when a caption is appended before the playhead', async () => {
    await expectPausedCaptionUpdate(
      annotation(6000, 'Updated caption'),
      'Updated caption',
    );
  });

  it('refreshes a paused caption when a caption is appended at the playhead', async () => {
    await expectPausedCaptionUpdate(
      annotation(7000, 'Updated caption'),
      'Updated caption',
    );
  });

  it('clears a paused caption when a clear event is appended before the playhead', async () => {
    await expectPausedCaptionUpdate(clear(6000), null);
  });

  it('clears a paused caption when a clear event is appended at the playhead', async () => {
    await expectPausedCaptionUpdate(clear(7000), null);
  });

  it.each([false, true])(
    'skips caption lookups while playback stays in the same caption (captions: %s)',
    async (showCaptions) => {
      vi.useFakeTimers({
        toFake: [
          'setTimeout',
          'clearTimeout',
          'requestAnimationFrame',
          'cancelAnimationFrame',
          'Date',
          'performance',
        ],
      });
      const player = await mount({ showCaptions });
      player.goto(2100, false);
      await tick();
      const lookups = vi.spyOn(annotations, 'getActiveCaption');
      player.play();
      lookups.mockClear();
      await vi.advanceTimersByTimeAsync(1000);
      await tick();
      expect(player.getReplayer().getCurrentTime()).toBeGreaterThan(2100);
      expect(lookups).not.toHaveBeenCalled();
      lookups.mockRestore();
    },
  );

  it('coalesces caption lookups when seeking across 100,000 captions', async () => {
    const events = [
      recording()[0],
      ...Array.from({ length: 100000 }, (_, i) => annotation(i + 1, String(i))),
      { ...recording().at(-1)!, timestamp: start + 100001 },
    ];
    const player = await mount({ events });
    const lookups = vi.spyOn(annotations, 'getActiveCaption');
    try {
      player.goto(100000, false);
      await tick();
      expect(target.querySelector('.rr-player__caption')?.textContent).toBe(
        '99999',
      );
      expect(lookups).toHaveBeenCalledTimes(1);
    } finally {
      lookups.mockRestore();
    }
  });

  it('restores captions across a later snapshot boundary and clears before the first caption', async () => {
    const events = recording();
    events.splice(3, 0, { ...events[0], timestamp: start + 3000 });
    const player = await mount({ events });
    player.getReplayer().pause(4000);
    await tick();
    expect(target.querySelector('.rr-player__caption')?.textContent).toContain(
      'Click Save',
    );
    player.getReplayer().pause(1000);
    await tick();
    expect(target.querySelector('.rr-player__caption')).toBeNull();
  });

  it('follows playback speed and freezes captions while paused', async () => {
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'Date',
        'performance',
      ],
    });
    const player = await mount();
    player.play();
    await vi.advanceTimersByTimeAsync(2500);
    await tick();
    expect(target.querySelector('.rr-player__caption')?.textContent).toContain(
      'Click Save',
    );
    player.pause();
    await vi.advanceTimersByTimeAsync(5000);
    await tick();
    expect(target.querySelector('.rr-player__caption')?.textContent).toContain(
      'Click Save',
    );
    player.setSpeed(4);
    player.play();
    await vi.advanceTimersByTimeAsync(750);
    await tick();
    expect(target.querySelector('.rr-player__caption')).toBeNull();
  });

  const fakeFrames = () =>
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'Date',
        'performance',
      ],
    });
  const recordTimes = (player: Player) => {
    const times: number[] = [];
    player.addEventListener(
      'ui-update-current-time',
      ({ payload }: { payload: number }) => times.push(payload),
    );
    return times;
  };

  it.each([1, 8])(
    'updates the controls about 30 times a second and pauses at the exact time (%s x)',
    async (speed) => {
      fakeFrames();
      const player = await mount({ speed });
      const times = recordTimes(player);
      const onProgress = vi.fn();
      player.addEventListener('ui-update-progress', onProgress);
      const exact = () => player.getReplayer().getCurrentTime();
      const frame = async () => {
        vi.advanceTimersToNextFrame();
        await tick();
      };
      player.play();
      for (let i = 0; i < 60; i++) await frame();
      expect(times.length).toBeGreaterThanOrEqual(25);
      expect(times.length).toBeLessThanOrEqual(35);
      expect(onProgress).toHaveBeenCalledTimes(times.length);

      // Pause on a frame the controls skipped.
      if (times.at(-1) === exact()) await frame();
      expect(times.at(-1)).toBeLessThan(exact());
      player.pause();
      await tick();
      expect(times.at(-1)).toBe(exact());
      expect(onProgress).toHaveBeenLastCalledWith({ payload: exact() / 10000 });
      expect(target.querySelector('.rr-timeline__time')?.textContent).toBe(
        formatTime(exact()),
      );

      const play = vi.spyOn(player.getReplayer(), 'play');
      player.play();
      expect(play).toHaveBeenCalledWith(times.at(-1));
    },
  );

  // One of these ends on a frame the controls skip.
  it.each([6990, 7010])(
    'shows the end of the recording before it finishes (%s ms)',
    async (end) => {
      fakeFrames();
      const events = recording();
      events.at(-1)!.timestamp = start + end;
      const player = await mount({ events });
      const times = recordTimes(player);
      let shown: number | undefined;
      player.addEventListener('finish', () => (shown = times.at(-1)));
      player.goto(6965, true);
      await vi.advanceTimersByTimeAsync(500);
      expect(shown).toBeGreaterThanOrEqual(end);
    },
  );

  it('keeps the update rate when a range callback starts playback again', async () => {
    fakeFrames();
    const player = await mount();
    const times = recordTimes(player);
    const onEnd = vi.fn(() => player.goto(5000, true));
    player.playRange(0, 64, false, onEnd);
    await vi.advanceTimersByTimeAsync(1000);
    await tick();
    expect(onEnd).toHaveBeenCalledOnce();
    expect(times.at(-1)).toBeGreaterThan(5500);
    expect(times.length).toBeGreaterThanOrEqual(25);
    expect(times.length).toBeLessThanOrEqual(38);
  });

  it('shows a seek while playback is stalled', async () => {
    const player = await mount();
    vi.spyOn(player.getReplayer(), 'isStalled').mockReturnValue(true);
    const onTime = vi.fn();
    player.addEventListener('ui-update-current-time', onTime);
    player.play();
    player.goto(4000);
    await tick();
    expect(onTime).toHaveBeenLastCalledWith({ payload: 4000 });
    player.playRange(6000, 8000);
    await tick();
    expect(onTime).toHaveBeenLastCalledWith({ payload: 6000 });
  });

  it('shows the restart of a range that loops at the end of the recording', async () => {
    fakeFrames();
    const player = await mount();
    const times = recordTimes(player);
    player.playRange(9000, 10000, true);
    await vi.advanceTimersByTimeAsync(1300);
    await tick();
    const restart = times.lastIndexOf(9000);
    expect(times[restart - 1]).toBeGreaterThan(9900);
    expect(times.at(-1)).toBeGreaterThan(9200);
  });

  it('agrees with seeking after appending a caption at a queued timestamp', async () => {
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'Date',
        'performance',
      ],
    });
    const events = recording();
    events.splice(
      2,
      0,
      ...Array.from({ length: 10 }, (_, i) => annotation(2000, String(i))),
    );
    const player = await mount({ events });
    player.play();
    await vi.advanceTimersByTimeAsync(1000);
    player.addEvent(annotation(2000, 'Appended'));
    await vi.advanceTimersByTimeAsync(1500);
    await tick();
    expect(target.querySelector('.rr-player__caption')?.textContent).toBe(
      'Appended',
    );
    player.goto(2500, false);
    await tick();
    expect(target.querySelector('.rr-player__caption')?.textContent).toBe(
      'Appended',
    );
  });

  it('returns focus to the marker when Escape dismisses its focused panel', async () => {
    await mount();
    const marker = target.querySelector<HTMLButtonElement>('.rr-custom-event');
    const panel = target.querySelector<HTMLDivElement>('[role="dialog"]');
    panel?.focus();
    expect(document.activeElement).toBe(panel);
    panel?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await tick();
    expect(document.activeElement).toBe(marker);
    expect(target.querySelector('[role="dialog"]')).toBeNull();
  });

  it('returns focus to the timeline when Escape dismisses a panel during skipping', async () => {
    const player = await mount();
    player.goto(2000, false);
    await tick();
    const marker = target.querySelector<HTMLButtonElement>('.rr-custom-event');
    const panel = target.querySelector<HTMLDivElement>('[role="dialog"]');
    const timeline = target.querySelector<HTMLElement>('[role="slider"]');

    panel?.focus();
    expect(document.activeElement).toBe(panel);
    player.getReplayer().speedService.send({
      type: 'FAST_FORWARD',
      payload: { speed: 5 },
    });
    await tick();
    expect(player.getReplayer().speedService.state.value).toBe('skipping');
    expect(marker?.disabled).toBe(true);

    panel?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await tick();

    expect(target.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(timeline);
    expect(player.getReplayer().getCurrentTime()).toBe(2000);
  });

  it('reads annotations from packed events', async () => {
    const player = await mount({
      events: recording().map((event) => pack(event)),
    });
    player.goto(2000, false);
    await tick();
    expect(target.querySelector('.rr-player__caption')?.textContent).toContain(
      'Click Save',
    );
  });

  it('omits the caption toggle when there are no annotations', async () => {
    await mount({
      events: recording().filter(
        (event) => event.type !== EventType.Annotation,
      ),
    });
    expect(target.querySelector('button[aria-pressed]')).toBeNull();
  });

  it('dismisses hover timeline marker panels with Escape even when the marker is not focused', async () => {
    await mount();
    expect(target.querySelector('[role="dialog"]')).not.toBeNull();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await tick();
    expect(target.querySelector('[role="dialog"]')).toBeNull();
    target
      .querySelector('.rr-custom-event')
      ?.dispatchEvent(new Event('mouseenter'));
    await tick();
    expect(target.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it('lets marker shortcuts bubble without seeking and dismisses focused timeline marker panels', async () => {
    const player = await mount();
    player.goto(2000, false);
    await tick();
    const marker = target.querySelector('.rr-custom-event');
    const keys: string[] = [];
    const onKey = (event: KeyboardEvent) => keys.push(event.key);
    window.addEventListener('keydown', onKey);
    try {
      for (const key of ['k', 'ArrowRight', 'Escape']) {
        marker?.dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true }),
        );
      }
      await tick();
      expect(keys).toEqual(['k', 'ArrowRight', 'Escape']);
      expect(player.getReplayer().getCurrentTime()).toBe(2000);
      expect(target.querySelector('[role="dialog"]')).toBeNull();
      marker?.dispatchEvent(new Event('focus'));
      await tick();
      expect(target.querySelector('[role="dialog"]')).not.toBeNull();
      marker?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      await tick();
      expect(target.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      window.removeEventListener('keydown', onKey);
    }
  });

  it('shows timeline markers without a CC toggle when no caption set events exist', async () => {
    await mount({
      events: [
        recording()[0],
        timelineMarker(2000, 'Just a timeline marker'),
        clear(5000),
      ],
    });
    expect(target.querySelectorAll('.rr-custom-event')).toHaveLength(1);
    expect(target.querySelector('button[aria-pressed]')).toBeNull();
  });

  it('colors annotation markers separately from custom event tags', async () => {
    await mount({
      timelineMarkerColor: 'red',
      tags: { annotation: 'blue', ordinary: 'green' },
    });
    expect(
      (target.querySelector('.rr-custom-event__tick') as HTMLElement).style
        .background,
    ).toBe('red');
    expect(
      (target.querySelector('[title="ordinary"]') as HTMLElement).style
        .background,
    ).toBe('green');
  });

  it('emits annotation events separately from custom events during seeks', async () => {
    const player = await mount();
    const seen: eventWithTime[] = [];
    const custom: eventWithTime[] = [];
    player
      .getReplayer()
      .on('annotation', (event) => seen.push(event as eventWithTime));
    player
      .getReplayer()
      .on('custom-event', (event) => custom.push(event as eventWithTime));
    player.goto(6500, false);
    expect(
      seen.map(({ type, timestamp, data }) => ({ type, timestamp, data })),
    ).toEqual([
      annotation(2000, 'Click Save\n<b>project</b>'),
      timelineMarker(2000, 'Click Save to create your project.'),
      clear(5000),
    ]);
    expect(
      custom.map(({ type, timestamp, data }) => ({ type, timestamp, data })),
    ).toEqual([recording()[4]]);
  });

  it('never creates timeline markers for caption set, clear, or invalid annotation events', async () => {
    const player = await mount();
    expect(target.querySelectorAll('.rr-custom-event')).toHaveLength(1);
    expect(target.querySelector('[title="annotation"]')).toBeNull();
    player.addEvent({
      type: EventType.Annotation,
      timestamp: start + 7000,
      data: { type: 'caption', text: 123 } as never,
    });
    await Promise.resolve();
    await tick();
    await tick();
    player.goto(7000, false);
    await tick();
    expect(target.querySelector('.rr-player__caption')).toBeNull();
    expect(target.querySelector('[title="annotation"]')).toBeNull();
  });

  it('keeps the default caption look without captionStyle', async () => {
    const player = await mount();
    player.goto(2000, false);
    await tick();
    const caption = target.querySelector<HTMLElement>('.rr-player__caption');
    expect(caption?.className).toBe('rr-player__caption');
    expect(caption?.getAttribute('style')).toBeFalsy();
  });

  it('keeps the default caption look when no captionStyle value is usable', async () => {
    const player = await mount({
      captionStyle: { position: 'middle', color: undefined },
    });
    player.goto(2000, false);
    await tick();
    expect(target.querySelector('.rr-player__caption')?.className).toBe(
      'rr-player__caption',
    );
    coverCaptions();
    await tick();
    expect(raised()).toBe(true);
  });

  it('applies captionStyle position, size, colors and outline', async () => {
    const player = await mount({
      captionStyle: {
        position: 'top-right',
        fontSize: '24px',
        color: 'yellow',
        background: 'transparent',
        outline: 'black',
      },
    });
    player.goto(2000, false);
    await tick();
    const caption = target.querySelector<HTMLElement>('.rr-player__caption');
    expect(caption?.classList.contains('rr-player__caption--top')).toBe(true);
    expect(caption?.classList.contains('rr-player__caption--right')).toBe(true);
    expect(caption?.classList.contains('rr-player__caption--left')).toBe(false);
    expect(caption?.parentElement?.style.fontSize).toBe('24px');
    expect(caption?.style.color).toBe('yellow');
    expect(caption?.style.background).toBe('transparent');
    expect(caption?.style.textShadow).toContain('black');
    expect(caption?.textContent).toBe('Click Save\n<b>project</b>');

    player.$set({ captionStyle: { position: 'left' } });
    await tick();
    expect(caption?.classList.contains('rr-player__caption--middle')).toBe(
      true,
    );
    expect(caption?.classList.contains('rr-player__caption--left')).toBe(true);
    expect(caption?.classList.contains('rr-player__caption--top')).toBe(false);
    expect(caption?.style.color).toBe('');
  });

  describe('caption lift', () => {
    const bottom = { captionStyle: { position: 'bottom' } };

    it.each([
      { name: 'default', props: {} },
      { name: 'styled', props: bottom },
    ])(
      'lifts a $name bottom caption when a marker panel covers it',
      async ({ props }) => {
        const player = await mount(props);
        player.goto(2000, false);
        await tick();
        expect(raised()).toBe(false);
        coverCaptions();
        await tick();
        expect(raised()).toBe(true);
      },
    );

    it('keeps the caption lifted after the panel closes', async () => {
      const player = await mount(bottom);
      player.goto(2000, false);
      await tick();
      coverCaptions();
      await tick();
      uncoverCaptions();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await tick();
      expect(raised()).toBe(true);
    });

    it('shows the next caption in its normal position', async () => {
      vi.useFakeTimers({
        toFake: [
          'setTimeout',
          'clearTimeout',
          'requestAnimationFrame',
          'cancelAnimationFrame',
          'Date',
          'performance',
        ],
      });
      const player = await mount({ ...bottom, events: twoCaptions() });
      player.goto(2000, false);
      await tick();
      coverCaptions();
      await tick();
      uncoverCaptions();
      await tick();
      player.play();
      await vi.advanceTimersByTimeAsync(1500);
      await tick();
      expect(target.querySelector('.rr-player__caption')?.textContent).toBe(
        'Next caption',
      );
      expect(raised()).toBe(false);
    });

    it('resets the lift when a seek shows another caption', async () => {
      const player = await mount({ ...bottom, events: twoCaptions() });
      player.goto(2000, false);
      await tick();
      coverCaptions();
      await tick();
      uncoverCaptions();
      player.goto(3500, false);
      await tick();
      expect(target.querySelector('.rr-player__caption')?.textContent).toBe(
        'Next caption',
      );
      expect(raised()).toBe(false);
    });

    it('never moves a caption styled at the top', async () => {
      const player = await mount({ captionStyle: { position: 'top' } });
      player.goto(2000, false);
      await tick();
      coverCaptions();
      await tick();
      expect(raised()).toBe(false);
    });

    it('does not lift for a dismissed panel', async () => {
      const player = await mount(bottom);
      player.goto(2000, false);
      await tick();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await tick();
      coverCaptions();
      await tick();
      expect(raised()).toBe(false);
    });
  });
});
