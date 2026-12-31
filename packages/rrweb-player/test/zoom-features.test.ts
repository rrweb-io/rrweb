// @vitest-environment happy-dom
import { EventType } from '@rrweb/types';
import { tick } from 'svelte';
import { afterEach, describe, expect, it } from 'vitest';
import Player from '../src/Player.svelte';
import { stepZoom, type PlayerFeatures } from '../src/features';

let player: Player;
let target: HTMLDivElement;

async function mount(
  features: PlayerFeatures,
  props: Record<string, unknown> = {},
) {
  target = document.createElement('div');
  document.body.append(target);
  player = new Player({
    target,
    props: {
      events: [
        {
          type: EventType.Meta,
          timestamp: 1000,
          data: { href: 'https://example.com', width: 800, height: 600 },
        },
        {
          type: EventType.Custom,
          timestamp: 3000,
          data: { tag: 'end', payload: {} },
        },
      ],
      autoPlay: false,
      features,
      ...props,
    },
  });
  await tick();
}

const replay = () => target.querySelector<HTMLElement>('.replayer-wrapper')!;
// happy-dom has no layout, so the tests report the recording's size the way
// the replayer does after it rebuilds the page.
const recordedSize = () =>
  (
    player.getReplayer() as unknown as {
      emitter: { emit(type: string, payload: unknown): void };
    }
  ).emitter.emit('resize', { width: 800, height: 600 });

// Lays the replay out at its recorded size, so a resize of the player itself
// rescales it, as in a browser.
function layOutReplay(width = 800, height = 600) {
  const iframe = player.getReplayer().iframe;
  Object.defineProperty(iframe, 'offsetWidth', {
    value: width,
    configurable: true,
  });
  Object.defineProperty(iframe, 'offsetHeight', {
    value: height,
    configurable: true,
  });
}
const zoomOption = (name: string) =>
  [...target.querySelectorAll<HTMLButtonElement>('.rr-option')].find((row) =>
    row.textContent?.trim().startsWith(name),
  ) ?? null;
const trueSizeLabel = () => zoomOption('True size');
const zoomValue = () =>
  target.querySelector('.rr-control-value')?.textContent?.trim();
const zoomSlider = () =>
  target.querySelector<HTMLInputElement>('[aria-label="Replay zoom"]')!;

it('steps zoom on a log scale from the keyboard and keeps the slider precise', async () => {
  await mount({ toolbar: true, zoom: {} });
  const trigger = target.querySelector<HTMLButtonElement>(
    '[aria-label="Zoom"]',
  )!;
  const press = (element: HTMLElement, key: string) =>
    element.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    );

  expect(trigger.getAttribute('aria-keyshortcuts')).toBe('Plus = -');
  expect(press(trigger, '+')).toBe(false);
  await tick();
  expect(replay().style.getPropertyValue('scale')).toBe('1.19');
  await openZoomPanel();
  const slider = target.querySelector<HTMLInputElement>(
    '[aria-label="Replay zoom"]',
  )!;
  expect(slider.step).toBe('1');
  expect(press(slider, 'ArrowRight')).toBe(false);
  await tick();
  expect(slider.value).toBe('141');
  expect(press(slider, '-')).toBe(false);
  await tick();
  expect(slider.value).toBe('119');
  expect(press(slider, '-')).toBe(false);
  await tick();
  expect(slider.value).toBe('100');
});

it('marks the zoom button while the replay is not at Fit', async () => {
  await mount({ toolbar: true, zoom: {} });
  const button = () =>
    target.querySelector<HTMLElement>(
      '.rr-toolbar__control[data-rr-panel="zoom"]',
    )!;
  const description = () => {
    const id = button().getAttribute('aria-describedby');
    return id ? target.querySelector(`#${id}`)?.textContent : null;
  };
  expect(button().hasAttribute('data-rr-changed')).toBe(false);
  expect(description()).toBeNull();
  player.setZoom(2);
  await tick();
  expect(button().hasAttribute('data-rr-changed')).toBe(true);
  expect(description()).toBe('200%');
  player.fit();
  await tick();
  expect(button().hasAttribute('data-rr-changed')).toBe(false);
  expect(description()).toBeNull();
});

it('steps from any zoom to the next mark, within the limit', () => {
  // Each doubling has four marks, so four steps double the zoom.
  let zoom = 1;
  for (let i = 0; i < 4; i++) zoom = stepZoom(zoom, 1, 8);
  expect(zoom).toBe(2);
  // Between marks, a step lands on the next mark in that direction.
  expect(stepZoom(1.5, 1, 8)).toBe(1.68);
  expect(stepZoom(1.5, -1, 8)).toBe(1.41);
  expect(stepZoom(1.6, 1, 8)).toBe(1.68);
  expect(stepZoom(1.25, -1, 8)).toBe(1.19);
  // Right beside a mark, a step still lands on it.
  expect(stepZoom(1.18, 1, 8)).toBe(1.19);
  expect(stepZoom(1.42, -1, 8)).toBe(1.41);
  expect(stepZoom(1.99, 1, 8)).toBe(2);
  expect(stepZoom(2.01, -1, 8)).toBe(2);
  expect(stepZoom(3, 1, 3.2)).toBe(3.2);
  expect(stepZoom(1.1, -1, 4)).toBe(1);
  expect(stepZoom(1, -1, 4)).toBe(1);
});

async function openZoomPanel() {
  target.querySelector<HTMLButtonElement>('[aria-label="Zoom"]')!.click();
  await tick();
}

afterEach(() => {
  player?.$destroy();
  target?.remove();
});

describe('replay zoom', () => {
  it('leaves the replay unzoomable unless features.zoom is set', async () => {
    await mount({ toolbar: true });
    player.setZoom(3);
    await tick();
    expect(replay().style.getPropertyValue('scale')).toBe('');
    expect(target.querySelector('.rr-player__surface')).toBeNull();
    expect(target.querySelector('[aria-label="Zoom"]')).toBeNull();
  });

  it('leaves the replay styles alone for click-to-play without zoom', async () => {
    await mount({}, { clickToPlay: true });
    expect(target.querySelector('.rr-player__surface')).not.toBeNull();
    expect(replay().style.getPropertyValue('scale')).toBe('');
    expect(replay().style.getPropertyValue('translate')).toBe('');
  });

  it('keeps focus in the player when Escape fits a focused viewport', async () => {
    await mount({ toolbar: true, zoom: {} });
    player.setZoom(2);
    await tick();
    const surface = target.querySelector<HTMLElement>('.rr-player__surface')!;
    surface.focus();
    target
      .querySelector<HTMLElement>('.rr-toolbar__control[data-rr-panel="zoom"]')!
      .setAttribute('aria-label', 'Vergrößern');
    surface.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await tick();
    expect(target.querySelector('.rr-player__surface')).toBeNull();
    expect(document.activeElement?.getAttribute('aria-label')).toBe(
      'Vergrößern',
    );
  });

  it('keeps the Zoom button for the object form of the toolbar option', async () => {
    await mount({ toolbar: { recordingStartTime: false }, zoom: {} });
    player.setZoom(2);
    await tick();
    const surface = target.querySelector<HTMLElement>('.rr-player__surface')!;
    surface.focus();
    player.fit();
    await tick();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Zoom');
  });

  it('opens at features.zoom.start and marks the zoom button only away from it', async () => {
    const button = () =>
      target.querySelector<HTMLElement>(
        '.rr-toolbar__control[data-rr-panel="zoom"]',
      )!;
    const description = () => {
      const id = button().getAttribute('aria-describedby');
      return id ? target.querySelector(`#${id}`)?.textContent : null;
    };
    await mount(
      { toolbar: true, zoom: { start: 'true-size' } },
      { width: 400, height: 300 },
    );
    recordedSize();
    await tick();
    await openZoomPanel();
    expect(zoomValue()).toBe('True size · 200%');
    expect(button().hasAttribute('data-rr-changed')).toBe(false);
    player.fit();
    await tick();
    expect(description()).toBe('Fit');
    player.trueSize();
    await tick();
    expect(button().hasAttribute('data-rr-changed')).toBe(false);
    player.$destroy();
    target.remove();

    await mount({ toolbar: true, zoom: { start: 2 } });
    await openZoomPanel();
    expect(zoomValue()).toBe('200%');
    expect(button().hasAttribute('data-rr-changed')).toBe(false);
    player.setZoom(3);
    await tick();
    expect(description()).toBe('300%');
    player.setZoom(2);
    await tick();
    expect(button().hasAttribute('data-rr-changed')).toBe(false);
    // A lower limit holds the start back without counting as a change.
    player.$set({ features: { toolbar: true, zoom: { start: 2, max: 1.5 } } });
    await tick();
    expect(button().hasAttribute('data-rr-changed')).toBe(false);
    player.$destroy();
    target.remove();

    await mount({ toolbar: true, zoom: { start: 'twice' as never } });
    await openZoomPanel();
    expect(zoomValue()).toBe('Fit');
    expect(button().hasAttribute('data-rr-changed')).toBe(false);
  });

  it('keeps a zoom asked for in the same update that enables zoom', async () => {
    await mount({ toolbar: true });
    player.$set({ features: { toolbar: true, zoom: { start: 'true-size' } } });
    player.setZoom(2);
    await tick();
    await openZoomPanel();
    expect(zoomValue()).toBe('200%');
    player.$destroy();
    target.remove();

    await mount({ toolbar: true }, { width: 400, height: 300 });
    recordedSize();
    player.$set({ features: { toolbar: true, zoom: { start: 2 } } });
    player.fit();
    await tick();
    await openZoomPanel();
    expect(zoomValue()).toBe('Fit');
  });

  it('keeps the zoom button marked at True size once it matches the window', async () => {
    await mount({ toolbar: true, zoom: {} }, { width: 400, height: 300 });
    recordedSize();
    const button = () =>
      target.querySelector<HTMLElement>(
        '.rr-toolbar__control[data-rr-panel="zoom"]',
      )!;
    const description = () => {
      const id = button().getAttribute('aria-describedby');
      return id ? target.querySelector(`#${id}`)?.textContent : null;
    };
    player.trueSize();
    await tick();
    expect(button().hasAttribute('data-rr-changed')).toBe(true);
    expect(description()).toBe('True size · 200%');
    // A lower limit holds True size short of the recorded size.
    player.$set({ features: { toolbar: true, zoom: { max: 1.5 } } });
    await tick();
    expect(description()).toBe('True size · 150%');
    player.$set({ features: { toolbar: true, zoom: {} } });
    player.$set({ width: 800, height: 600 });
    await tick();
    recordedSize();
    await tick();
    await openZoomPanel();
    expect(zoomValue()).toBe('True size · 100%');
    expect(button().hasAttribute('data-rr-changed')).toBe(true);
    // Larger than the recording, the replay fits, and True size stays named.
    player.$set({ width: 1600, height: 1200 });
    await tick();
    expect(description()).toBe('True size · 100%');
    player.fit();
    await tick();
    expect(button().hasAttribute('data-rr-changed')).toBe(false);
  });

  it('snaps to true size only when the pointer that dragged is released', async () => {
    await mount({ toolbar: true, zoom: {} }, { width: 400, height: 300 });
    recordedSize();
    await openZoomPanel();
    const pointer = (type: string, pointerId: number) =>
      zoomSlider().dispatchEvent(new PointerEvent(type, { pointerId }));
    pointer('pointerdown', 1);
    zoomSlider().value = '205';
    zoomSlider().dispatchEvent(new Event('input', { bubbles: true }));
    pointer('pointerdown', 2);
    pointer('pointerup', 2);
    await tick();
    expect(zoomValue()).toBe('205%');
    pointer('pointerup', 1);
    await tick();
    expect(zoomValue()).toBe('True size · 200%');
  });

  it('keeps a zoomed live surface enabled for panning, without play', async () => {
    await mount({ zoom: {} }, { clickToPlay: true });
    player.setZoom(2);
    player.getReplayer().startLive();
    await tick();
    const surface = target.querySelector<HTMLButtonElement>(
      '.rr-player__surface',
    )!;
    expect(surface.disabled).toBe(false);
    expect(surface.getAttribute('aria-disabled')).toBe('true');
    player.fit();
    await tick();
    expect(
      target.querySelector<HTMLButtonElement>('.rr-player__surface')!.disabled,
    ).toBe(true);
  });

  it('leaves a drag where the host moves the zoom before release', async () => {
    await mount({ toolbar: true, zoom: {} }, { width: 400, height: 300 });
    recordedSize();
    await openZoomPanel();
    zoomSlider().dispatchEvent(
      new PointerEvent('pointerdown', { pointerId: 1 }),
    );
    zoomSlider().value = '205';
    zoomSlider().dispatchEvent(new Event('input', { bubbles: true }));
    await tick();
    player.setZoom(3);
    await tick();
    zoomSlider().dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }));
    await tick();
    expect(zoomValue()).toBe('300%');
  });

  it('keeps focus on the surface when clickToPlay changes while zoomed', async () => {
    await mount({ toolbar: true, zoom: {} }, { clickToPlay: true });
    player.setZoom(2);
    await tick();
    const surface = () =>
      target.querySelector<HTMLElement>('.rr-player__surface')!;
    surface().focus();
    for (const clickToPlay of [false, true]) {
      player.$set({ clickToPlay });
      await tick();
      await tick();
      expect(surface().localName).toBe(clickToPlay ? 'button' : 'div');
      expect(document.activeElement).toBe(surface());
    }
  });

  it('turns cursor following off when the viewer pans with the keyboard', async () => {
    await mount({ toolbar: true, zoom: {} });
    player.setZoom(2);
    await tick();
    target.querySelector('.rr-player__surface')!.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowUp',
        bubbles: true,
        cancelable: true,
      }),
    );
    await openZoomPanel();
    expect(
      target.querySelector<HTMLInputElement>('[aria-label="Follow cursor"]')!
        .checked,
    ).toBe(false);
  });

  it.each([
    ['', true],
    [' with toolbar options', { recordingStart: false }],
  ] as const)(
    'keeps focus in the player when setZoom(1) removes the viewport%s',
    async (_, toolbar) => {
      await mount({ toolbar, zoom: {} });
      player.setZoom(2);
      await tick();
      target.querySelector<HTMLElement>('.rr-player__surface')!.focus();
      player.setZoom(1);
      await tick();
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Zoom');
    },
  );

  it('leaves focus on another control when setZoom(1) removes the viewport', async () => {
    await mount({ toolbar: true, zoom: {} });
    player.setZoom(2);
    await tick();
    const play = target.querySelector<HTMLElement>(
      '[aria-label="Play"], [aria-label="Pause"]',
    )!;
    play.focus();
    player.setZoom(1);
    await tick();
    expect(document.activeElement).toBe(play);
  });

  it.each([
    ['lowers the maximum to 1', { toolbar: true, zoom: { max: 1 } }],
    ['turns zoom off', { toolbar: true }],
  ])('keeps focus in the player when the host %s', async (_, features) => {
    await mount({ toolbar: true, zoom: { max: 2 } });
    player.setZoom(2);
    await tick();
    target.querySelector<HTMLElement>('.rr-player__surface')!.focus();
    player.$set({ features });
    await tick();
    expect(document.activeElement).toBe(target.querySelector('.rr-player'));
  });

  it('keeps focus in a player inside a shadow root', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const shadow = host.attachShadow({ mode: 'open' });
    target = document.createElement('div');
    shadow.append(target);
    player = new Player({
      target,
      props: {
        events: [
          {
            type: EventType.Meta,
            timestamp: 1000,
            data: { href: 'https://example.com', width: 800, height: 600 },
          },
          {
            type: EventType.Custom,
            timestamp: 3000,
            data: { tag: 'end', payload: {} },
          },
        ],
        autoPlay: false,
        features: { toolbar: true, zoom: {} },
      },
    });
    try {
      await tick();
      player.setZoom(2);
      await tick();
      target.querySelector<HTMLElement>('.rr-player__surface')!.focus();
      player.fit();
      await tick();
      expect(shadow.activeElement?.getAttribute('aria-label')).toBe('Zoom');
    } finally {
      player.$destroy();
      host.remove();
    }
  });

  it('keeps focus in the player when the host removes the Zoom panel', async () => {
    await mount({ toolbar: true, zoom: {} });
    await openZoomPanel();
    target.querySelector<HTMLElement>('[aria-label="Replay zoom"]')!.focus();
    player.$set({ features: { toolbar: true } });
    await tick();
    expect(document.activeElement).toBe(target.querySelector('.rr-player'));
  });

  it('keeps focus in the player when the host hides the controller', async () => {
    await mount({ toolbar: true, zoom: {} });
    await openZoomPanel();
    target.querySelector<HTMLElement>('[aria-label="Replay zoom"]')!.focus();
    player.$set({ showController: false });
    await tick();
    expect(document.activeElement).toBe(target.querySelector('.rr-player'));
  });

  it('keeps Fit usable while the replay already fits', async () => {
    await mount({ toolbar: true, zoom: {} });
    await openZoomPanel();
    const fit = zoomOption('Fit to screen')!;
    // A focused button that turns disabled loses focus, closing the panel.
    expect(fit.disabled).toBe(false);
    fit.focus();
    fit.click();
    await tick();
    expect(document.activeElement).toBe(fit);
  });

  it('keeps focus in the player when the host turns click-to-play off', async () => {
    await mount({}, { clickToPlay: true });
    target.querySelector<HTMLElement>('.rr-player__surface')!.focus();
    player.$set({ clickToPlay: false });
    await tick();
    expect(target.querySelector('.rr-player__surface')).toBeNull();
    expect(document.activeElement).toBe(target.querySelector('.rr-player'));
  });

  it('plays from a click on the zoomed replay only with clickToPlay', async () => {
    const clickZoomed = async () => {
      player.setZoom(2);
      await tick();
      target
        .querySelector<HTMLElement>('.rr-player__surface')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await tick();
      return player.getReplayer().service.state.value;
    };
    await mount({ zoom: {} });
    expect(await clickZoomed()).toBe('paused');
    player.$destroy();
    target.remove();
    await mount({ zoom: {} }, { clickToPlay: true });
    expect(await clickZoomed()).toBe('playing');
  });

  it('describes a pan-only zoom surface and labels click-to-play by state', async () => {
    await mount({ zoom: {} });
    player.setZoom(2);
    await tick();
    let surface = target.querySelector<HTMLElement>('.rr-player__surface')!;
    expect(surface.tagName).toBe('DIV');
    expect(surface.getAttribute('role')).toBe('group');
    expect(surface.tabIndex).toBe(0);
    const hint = target.querySelector(
      `#${surface.getAttribute('aria-describedby')}`,
    );
    expect(hint?.textContent).toContain('Arrow keys move the view');

    player.$destroy();
    target.remove();
    await mount({ zoom: {} }, { clickToPlay: true });
    player.setZoom(2);
    await tick();
    surface = target.querySelector<HTMLElement>('.rr-player__surface')!;
    expect(surface.tagName).toBe('BUTTON');
    expect(surface.getAttribute('aria-label')).toBe('Play replay');
    surface.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await tick();
    expect(surface.getAttribute('aria-label')).toBe('Pause replay');
  });

  it('reaches the configured maximum on the slider', async () => {
    await mount({ toolbar: true, zoom: { max: 1.05 } });
    await openZoomPanel();
    const slider = target.querySelector<HTMLInputElement>(
      '[aria-label="Replay zoom"]',
    )!;
    expect(slider.step).toBe('1');
    slider.value = '105';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    await tick();
    expect(replay().style.getPropertyValue('scale')).toBe('1.05');
  });

  it('keeps focus in the player without the toolbar', async () => {
    await mount({ zoom: {} });
    player.setZoom(2);
    await tick();
    const surface = target.querySelector<HTMLElement>('.rr-player__surface')!;
    surface.focus();
    surface.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await tick();
    expect(document.activeElement).toBe(target.querySelector('.rr-player'));
  });

  it('leaves out the Zoom panel when the host turns that control off', async () => {
    await mount({ toolbar: true, zoom: {} });
    player.$set({ controls: { zoom: false } });
    await tick();
    expect(target.querySelector('[aria-label="Zoom"]')).toBeNull();
    player.setZoom(2);
    await tick();
    expect(replay().style.getPropertyValue('scale')).toBe('2');
  });

  it('zooms up to the configured maximum and follows a lowered one', async () => {
    await mount({ toolbar: true, zoom: { max: 2.5 } });
    player.setZoom(5);
    await tick();
    expect(replay().style.getPropertyValue('scale')).toBe('2.5');

    await openZoomPanel();
    const slider = target.querySelector<HTMLInputElement>(
      '[aria-label="Replay zoom"]',
    )!;
    expect(slider.max).toBe('250');

    player.$set({ features: { toolbar: true, zoom: { max: 1.5 } } });
    await tick();
    expect(replay().style.getPropertyValue('scale')).toBe('1.5');

    player.$set({ features: { toolbar: true } });
    await tick();
    expect(target.querySelector('.rr-player__surface')).toBeNull();
    expect(replay().style.getPropertyValue('scale')).toBe('');
    expect(target.querySelector('[aria-label="Zoom"]')).toBeNull();
  });

  it('starts following as features.zoom.follow says when zoom is turned on later', async () => {
    await mount({ toolbar: true });
    player.$set({ features: { toolbar: true, zoom: { follow: false } } });
    await tick();
    await openZoomPanel();
    expect(
      target.querySelector<HTMLInputElement>('[aria-label="Follow cursor"]')!
        .checked,
    ).toBe(false);
  });

  it('keeps the viewer follow choice through fit and option updates', async () => {
    await mount({ toolbar: true, zoom: { follow: false } });
    await openZoomPanel();
    const follow = () =>
      target.querySelector<HTMLInputElement>('[aria-label="Follow cursor"]')!;
    expect(follow().checked).toBe(false);
    follow().click();
    await tick();
    expect(follow().checked).toBe(true);

    player.setZoom(2);
    player.fit();
    player.$set({
      features: { toolbar: true, zoom: { max: 3, follow: false } },
    });
    await tick();
    expect(replay().style.getPropertyValue('scale')).toBe('');
    expect(follow().checked).toBe(true);
  });

  it('closes the time popup with Escape before it returns to Fit', async () => {
    await mount({ toolbar: true, zoom: {} });
    player.setZoom(2);
    const time = target.querySelector<HTMLElement>('.rr-time-pill')!;
    time.focus();
    await tick();
    const escape = async () => {
      time.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      await tick();
    };
    expect(target.querySelector('[role="tooltip"]')).not.toBeNull();
    await escape();
    expect(target.querySelector('[role="tooltip"]')).toBeNull();
    expect(replay().style.getPropertyValue('scale')).toBe('2');
    await escape();
    expect(replay().style.getPropertyValue('scale')).toBe('');
  });

  it('returns to Fit with Escape from inside the player', async () => {
    await mount({ toolbar: true, zoom: {} });
    await openZoomPanel();
    const slider = target.querySelector<HTMLInputElement>(
      '[aria-label="Replay zoom"]',
    )!;
    slider.value = '200';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    await tick();
    expect(replay().style.getPropertyValue('scale')).toBe('2');

    slider.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await tick();
    expect(replay().style.getPropertyValue('scale')).toBe('2');

    const play = target.querySelector<HTMLButtonElement>(
      '[aria-label="Play"]',
    )!;
    play.focus();
    play.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await tick();
    expect(replay().style.getPropertyValue('scale')).toBe('');
    expect(replay().style.getPropertyValue('translate')).toBe('');
  });

  it('leaves Escape in a player nested in a shadow root to that player', async () => {
    await mount({ toolbar: true, zoom: {} });
    player.setZoom(2);
    await tick();
    const host = document.createElement('div');
    target.querySelector('.rr-player')!.append(host);
    const root = host.attachShadow({ mode: 'open' });
    const innerTarget = document.createElement('div');
    root.append(innerTarget);
    const inner = new Player({
      target: innerTarget,
      props: {
        events: [
          {
            type: EventType.Meta,
            timestamp: 1000,
            data: { href: 'https://example.com', width: 800, height: 600 },
          },
          {
            type: EventType.Custom,
            timestamp: 3000,
            data: { tag: 'end', payload: {} },
          },
        ],
        autoPlay: false,
        features: { toolbar: true },
      },
    });
    await tick();
    try {
      root.querySelector('[aria-label="Play"]')!.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          composed: true,
        }),
      );
      await tick();
      expect(replay().style.getPropertyValue('scale')).toBe('2');
      target
        .querySelector('.rr-toolbar [aria-label="Play"]')!
        .dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
        );
      await tick();
      expect(replay().style.getPropertyValue('scale')).toBe('');
    } finally {
      inner.$destroy();
    }
  });

  it('fits on Escape while only a nested player has a panel open', async () => {
    await mount({ toolbar: true, zoom: {} });
    player.setZoom(2);
    await tick();
    const innerTarget = document.createElement('div');
    target.querySelector('.rr-player')!.append(innerTarget);
    const inner = new Player({
      target: innerTarget,
      props: {
        events: [
          {
            type: EventType.Meta,
            timestamp: 1000,
            data: { href: 'https://example.com', width: 800, height: 600 },
          },
          {
            type: EventType.Custom,
            timestamp: 3000,
            data: { tag: 'end', payload: {} },
          },
        ],
        autoPlay: false,
        features: { toolbar: true },
      },
    });
    await tick();
    try {
      innerTarget
        .querySelector<HTMLButtonElement>(
          '.rr-toolbar__control[aria-label="Playback speed"]',
        )!
        .click();
      await tick();
      expect(innerTarget.querySelector('.rr-control-panel')).not.toBeNull();
      const outerPlay = Array.from(
        target.querySelectorAll<HTMLElement>('[aria-label="Play"]'),
      ).find((button) => !innerTarget.contains(button))!;
      outerPlay.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      await tick();
      expect(replay().style.getPropertyValue('scale')).toBe('');
    } finally {
      inner.$destroy();
    }
  });

  it('leaves focus in a nested zoomed player when the outer one fits', async () => {
    await mount({ toolbar: true, zoom: {} });
    player.setZoom(2);
    await tick();
    const innerTarget = document.createElement('div');
    target.querySelector('.rr-player__viewport')!.append(innerTarget);
    const inner = new Player({
      target: innerTarget,
      props: {
        events: [
          {
            type: EventType.Meta,
            timestamp: 1000,
            data: { href: 'https://example.com', width: 800, height: 600 },
          },
          {
            type: EventType.Custom,
            timestamp: 3000,
            data: { tag: 'end', payload: {} },
          },
        ],
        autoPlay: false,
        features: { toolbar: true, zoom: {} },
      },
    });
    await tick();
    try {
      inner.setZoom(2);
      await tick();
      const innerSurface = innerTarget.querySelector<HTMLElement>(
        '.rr-player__surface',
      )!;
      innerSurface.focus();
      player.fit();
      await tick();
      expect(document.activeElement).toBe(innerSurface);
    } finally {
      inner.$destroy();
    }
  });

  it('offers True size, which shows the recording at its recorded size', async () => {
    // An 800x600 recording fitted into 400x300 is shown at half size.
    await mount({ toolbar: true, zoom: {} }, { width: 400, height: 300 });
    recordedSize();
    await openZoomPanel();
    const trueSize = () => zoomOption('True size');
    const value = () =>
      target.querySelector('.rr-control-value')?.textContent?.trim();
    const slider = () =>
      target.querySelector<HTMLInputElement>('[aria-label="Replay zoom"]')!;

    trueSize()!.click();
    await tick();
    expect(replay().style.getPropertyValue('scale')).toBe('2');
    expect(value()).toBe('True size · 200%');
    expect(trueSize()!.getAttribute('aria-pressed')).toBe('true');
    expect(slider().getAttribute('aria-valuetext')).toBe('True size');

    player.$set({ width: 200, height: 150 });
    await tick();
    recordedSize();
    await tick();
    expect(replay().style.getPropertyValue('scale')).toBe('4');

    slider().value = '150';
    slider().dispatchEvent(new Event('input', { bubbles: true }));
    await tick();
    expect(value()).toBe('150%');
    expect(trueSize()!.getAttribute('aria-pressed')).toBe('false');
  });

  it('does not mark Fit while True size holds the replay at the fitted size', async () => {
    await mount({ toolbar: true, zoom: {} }, { width: 400, height: 300 });
    layOutReplay();
    recordedSize();
    await openZoomPanel();
    zoomOption('True size')!.click();
    await tick();
    // At 800x600 the fitted size is the recorded size.
    player.$set({ width: 800, height: 600 });
    await tick();
    expect(zoomValue()).toBe('True size · 100%');
    const fit = zoomOption('Fit to screen')!;
    expect(fit.getAttribute('aria-pressed')).toBe('false');
    fit.click();
    await tick();
    expect(zoomValue()).toBe('Fit');
    expect(fit.getAttribute('aria-pressed')).toBe('true');
  });

  it('chooses True size from trueSize() as the True size row does', async () => {
    // Called at startup, before the replayer reports the recording's size.
    await mount({ toolbar: true, zoom: {} }, { width: 400, height: 300 });
    player.trueSize();
    recordedSize();
    await tick();
    await openZoomPanel();
    expect(replay().style.getPropertyValue('scale')).toBe('2');
    expect(zoomValue()).toBe('True size · 200%');
    expect(trueSizeLabel()!.getAttribute('aria-pressed')).toBe('true');
    expect(zoomSlider().getAttribute('aria-valuetext')).toBe('True size');

    // It keeps the recorded size when the player is resized.
    player.$set({ width: 200, height: 150 });
    await tick();
    recordedSize();
    await tick();
    expect(replay().style.getPropertyValue('scale')).toBe('4');

    // setZoom() leaves True size: the zoom no longer follows a resize.
    player.setZoom(2);
    await tick();
    expect(zoomValue()).toBe('200%');
    expect(trueSizeLabel()!.getAttribute('aria-pressed')).toBe('false');
    player.$set({ width: 100, height: 75 });
    await tick();
    recordedSize();
    await tick();
    expect(replay().style.getPropertyValue('scale')).toBe('2');
  });

  it('leaves a True size chosen by trueSize() on Escape and fit()', async () => {
    await mount({ toolbar: true, zoom: {} }, { width: 400, height: 300 });
    player.trueSize();
    recordedSize();
    await tick();
    target
      .querySelector('.rr-player')!
      .dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    await tick();
    expect(replay().style.getPropertyValue('scale')).toBe('');

    player.trueSize();
    await tick();
    expect(replay().style.getPropertyValue('scale')).toBe('2');
    player.fit();
    await tick();
    player.$set({ width: 200, height: 150 });
    await tick();
    recordedSize();
    await tick();
    await openZoomPanel();
    expect(replay().style.getPropertyValue('scale')).toBe('');
    expect(trueSizeLabel()!.getAttribute('aria-pressed')).toBe('false');
  });

  it('keeps the fitted replay on trueSize() without features.zoom', async () => {
    await mount({ toolbar: true }, { width: 400, height: 300 });
    player.trueSize();
    recordedSize();
    await tick();
    expect(replay().style.getPropertyValue('scale')).toBe('');
    expect(target.querySelector('[aria-label="Zoom"]')).toBeNull();
    player.$set({ features: { toolbar: true, zoom: {} } });
    await tick();
    expect(replay().style.getPropertyValue('scale')).toBe('');
  });

  it('keeps focus in the panel when the True size label goes away', async () => {
    await mount({ toolbar: true, zoom: {} }, { width: 400, height: 300 });
    recordedSize();
    await openZoomPanel();
    const label = zoomOption('True size')!;
    label.focus();
    label.click();
    await tick();
    player.$set({ width: 800, height: 600 });
    await tick();
    recordedSize();
    await tick();
    expect(zoomOption('True size')).toBeNull();
    expect(document.activeElement).toBe(
      target.querySelector('[aria-label="Replay zoom"]'),
    );
  });

  it('follows a resize of the player itself at True size', async () => {
    await mount({ toolbar: true, zoom: {} }, { width: 400, height: 300 });
    recordedSize();
    const iframe = player.getReplayer().iframe;
    Object.defineProperty(iframe, 'offsetWidth', { value: 800 });
    Object.defineProperty(iframe, 'offsetHeight', { value: 600 });
    await openZoomPanel();
    zoomOption('True size')!.click();
    await tick();
    expect(replay().style.getPropertyValue('scale')).toBe('2');
    player.$set({ width: 200, height: 150 });
    await tick();
    expect(replay().style.getPropertyValue('scale')).toBe('4');
    player.$set({ width: 320, height: 240 });
    await tick();
    expect(replay().style.getPropertyValue('scale')).toBe('2.5');
  });

  it('marks true size on the slider and offers Fit and True size as choices under it', async () => {
    await mount({ toolbar: true, zoom: {} }, { width: 400, height: 300 });
    recordedSize();
    await openZoomPanel();
    // True size is 2 on a 1 to 4 slider: a third of the way along.
    const mark = target.querySelector<HTMLElement>('.rr-zoom-mark')!;
    expect(Number(mark.style.getPropertyValue('--rr-mark-at'))).toBeCloseTo(
      1 / 3,
    );
    expect(target.querySelector('.rr-zoom-max')?.textContent).toBe('4×');
    // The slider row holds only the slider and its limit.
    const range = target.querySelector('.rr-control-range')!;
    expect(range.querySelector('button')).toBeNull();
    expect(
      range.firstElementChild?.querySelector('input[type="range"]'),
    ).not.toBeNull();
    expect(range.lastElementChild?.className).toContain('rr-zoom-max');
    expect(target.querySelector('.rr-control-panel')?.textContent).not.toMatch(
      /Drag the replay|Escape returns/,
    );
    const fit = zoomOption('Fit to screen')!;
    const options = [...target.querySelectorAll('.rr-options .rr-option')];
    expect(options).toEqual([fit, trueSizeLabel()]);
    expect(fit.textContent?.trim()).toBe('Fit to screen');
    expect(trueSizeLabel()!.textContent?.replace(/\s+/g, '')).toBe(
      'Truesize200%',
    );
    expect(fit.getAttribute('aria-pressed')).toBe('true');
    expect(trueSizeLabel()!.getAttribute('aria-pressed')).toBe('false');
    trueSizeLabel()!.click();
    await tick();
    expect(trueSizeLabel()!.getAttribute('aria-pressed')).toBe('true');
    expect(fit.getAttribute('aria-pressed')).toBe('false');
    expect(replay().style.getPropertyValue('scale')).toBe('2');
    fit.click();
    await tick();
    expect(fit.getAttribute('aria-pressed')).toBe('true');
    expect(replay().style.getPropertyValue('scale')).toBe('');
  });

  it('snaps a drag that ends near the mark to true size, but not a key step', async () => {
    await mount({ toolbar: true, zoom: {} }, { width: 400, height: 300 });
    recordedSize();
    await openZoomPanel();
    const slide = (value: number) => {
      zoomSlider().value = String(value);
      zoomSlider().dispatchEvent(new Event('input', { bubbles: true }));
    };
    zoomSlider().dispatchEvent(new Event('pointerdown'));
    slide(205);
    await tick();
    expect(zoomValue()).toBe('205%');
    slide(208);
    await tick();
    zoomSlider().dispatchEvent(new Event('pointerup'));
    await tick();
    expect(zoomValue()).toBe('True size · 200%');
    expect(zoomSlider().value).toBe('200');
    expect(replay().style.getPropertyValue('scale')).toBe('2');
    slide(201);
    await tick();
    expect(zoomValue()).toBe('201%');
    expect(trueSizeLabel()!.getAttribute('aria-pressed')).toBe('false');
    zoomSlider().dispatchEvent(new Event('pointerdown'));
    slide(260);
    zoomSlider().dispatchEvent(new Event('pointerup'));
    await tick();
    expect(zoomValue()).toBe('260%');
  });

  it('leaves out True size when the host turns it off', async () => {
    await mount(
      { toolbar: true, zoom: { trueSize: false } },
      { width: 400, height: 300 },
    );
    recordedSize();
    await openZoomPanel();
    expect(trueSizeLabel()).toBeNull();
    expect(target.querySelector('.rr-zoom-mark')).toBeNull();
    expect(target.querySelector('.rr-zoom-max')?.textContent).toBe('4×');
  });

  it('applies a True size zoom that a resize brings back above Fit', async () => {
    await mount({ toolbar: true, zoom: {} }, { width: 400, height: 300 });
    recordedSize();
    await openZoomPanel();
    trueSizeLabel()!.click();
    await tick();
    (
      player.getReplayer() as unknown as {
        emitter: { emit(type: string, payload: unknown): void };
      }
    ).emitter.emit('resize', { width: 400, height: 300 });
    await tick();
    expect(target.querySelector('.rr-player__surface')).toBeNull();
    layOutReplay(400, 300);
    player.$set({ width: 200, height: 150 });
    await tick();
    expect(target.querySelector('.rr-player__surface')).not.toBeNull();
    expect(replay().style.getPropertyValue('scale')).toBe('2');
  });

  it('describes the zoom it shows when a lower maximum holds it below true size', async () => {
    await mount({ toolbar: true, zoom: {} }, { width: 400, height: 300 });
    recordedSize();
    await openZoomPanel();
    trueSizeLabel()!.click();
    await tick();
    player.$set({ features: { toolbar: true, zoom: { max: 1.5 } } });
    await tick();
    expect(replay().style.getPropertyValue('scale')).toBe('1.5');
    expect(zoomValue()).toBe('150%');
    expect(zoomSlider().getAttribute('aria-valuetext')).toBe(
      '150% of fitted size',
    );
    player.$set({ features: { toolbar: true, zoom: {} } });
    await tick();
    expect(replay().style.getPropertyValue('scale')).toBe('2');
    expect(zoomValue()).toBe('True size · 200%');
  });

  it('stays at Fit for True size where the fitted replay is already larger', async () => {
    await mount(
      { toolbar: true, zoom: {} },
      { width: 400, height: 300, maxScale: 0 },
    );
    recordedSize();
    await openZoomPanel();
    trueSizeLabel()!.click();
    await tick();
    layOutReplay();
    player.$set({ width: 1600, height: 1200 });
    await tick();
    expect(target.querySelector('.rr-player__surface')).toBeNull();
    expect(zoomValue()).toBe('Fit');
    expect(zoomSlider().value).toBe('100');
  });

  it('lets Escape leave True size while it equals Fit', async () => {
    await mount({ toolbar: true, zoom: {} }, { width: 400, height: 300 });
    recordedSize();
    await openZoomPanel();
    trueSizeLabel()!.click();
    await tick();
    layOutReplay();
    player.$set({ width: 800, height: 600 });
    await tick();
    target.querySelector<HTMLButtonElement>('[aria-label="Zoom"]')!.click();
    await tick();
    expect(target.querySelector('.rr-control-panel')).toBeNull();
    target
      .querySelector('.rr-player')!
      .dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    await tick();
    player.$set({ width: 400, height: 300 });
    await tick();
    expect(target.querySelector('.rr-player__surface')).toBeNull();
  });

  it('leaves out True size when it is beyond the maximum zoom or no larger than Fit', async () => {
    await mount(
      { toolbar: true, zoom: { max: 1.5 } },
      { width: 400, height: 300 },
    );
    recordedSize();
    await openZoomPanel();
    expect(zoomOption('True size')).toBeNull();
    player.$destroy();
    target.remove();

    // A recording that fits at its own size is already at true size.
    await mount({ toolbar: true, zoom: {} }, { width: 800, height: 600 });
    recordedSize();
    await openZoomPanel();
    expect(zoomOption('True size')).toBeNull();
  });
});
