// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath, URL as NodeURL } from 'node:url';
import { pack } from '@rrweb/packer';
import { tick } from 'svelte';
import { retargetClosedRoot } from './closed-root';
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

// The test build does not inject component styles, so style tests add the
// player's own stylesheet from its source.
function addPlayerStyles() {
  const source = readFileSync(
    fileURLToPath(new NodeURL('../src/Player.svelte', import.meta.url)),
    'utf8',
  );
  const sheet = document.createElement('style');
  sheet.textContent = source
    .slice(source.indexOf('<style global>') + 14, source.indexOf('</style>'))
    .replace(/@import[^;]*;/g, '');
  document.head.append(sheet);
  return sheet;
}

function onScreenPlayer() {
  return vi
    .spyOn(
      target.querySelector<HTMLElement>('.rr-player')!,
      'getBoundingClientRect',
    )
    .mockReturnValue(new DOMRect(0, 0, 400, 360));
}

describe('player customization', () => {
  const arrow = (element: Element, key = 'ArrowRight') =>
    element.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    );
  const onScreen = () =>
    vi
      .spyOn(
        target.querySelector<HTMLElement>('.rr-player')!,
        'getBoundingClientRect',
      )
      .mockReturnValue(new DOMRect(0, 0, 400, 360));

  it('adds no jump buttons, shortcuts or click surface unless the host opts in', async () => {
    const player = await mount();
    onScreen();
    player.goto(0, false);

    expect(
      target.querySelector('[aria-label="Forward 10 seconds"]'),
    ).toBeNull();
    expect(target.querySelector('.rr-player__surface')).toBeNull();
    expect(target.querySelector<HTMLElement>('.rr-player')!.tabIndex).toBe(-1);
    expect(arrow(document.body)).toBe(true);
    expect(player.getReplayer().getCurrentTime()).toBe(0);

    player.$set({ features: { jump: {} } });
    await tick();
    expect(
      target.querySelector('[aria-label="Forward 10 seconds"]'),
    ).not.toBeNull();
    expect(arrow(document.body)).toBe(true);
    expect(player.getReplayer().getCurrentTime()).toBe(0);
  });

  it('jumps half the interval with comma and period, leaving typed commas alone', async () => {
    const player = await mount({
      features: { jump: { seconds: 2, keyboard: 'player' } },
    });
    const onJump = vi.fn();
    player.addEventListener('ui-jump', onJump);
    const root = target.querySelector<HTMLElement>('.rr-player')!;
    const input = document.createElement('input');
    root.append(input);

    player.goto(4000, false);
    expect(arrow(root, '.')).toBe(false);
    expect(arrow(root, ',')).toBe(false);
    expect(arrow(root, ',')).toBe(false);
    expect(arrow(input, ',')).toBe(true);

    expect(onJump.mock.calls.flat()).toEqual([
      { fromMs: 4000, toMs: 5000, source: 'keyboard' },
      { fromMs: 5000, toMs: 4000, source: 'keyboard' },
      { fromMs: 4000, toMs: 3000, source: 'keyboard' },
    ]);
    expect(player.getReplayer().getCurrentTime()).toBe(3000);
  });

  it('takes comma and period from the page and on the timeline', async () => {
    const player = await mount({
      features: { jump: { seconds: 2, keyboard: 'page' } },
    });
    onScreen();
    player.goto(4000, false);
    expect(arrow(document.body, '.')).toBe(false);
    expect(player.getReplayer().getCurrentTime()).toBe(5000);
    const slider = target.querySelector<HTMLElement>(
      '[role="slider"].rr-progress__slider',
    )!;
    expect(arrow(slider, ',')).toBe(false);
    expect(player.getReplayer().getCurrentTime()).toBe(4000);
    expect(
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: '.',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    ).toBe(true);
    expect(player.getReplayer().getCurrentTime()).toBe(4000);
  });

  it('describes configured jumps with their source and supports unsubscribing', async () => {
    const player = await mount({
      features: { jump: { seconds: 2, keyboard: 'player' } },
    });
    const onJump = vi.fn();
    const unsubscribe = player.addEventListener('ui-jump', onJump);
    const root = target.querySelector<HTMLElement>('.rr-player')!;

    player.goto(0, false);
    expect(arrow(document.body)).toBe(true);
    expect(arrow(root)).toBe(false);
    click('[aria-label="Forward 2 seconds"]');
    player.$set({ features: { jump: { seconds: 3, keyboard: 'player' } } });
    player.jump('forward');
    await tick();

    expect(onJump.mock.calls.flat()).toEqual([
      { fromMs: 0, toMs: 2000, source: 'keyboard' },
      { fromMs: 2000, toMs: 4000, source: 'button' },
      { fromMs: 4000, toMs: 7000, source: 'api' },
    ]);
    expect(root.tabIndex).toBe(0);
    unsubscribe();
    player.jump('forward');
    expect(player.getReplayer().getCurrentTime()).toBe(10000);
    expect(onJump).toHaveBeenCalledTimes(3);

    let calls = 0;
    let stop = () => {};
    const again = () => {
      calls++;
      if (calls > 5) return;
      stop();
      stop = player.addEventListener('ui-jump', again);
    };
    stop = player.addEventListener('ui-jump', again);
    player.jump('back');
    expect(calls).toBe(1);
    stop();

    player.$set({ features: { jump: { seconds: 1 } } });
    await tick();
    expect(
      target.querySelector('[aria-label="Forward 1 second"]'),
    ).not.toBeNull();

    player.$set({ features: {} });
    await tick();
    expect(target.querySelector('[aria-label="Back 10 seconds"]')).toBeNull();
    player.jump('back');
    expect(player.getReplayer().getCurrentTime()).toBe(0);
  });

  it('jumps back from the end when the playback clock has advanced past it', async () => {
    const player = await mount({ features: { jump: { seconds: 2 } } });
    const onJump = vi.fn();
    player.addEventListener('ui-jump', onJump);
    const currentTime = vi
      .spyOn(player.getReplayer(), 'getCurrentTime')
      .mockReturnValueOnce(10040);
    try {
      player.jump('back');
      expect(onJump).toHaveBeenCalledWith({
        fromMs: 10000,
        toMs: 8000,
        source: 'api',
      });
    } finally {
      currentTime.mockRestore();
    }
  });

  it('does not jump in liveMode played from an offset', async () => {
    const player = await mount({
      liveMode: true,
      features: { jump: { keyboard: 'page' } },
    });
    const onJump = vi.fn();
    player.addEventListener('ui-jump', onJump);
    player.getReplayer().play(5000);
    await tick();
    player.jump('back');
    expect(onJump).not.toHaveBeenCalled();
    expect(
      target.querySelector<HTMLButtonElement>('[aria-label="Back 10 seconds"]')!
        .disabled,
    ).toBe(true);
  });

  it('does not jump during live replay', async () => {
    const player = await mount({ features: { jump: { keyboard: 'page' } } });
    onScreen();
    const replayer = player.getReplayer();
    const onJump = vi.fn();
    player.addEventListener('ui-jump', onJump);
    replayer.startLive();
    await tick();
    player.jump('forward');

    expect(replayer.service.state.matches('live')).toBe(true);
    expect(onJump).not.toHaveBeenCalled();
    expect(
      target.querySelector<HTMLButtonElement>(
        '[aria-label="Forward 10 seconds"]',
      )!.disabled,
    ).toBe(true);
    expect(arrow(document.body)).toBe(true);
  });

  // A positioned pause preserves the stall's play intent.
  it('jumps while stalled and resumes playing from the new position', async () => {
    const player = await mount({ features: { jump: { seconds: 2 } } });
    const replayer = player.getReplayer();
    let loaded = false;
    replayer.addStallController({
      registerEvent() {},
      isStallMarker: () => false,
      stallOnPlay(timeOffset) {
        if (loaded || timeOffset !== 4000) return false;
        replayer.stall(timeOffset);
        return true;
      },
      stallOnPause: () => false,
    });
    player.goto(2000, true);
    replayer.stall();
    await tick();

    click('[aria-label="Forward 2 seconds"]');
    expect(replayer.isStalled()).toBe(true);
    expect(replayer.getCurrentTime()).toBe(4000);

    loaded = true;
    replayer.clearStall();
    expect(replayer.isStalled()).toBe(false);
    expect(replayer.isPlaying()).toBe(true);
    expect(replayer.getCurrentTime()).toBeGreaterThanOrEqual(4000);
    expect(replayer.getCurrentTime()).toBeLessThan(4100);
  });

  it('leaves arrows pressed in another player or a dialog to them', async () => {
    const player = await mount({ features: { jump: { keyboard: 'page' } } });
    onScreen();
    player.goto(0, false);
    const otherTarget = document.createElement('div');
    document.body.append(otherTarget);
    const other = new Player({
      target: otherTarget,
      props: {
        events: recording(),
        autoPlay: false,
        features: { jump: { keyboard: 'player' } },
      },
    });
    try {
      await tick();
      const otherForward = otherTarget.querySelector(
        '[aria-label="Forward 10 seconds"]',
      )!;
      expect(arrow(otherForward)).toBe(false);
      expect(player.getReplayer().getCurrentTime()).toBe(0);
      expect(other.getReplayer().getCurrentTime()).toBe(10000);

      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      const inside = document.createElement('button');
      dialog.append(inside);
      target.querySelector('.rr-player')!.append(dialog);
      expect(arrow(inside)).toBe(true);
      expect(player.getReplayer().getCurrentTime()).toBe(0);
    } finally {
      other.$destroy();
      otherTarget.remove();
    }
  });

  it('ignores hidden modals and keeps arrows in dialogs around web components', async () => {
    const player = await mount({ features: { jump: { keyboard: 'page' } } });
    onScreen();
    player.goto(0, false);
    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.style.display = 'none';
    document.body.append(modal);
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const host = document.createElement('div');
    const button = document.createElement('button');
    host.attachShadow({ mode: 'open' }).append(button);
    dialog.append(host);
    document.body.append(dialog);
    try {
      expect(arrow(document.body)).toBe(false);
      expect(player.getReplayer().getCurrentTime()).toBe(10000);

      button.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'ArrowLeft',
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
      expect(player.getReplayer().getCurrentTime()).toBe(10000);

      modal.style.display = '';
      modal.style.visibility = 'hidden';
      expect(arrow(document.body, 'ArrowLeft')).toBe(false);
      expect(player.getReplayer().getCurrentTime()).toBe(0);
      player.goto(10000, false);

      modal.style.visibility = '';
      modal.style.opacity = '0';
      expect(arrow(document.body, 'ArrowLeft')).toBe(false);
      expect(player.getReplayer().getCurrentTime()).toBe(0);
      player.goto(10000, false);

      modal.style.opacity = '';
      expect(arrow(document.body, 'ArrowLeft')).toBe(true);
      expect(player.getReplayer().getCurrentTime()).toBe(10000);
    } finally {
      modal.remove();
      dialog.remove();
    }
  });

  it('handles shortcuts for a player inside a closed shadow root', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'closed' });
    target = document.createElement('div');
    root.append(target);
    // The controller appears after mount, so its root listener starts then.
    player = new Player({
      target,
      props: {
        events: recording(),
        autoPlay: false,
        skipInactive: false,
        showController: false,
        features: { jump: { keyboard: 'page' } },
      },
    });
    await tick();
    player.$set({ showController: true });
    await tick();
    onScreen();
    player.goto(0, false);
    try {
      // Browsers hide a closed root's elements from listeners outside it;
      // happy-dom does not, so listeners outside the root see the retargeted
      // path here.
      const press = (element: Element) => {
        const event = new KeyboardEvent('keydown', {
          key: 'ArrowRight',
          bubbles: true,
          cancelable: true,
          composed: true,
        });
        retargetClosedRoot(event, host);
        element.dispatchEvent(event);
      };
      const input = document.createElement('input');
      root.append(input);
      press(input);
      expect(player.getReplayer().getCurrentTime()).toBe(0);
      press(root.querySelector('.rr-player')!);
      expect(player.getReplayer().getCurrentTime()).toBe(10000);
    } finally {
      player.$destroy();
      host.remove();
    }
  });

  it.each([
    ['shown', {}],
    ['hidden', { showController: false, clickToPlay: true }],
  ])(
    'leaves keys pressed in a player inside a closed shadow root to that player, with its controls %s',
    async (_, innerProps) => {
      const pagePlayer = await mount({
        features: { jump: { keyboard: 'page' } },
      });
      onScreen();
      pagePlayer.goto(0, false);
      const host = document.createElement('div');
      document.body.append(host);
      const root = host.attachShadow({ mode: 'closed' });
      const innerTarget = document.createElement('div');
      root.append(innerTarget);
      const inner = new Player({
        target: innerTarget,
        props: { events: recording(), autoPlay: false, ...innerProps },
      });
      await tick();
      try {
        const event = new KeyboardEvent('keydown', {
          key: 'ArrowRight',
          bubbles: true,
          cancelable: true,
          composed: true,
        });
        retargetClosedRoot(event, host);
        root.querySelector('.rr-player')!.dispatchEvent(event);
        expect(pagePlayer.getReplayer().getCurrentTime()).toBe(0);
        expect(arrow(document.body)).toBe(false);
        expect(pagePlayer.getReplayer().getCurrentTime()).toBe(10000);
      } finally {
        inner.$destroy();
        host.remove();
      }
    },
  );

  it('leaves keys pressed in a player nested in a closed root to that player', async () => {
    const outerHost = document.createElement('div');
    document.body.append(outerHost);
    const outerRoot = outerHost.attachShadow({ mode: 'open' });
    const outerTarget = document.createElement('div');
    outerRoot.append(outerTarget);
    const outer = new Player({
      target: outerTarget,
      props: {
        events: recording(),
        autoPlay: false,
        skipInactive: false,
        features: { jump: { keyboard: 'player' } },
      },
    });
    await tick();
    const outerPlayer = outerRoot.querySelector('.rr-player')!;
    const innerHost = document.createElement('div');
    outerPlayer.append(innerHost);
    const innerRoot = innerHost.attachShadow({ mode: 'closed' });
    const innerTarget = document.createElement('div');
    innerRoot.append(innerTarget);
    const inner = new Player({
      target: innerTarget,
      props: { events: recording(), autoPlay: false },
    });
    await tick();
    outer.goto(0, false);
    const press = (element: Element) => {
      const event = new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        bubbles: true,
        cancelable: true,
        composed: true,
      });
      const path = event.composedPath.bind(event);
      let routed = false;
      event.composedPath = () => {
        if (!routed) {
          routed = true;
          return path();
        }
        if (event.currentTarget === innerRoot) return path();
        return path().filter(
          (node) =>
            node !== innerRoot &&
            !(node instanceof Node && node.getRootNode() === innerRoot),
        );
      };
      element.dispatchEvent(event);
    };
    try {
      press(innerRoot.querySelector('.rr-player')!);
      expect(outer.getReplayer().getCurrentTime()).toBe(0);
      const input = document.createElement('input');
      innerRoot.append(input);
      press(input);
      expect(outer.getReplayer().getCurrentTime()).toBe(0);
      press(outerPlayer);
      expect(outer.getReplayer().getCurrentTime()).toBe(10000);
    } finally {
      inner.$destroy();
      outer.$destroy();
      outerHost.remove();
    }
  });

  it('leaves keys alone for a control focused inside a closed shadow root with no player', async () => {
    const player = await mount({ features: { jump: { keyboard: 'page' } } });
    onScreen();
    player.goto(0, false);
    const host = document.createElement('div');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'closed' });
    const button = document.createElement('button');
    root.append(button);
    // Outside a closed root, the host shows as focused. happy-dom does not
    // hide the key's path, so the test hides the button by hand.
    button.focus();
    const press = (key: string) => {
      const event = new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
        composed: true,
      });
      const path = event.composedPath.bind(event);
      let routed = false;
      event.composedPath = () => {
        if (!routed) {
          routed = true;
          return path();
        }
        return [
          host,
          document.body,
          document.documentElement,
          document,
          window,
        ];
      };
      return button.dispatchEvent(event);
    };
    try {
      expect(press(' ')).toBe(true);
      expect(player.getReplayer().service.state.value).toBe('paused');
      expect(press('ArrowRight')).toBe(true);
      expect(player.getReplayer().getCurrentTime()).toBe(0);
    } finally {
      button.blur();
      host.remove();
    }
    expect(arrow(document.body)).toBe(false);
    expect(player.getReplayer().getCurrentTime()).toBe(10000);
  });

  it('leaves keys alone for an input in the closed root of a tabbable custom element', async () => {
    const player = await mount({ features: { jump: { keyboard: 'page' } } });
    onScreen();
    player.goto(0, false);
    const host = document.createElement('x-editor');
    host.setAttribute('tabindex', '0');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'closed' });
    const input = document.createElement('input');
    root.append(input);
    input.focus();
    const event = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
      composed: true,
    });
    const path = event.composedPath.bind(event);
    let routed = false;
    event.composedPath = () => {
      if (!routed) {
        routed = true;
        return path();
      }
      return [host, document.body, document.documentElement, document, window];
    };
    try {
      expect(input.dispatchEvent(event)).toBe(true);
      expect(player.getReplayer().getCurrentTime()).toBe(0);
    } finally {
      input.blur();
      host.remove();
    }
  });

  it("closes marker panels on Escape from an input in another player's shadow root", async () => {
    await mount();
    const panelTarget = target;
    target
      .querySelector('.rr-custom-event')
      ?.dispatchEvent(new Event('mouseenter'));
    await tick();
    expect(panelTarget.querySelector('[role="dialog"]')).not.toBeNull();
    const host = document.createElement('div');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'open' });
    const inner = document.createElement('div');
    root.append(inner);
    const other = new Player({
      target: inner,
      props: { events: recording(), autoPlay: false, skipInactive: false },
    });
    await tick();
    const input = document.createElement('input');
    root.append(input);
    try {
      input.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          composed: true,
        }),
      );
      await tick();
      expect(panelTarget.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      other.$destroy();
      host.remove();
    }
  });

  it('leaves keys alone for a closed-root control nested in an open app root', async () => {
    const appHost = document.createElement('div');
    document.body.append(appHost);
    const appRoot = appHost.attachShadow({ mode: 'open' });
    const playerTarget = document.createElement('div');
    appRoot.append(playerTarget);
    const app = new Player({
      target: playerTarget,
      props: {
        events: recording(),
        autoPlay: false,
        skipInactive: false,
        features: { jump: { keyboard: 'page' } },
      },
    });
    await tick();
    vi.spyOn(
      appRoot.querySelector<HTMLElement>('.rr-player')!,
      'getBoundingClientRect',
    ).mockReturnValue(new DOMRect(0, 0, 400, 360));
    app.goto(0, false);
    const componentHost = document.createElement('div');
    appRoot.append(componentHost);
    const componentRoot = componentHost.attachShadow({ mode: 'closed' });
    const button = document.createElement('button');
    componentRoot.append(button);
    button.focus();
    // Browsers report the component host as the app root's focused element;
    // happy-dom leaves it undefined in nested roots, so the test sets it.
    Object.defineProperty(appRoot, 'activeElement', {
      configurable: true,
      get: () => (componentRoot.activeElement ? componentHost : null),
    });
    const press = (key: string) => {
      const event = new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
        composed: true,
      });
      const path = event.composedPath.bind(event);
      let routed = false;
      event.composedPath = () => {
        if (!routed) {
          routed = true;
          return path();
        }
        return path().filter(
          (node) =>
            node !== componentRoot &&
            !(node instanceof Node && node.getRootNode() === componentRoot),
        );
      };
      return button.dispatchEvent(event);
    };
    try {
      expect(press(' ')).toBe(true);
      expect(app.getReplayer().service.state.value).toBe('paused');
      expect(press('ArrowRight')).toBe(true);
      expect(app.getReplayer().getCurrentTime()).toBe(0);
      button.blur();
      expect(
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'ArrowRight',
            bubbles: true,
            cancelable: true,
          }),
        ),
      ).toBe(false);
      expect(app.getReplayer().getCurrentTime()).toBe(10000);
    } finally {
      app.$destroy();
      appHost.remove();
    }
  });

  it('gives keys pressed in a nested player to that player only', async () => {
    const outer = await mount({ features: { jump: { keyboard: 'player' } } });
    onScreen();
    outer.goto(0, false);
    const innerTarget = document.createElement('div');
    target.querySelector('.rr-player')!.append(innerTarget);
    const inner = new Player({
      target: innerTarget,
      props: {
        events: recording(),
        autoPlay: false,
        skipInactive: false,
        features: { jump: { keyboard: 'player' } },
      },
    });
    try {
      await tick();
      inner.goto(0, false);
      const innerPlayer = innerTarget.querySelector('.rr-player')!;
      expect(arrow(innerPlayer)).toBe(false);
      expect(inner.getReplayer().getCurrentTime()).toBe(10000);
      expect(outer.getReplayer().getCurrentTime()).toBe(0);
    } finally {
      inner.$destroy();
    }
  });

  it('leaves page arrows alone while an ancestor hides the player', async () => {
    const player = await mount({ features: { jump: { keyboard: 'page' } } });
    onScreen();
    player.goto(0, false);
    target.style.opacity = '0';
    expect(arrow(document.body)).toBe(true);
    expect(player.getReplayer().getCurrentTime()).toBe(0);
    target.style.opacity = '';
    expect(arrow(document.body)).toBe(false);
    expect(player.getReplayer().getCurrentTime()).toBe(10000);
  });

  it('takes page arrows only while a single page-shortcut player is visible', async () => {
    const player = await mount({ features: { jump: { keyboard: 'page' } } });
    onScreen();
    player.goto(0, false);
    const otherTarget = document.createElement('div');
    document.body.append(otherTarget);
    const other = new Player({
      target: otherTarget,
      props: {
        events: recording(),
        autoPlay: false,
        features: { jump: { keyboard: 'page' } },
      },
    });
    await tick();
    vi.spyOn(
      otherTarget.querySelector<HTMLElement>('.rr-player')!,
      'getBoundingClientRect',
    ).mockReturnValue(new DOMRect(0, 400, 400, 360));
    other.goto(0, false);
    expect(arrow(document.body)).toBe(true);
    expect(player.getReplayer().getCurrentTime()).toBe(0);
    expect(other.getReplayer().getCurrentTime()).toBe(0);

    other.$set({ showController: false });
    await tick();
    expect(arrow(document.body)).toBe(false);
    expect(player.getReplayer().getCurrentTime()).toBe(10000);
    player.goto(0, false);
    other.$set({ showController: true });
    await tick();
    expect(arrow(document.body)).toBe(true);
    expect(player.getReplayer().getCurrentTime()).toBe(0);

    other.$destroy();
    otherTarget.remove();
    expect(arrow(document.body)).toBe(false);
    expect(player.getReplayer().getCurrentTime()).toBe(10000);
  });

  it('restarts a finished replay on Play after a forward jump at the end', async () => {
    const player = await mount({ features: { jump: {} } });
    const replayer = player.getReplayer();
    player.goto(10000, false);
    (
      replayer as unknown as { emitter: { emit(type: string): void } }
    ).emitter.emit('finish');
    await tick();
    player.jump('forward');
    player.play();
    expect(replayer.getCurrentTime()).toBeLessThan(1000);
  });

  it.each(['toolbar', 'combobox', 'treegrid'])(
    'leaves arrows to a %s',
    async (role) => {
      const player = await mount({ features: { jump: { keyboard: 'page' } } });
      onScreen();
      player.goto(0, false);
      const widget = document.createElement('div');
      widget.setAttribute('role', role);
      const item = document.createElement('button');
      widget.append(item);
      document.body.append(widget);
      try {
        expect(arrow(item)).toBe(true);
        expect(player.getReplayer().getCurrentTime()).toBe(0);
      } finally {
        widget.remove();
      }
    },
  );

  it('leaves arrows to alert dialogs', async () => {
    const player = await mount({ features: { jump: { keyboard: 'page' } } });
    onScreen();
    player.goto(0, false);
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'alertdialog');
    const confirm = document.createElement('button');
    dialog.append(confirm);
    document.body.append(dialog);
    try {
      expect(arrow(confirm)).toBe(true);
      expect(player.getReplayer().getCurrentTime()).toBe(0);
    } finally {
      dialog.remove();
    }
  });

  it('jumps within events appended in the same frame', async () => {
    const player = await mount({ features: { jump: {} } });
    player.goto(8000, false);
    player.addEvent({
      type: EventType.Custom,
      timestamp: start + 30000,
      data: { tag: 'late', payload: {} },
    });
    player.jump('forward');
    expect(player.getReplayer().getCurrentTime()).toBe(18000);
  });

  it('takes arrows from controls inside the player and, on the page, from other buttons', async () => {
    const player = await mount({ features: { jump: { keyboard: 'player' } } });
    const back = target.querySelector('[aria-label="Back 10 seconds"]')!;
    player.goto(5000, false);
    expect(arrow(back)).toBe(false);
    expect(player.getReplayer().getCurrentTime()).toBe(10000);
    const outside = document.createElement('button');
    target.append(outside);
    expect(arrow(outside, 'ArrowLeft')).toBe(true);
    expect(player.getReplayer().getCurrentTime()).toBe(10000);

    player.$set({ features: { jump: { keyboard: 'page' } } });
    await tick();
    onScreen();
    expect(arrow(outside, 'ArrowLeft')).toBe(false);
    expect(player.getReplayer().getCurrentTime()).toBe(0);
  });
});

describe('player transport', () => {
  it('jumps without player focus and leaves inputs and the timeline in control', async () => {
    const player = await mount({ features: { jump: { keyboard: 'page' } } });
    const playerElement = target.querySelector<HTMLElement>('.rr-player')!;
    vi.spyOn(playerElement, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 400, 360),
    );
    const arrow = (el: Element, key: string) =>
      el.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
      );
    arrow(document.body, 'ArrowRight');
    expect(player.getReplayer().getCurrentTime()).toBe(10000);
    expect(player.getReplayer().service.state.value).toBe('paused');
    const input = document.createElement('input');
    target.append(input);
    arrow(input, 'ArrowLeft');
    expect(player.getReplayer().getCurrentTime()).toBe(10000);
    arrow(target.querySelector('[role="slider"]')!, 'ArrowLeft');
    expect(player.getReplayer().getCurrentTime()).toBe(5000);
    click('[aria-label="Back 10 seconds"]');
    expect(player.getReplayer().getCurrentTime()).toBe(0);
    click('[aria-label="Forward 10 seconds"]');
    expect(player.getReplayer().getCurrentTime()).toBe(10000);
  });

  it('plays and pauses on Space in the player and timeline, leaving buttons their own Space', async () => {
    const press = (el: Element, repeat = false) =>
      el.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: ' ',
          bubbles: true,
          cancelable: true,
          repeat,
        }),
      );
    const state = () => player.getReplayer().service.state.value;

    let player = await mount({ features: { jump: {} } });
    expect(press(target.querySelector('.rr-player')!)).toBe(true);
    expect(state()).toBe('paused');
    player.$destroy();
    target.remove();

    player = await mount({ features: { jump: { keyboard: 'player' } } });
    const root = target.querySelector('.rr-player')!;
    expect(press(root)).toBe(false);
    expect(state()).toBe('playing');
    press(root, true);
    expect(state()).toBe('playing');
    press(root);
    expect(state()).toBe('paused');
    expect(press(target.querySelector('button')!)).toBe(true);
    expect(state()).toBe('paused');
    const slider = target.querySelector('[aria-label="Playback position"]')!;
    expect(press(slider)).toBe(false);
    expect(state()).toBe('playing');
    expect(press(slider)).toBe(false);
    expect(state()).toBe('paused');
    expect(press(document.body)).toBe(true);
    expect(state()).toBe('paused');
  });

  it('plays and pauses on Space anywhere on the page in page scope', async () => {
    const player = await mount({ features: { jump: { keyboard: 'page' } } });
    vi.spyOn(
      target.querySelector<HTMLElement>('.rr-player')!,
      'getBoundingClientRect',
    ).mockReturnValue(new DOMRect(0, 0, 400, 360));
    const press = (el: Element) =>
      el.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: ' ',
          bubbles: true,
          cancelable: true,
        }),
      );
    expect(press(document.body)).toBe(false);
    expect(player.getReplayer().service.state.value).toBe('playing');
    const button = document.createElement('button');
    document.body.append(button);
    try {
      expect(press(button)).toBe(true);
      expect(player.getReplayer().service.state.value).toBe('playing');
    } finally {
      button.remove();
    }
  });

  it('leaves page arrows available while the player is hidden or the page is editable', async () => {
    const player = await mount({ features: { jump: { keyboard: 'page' } } });
    const playerElement = target.querySelector<HTMLElement>('.rr-player')!;
    vi.spyOn(playerElement, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 400, 360),
    );
    const forward = () =>
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'ArrowRight',
          bubbles: true,
          cancelable: true,
        }),
      );

    playerElement.style.visibility = 'hidden';
    expect(forward()).toBe(true);
    expect(player.getReplayer().getCurrentTime()).toBeLessThan(10000);

    playerElement.style.visibility = 'visible';
    document.designMode = 'on';
    try {
      expect(forward()).toBe(true);
      expect(player.getReplayer().getCurrentTime()).toBeLessThan(10000);
    } finally {
      document.designMode = 'off';
    }
  });

  it('keeps jumping available while skipping inactivity', async () => {
    vi.useFakeTimers({
      toFake: [
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'performance',
        'setTimeout',
        'clearTimeout',
      ],
    });
    const player = await mount({
      skipInactive: true,
      features: { jump: { seconds: 2, keyboard: 'player' } },
    });
    const replayer = player.getReplayer();
    const next = target.querySelector<HTMLButtonElement>(
      '[aria-label="Forward 2 seconds"]',
    )!;
    player.goto(0, true);
    replayer.speedService.send({
      type: 'FAST_FORWARD',
      payload: { speed: 10 },
    });
    await tick();

    expect(next.disabled).toBe(false);
    next.click();
    expect(replayer.getCurrentTime()).toBe(2000);
    expect(replayer.service.state.value).toBe('playing');
    vi.advanceTimersByTime(100);
    expect(replayer.getCurrentTime()).toBeGreaterThan(2000);
  });

  it('keeps the overlay usable without a controller when enabled', async () => {
    let player = await mount();
    expect(target.querySelector('.rr-player__play-overlay')).toBeNull();
    player.$destroy();
    target.remove();

    player = await mount({ showPlayOverlay: true, showController: false });
    const button = () =>
      target.querySelector<HTMLButtonElement>(
        '.rr-player__play-overlay button[aria-label="Play"]',
      );
    expect(button()).not.toBeNull();
    button()!.click();
    await tick();
    expect(player.getReplayer().service.state.value).toBe('playing');
    expect(button()).toBeNull();
    player.pause();
    await tick();
    expect(button()).not.toBeNull();

    player.pause();
    await tick();
    button()!.focus();
    button()!.click();
    await tick();
    const pause = target.querySelector<HTMLButtonElement>(
      '.rr-player__play-overlay [aria-label="Pause"]',
    );
    expect(pause).not.toBeNull();
    expect(document.activeElement).toBe(pause);
    pause!.click();
    expect(player.getReplayer().service.state.value).toBe('paused');
    player.pause();
    await tick();
    expect(button()).not.toBeNull();
    player.getReplayer().startLive();
    await tick();
    expect(player.getReplayer().service.state.value).toBe('live');
    expect(button()).toBeNull();

    player.$destroy();
    target.remove();
    player = await mount({ showController: false });
    player.play();
    player.$set({ showPlayOverlay: true });
    await tick();
    expect(button()).toBeNull();
  });

  it('offers click-to-play without the controller', async () => {
    const player = await mount({
      showController: false,
      clickToPlay: true,
    });
    const surface = target.querySelector<HTMLButtonElement>(
      '.rr-player__surface',
    )!;
    expect(surface.getAttribute('aria-label')).toBe('Play replay');
    surface.click();
    await tick();
    expect(player.getReplayer().service.state.value).toBe('playing');
    expect(surface.getAttribute('aria-label')).toBe('Pause replay');
  });

  it('toggles on a surface click and ignores a drag that leaves the surface', async () => {
    const player = await mount({ clickToPlay: true });
    const surface = target.querySelector<HTMLButtonElement>(
      '.rr-player__surface',
    )!;
    const state = () => player.getReplayer().service.state.value;
    const pointer = (type: string, x: number, pointerId = 1) =>
      surface.dispatchEvent(
        new PointerEvent(type, {
          button: 0,
          clientX: x,
          isPrimary: true,
          pointerId,
        }),
      );
    const mouseClick = () =>
      surface.dispatchEvent(new MouseEvent('click', { detail: 1 }));

    pointer('pointerdown', 1);
    pointer('pointerleave', -1);
    pointer('pointerup', 1);
    mouseClick();
    expect(state()).toBe('paused');

    pointer('pointerdown', 1);
    pointer('pointermove', 20);
    pointer('pointerup', 20);
    mouseClick();
    expect(state()).toBe('paused');
    pointer('pointerdown', 1);
    pointer('pointerup', 30);
    mouseClick();
    expect(state()).toBe('paused');

    pointer('pointerdown', 1);
    pointer('pointercancel', 1, 2);
    pointer('pointerup', 1);
    mouseClick();
    expect(state()).toBe('playing');

    surface.click();
    expect(state()).toBe('paused');
  });

  it('stops jumping as soon as liveMode is set, without a state change', async () => {
    const player = await mount({ features: { jump: { keyboard: 'page' } } });
    onScreenPlayer();
    const onJump = vi.fn();
    player.addEventListener('ui-jump', onJump);
    player.goto(0, false);
    player.getReplayer().setConfig({ liveMode: true });

    expect(
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'ArrowRight',
          bubbles: true,
          cancelable: true,
        }),
      ),
    ).toBe(true);
    player.jump('forward');
    expect(onJump).not.toHaveBeenCalled();
    expect(player.getReplayer().getCurrentTime()).toBe(0);
  });

  it('offers no pause on the click surface during live replay', async () => {
    const player = await mount({ clickToPlay: true });
    const surface = target.querySelector<HTMLButtonElement>(
      '.rr-player__surface',
    )!;
    player.getReplayer().startLive();
    await tick();

    expect(surface.getAttribute('aria-label')).toBe('Live replay');
    expect(surface.disabled).toBe(true);
    surface.click();
    expect(player.getReplayer().service.state.matches('live')).toBe(true);
  });

  it('suppresses only the click a drag ends in', async () => {
    const player = await mount({ clickToPlay: true });
    const surface = target.querySelector<HTMLButtonElement>(
      '.rr-player__surface',
    )!;
    const state = () => player.getReplayer().service.state.value;
    const pointer = (type: string, x: number) =>
      surface.dispatchEvent(
        new PointerEvent(type, {
          button: 0,
          clientX: x,
          isPrimary: true,
          pointerId: 1,
        }),
      );
    const mouseClick = () =>
      surface.dispatchEvent(new MouseEvent('click', { detail: 1 }));

    pointer('pointerdown', 1);
    pointer('pointermove', 20);
    pointer('pointerup', 20);
    mouseClick();
    expect(state()).toBe('paused');
    mouseClick();
    expect(state()).toBe('playing');
  });

  it('takes page keys while a focusable custom element with an open root has focus', async () => {
    const player = await mount({ features: { jump: { keyboard: 'page' } } });
    onScreenPlayer();
    player.goto(0, false);
    const card = document.createElement('x-card');
    card.setAttribute('tabindex', '0');
    card.attachShadow({ mode: 'open' });
    document.body.append(card);
    card.focus();
    try {
      expect(
        card.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'ArrowRight',
            bubbles: true,
            cancelable: true,
            composed: true,
          }),
        ),
      ).toBe(false);
      expect(player.getReplayer().getCurrentTime()).toBe(10000);
    } finally {
      card.remove();
    }
  });

  it('listens on a closed root the player moves into after mounting', async () => {
    const player = await mount({ features: { jump: { keyboard: 'player' } } });
    player.goto(0, false);
    const host = document.createElement('div');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'closed' });
    // happy-dom keeps a stale root for descendants of a moved node, so the
    // focusable player root itself moves and takes the key.
    const playerRoot = target.querySelector<HTMLElement>('.rr-player')!;
    root.append(playerRoot);
    playerRoot.focus();
    const event = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
      composed: true,
    });
    retargetClosedRoot(event, host);
    try {
      playerRoot.dispatchEvent(event);
      expect(player.getReplayer().getCurrentTime()).toBe(10000);
    } finally {
      playerRoot.blur();
      host.remove();
    }
  });

  it('clears every feature when the host sets features to undefined', async () => {
    const player = await mount({
      features: { jump: { keyboard: 'player' } },
    });
    expect(
      target.querySelector('[aria-label="Forward 10 seconds"]'),
    ).not.toBeNull();
    player.$set({ features: undefined });
    await tick();
    expect(
      target.querySelector('[aria-label="Forward 10 seconds"]'),
    ).toBeNull();
    expect(target.querySelector<HTMLElement>('.rr-player')!.tabIndex).toBe(-1);
  });

  it('leaves keys alone for an input in the closed root of a tabbable div', async () => {
    const player = await mount({ features: { jump: { keyboard: 'page' } } });
    onScreenPlayer();
    player.goto(0, false);
    const host = document.createElement('div');
    host.setAttribute('tabindex', '0');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'closed' });
    const input = document.createElement('input');
    root.append(input);
    input.focus();
    const event = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
      composed: true,
    });
    const path = event.composedPath.bind(event);
    let routed = false;
    event.composedPath = () => {
      if (!routed) {
        routed = true;
        return path();
      }
      return [host, document.body, document.documentElement, document, window];
    };
    try {
      expect(input.dispatchEvent(event)).toBe(true);
      expect(player.getReplayer().getCurrentTime()).toBe(0);
    } finally {
      input.blur();
      host.remove();
    }
  });

  it('takes the first arrow after moving into a closed root that has focus', async () => {
    const player = await mount({ features: { jump: { keyboard: 'page' } } });
    onScreenPlayer();
    player.goto(0, false);
    const host = document.createElement('div');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'closed' });
    const button = document.createElement('button');
    root.append(button);
    button.focus();
    root.append(target.querySelector('.rr-player')!);
    const event = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
      composed: true,
    });
    retargetClosedRoot(event, host);
    try {
      button.dispatchEvent(event);
      expect(player.getReplayer().getCurrentTime()).toBe(10000);
    } finally {
      button.blur();
      host.remove();
    }
  });

  it('disables the jump buttons once a playing replay switches to liveMode', async () => {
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
    const player = await mount({ features: { jump: {} }, skipInactive: true });
    const back = () =>
      target.querySelector<HTMLButtonElement>(
        '[aria-label="Back 10 seconds"]',
      )!;
    player.play();
    // Past the casts at the start, no event plays until 2 s.
    await vi.advanceTimersByTimeAsync(500);
    await tick();
    expect(back().disabled).toBe(false);
    player.getReplayer().setConfig({ liveMode: true });
    await vi.advanceTimersByTimeAsync(50);
    await tick();
    expect(back().disabled).toBe(true);
  });

  it.each([true, false])(
    'lets clicks pass through the caption only with click-to-play (%s)',
    async (clickToPlay) => {
      const sheet = addPlayerStyles();
      try {
        const player = await mount({ clickToPlay });
        player.goto(2000, false);
        await tick();
        const caption = target.querySelector('.rr-player__caption')!;
        const style = getComputedStyle(caption);
        expect(style.pointerEvents === 'none').toBe(clickToPlay);
        expect(style.userSelect === 'none').toBe(clickToPlay);
      } finally {
        sheet.remove();
      }
    },
  );

  it('keeps the play button above the caption', async () => {
    const sheet = addPlayerStyles();
    try {
      const player = await mount({ showPlayOverlay: true });
      player.goto(2000, false);
      await tick();
      const overlay = target.querySelector('.rr-player__play-overlay')!;
      const caption = target.querySelector('.rr-player__caption')!;
      expect(
        overlay.compareDocumentPosition(caption) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(getComputedStyle(caption).zIndex).toMatch(/^(auto|)$/);
      expect(Number(getComputedStyle(overlay).zIndex)).toBeGreaterThan(0);
    } finally {
      sheet.remove();
    }
  });

  it('follows liveMode set while paused in the jump buttons', async () => {
    const player = await mount({ features: { jump: {} }, skipInactive: true });
    const back = () =>
      target.querySelector<HTMLButtonElement>(
        '[aria-label="Back 10 seconds"]',
      )!;
    player.getReplayer().setConfig({ liveMode: true });
    await tick();
    expect(back().disabled).toBe(true);
    player.getReplayer().setConfig({ liveMode: false });
    await tick();
    expect(back().disabled).toBe(false);
  });

  it('routes a key event again when the page dispatches it again', async () => {
    const player = await mount({ features: { jump: { keyboard: 'page' } } });
    onScreenPlayer();
    player.goto(0, false);
    const input = document.createElement('input');
    document.body.append(input);
    const event = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    });
    try {
      input.dispatchEvent(event);
      expect(player.getReplayer().getCurrentTime()).toBe(0);
      document.body.dispatchEvent(event);
      expect(player.getReplayer().getCurrentTime()).toBe(10000);
    } finally {
      input.remove();
    }
  });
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
});

it('preserves the return value of existing progress subscriptions', async () => {
  const player = await mount();
  expect(
    player.addEventListener('ui-update-progress', () => {}),
  ).toBeUndefined();
});

describe('player fullscreen', () => {
  let fullscreenElement: Element | null;
  const exitFullscreen = vi.fn(() => Promise.resolve());

  beforeEach(() => {
    fullscreenElement = null;
    exitFullscreen.mockClear();
    Object.defineProperties(document, {
      fullscreen: { configurable: true, get: () => fullscreenElement !== null },
      fullscreenElement: { configurable: true, get: () => fullscreenElement },
      exitFullscreen: { configurable: true, value: exitFullscreen },
    });
  });

  afterEach(() => {
    for (const property of [
      'fullscreen',
      'fullscreenElement',
      'exitFullscreen',
    ]) {
      Reflect.deleteProperty(document, property);
    }
  });

  it('fits fullscreen around the controls and restores the latest embedded size', async () => {
    const player = await mount({ width: 640, height: 360, maxScale: 0 });
    const root = target.querySelector<HTMLElement>('.rr-player')!;
    const viewport = root.querySelector<HTMLElement>('.rr-player__viewport')!;
    Object.defineProperties(root, {
      clientWidth: { value: 1200 },
      clientHeight: { value: 800 },
    });
    // The recording is 800 by 400; the replay scales to fit the viewport.
    const { iframe, wrapper } = player.getReplayer();
    Object.defineProperties(iframe, {
      offsetWidth: { value: 800 },
      offsetHeight: { value: 400 },
    });

    fullscreenElement = root;
    document.dispatchEvent(new Event('fullscreenchange'));
    await tick();
    expect([viewport.style.width, viewport.style.height]).toEqual([
      '1200px',
      '720px',
    ]);
    expect(wrapper.style.transform).toContain('scale(1.5)');

    player.$set({ width: 500, height: 280, showController: false });
    await tick();
    expect([viewport.style.width, viewport.style.height]).toEqual([
      '1200px',
      '800px',
    ]);

    fullscreenElement = null;
    document.dispatchEvent(new Event('fullscreenchange'));
    await tick();
    expect([viewport.style.width, viewport.style.height]).toEqual([
      '500px',
      '280px',
    ]);
    expect(wrapper.style.transform).toContain('scale(0.625)');
  });

  it('keeps the replay scale while a hidden player is resized', async () => {
    const player = await mount();
    const { wrapper } = player.getReplayer();
    // A hidden frame reports zero for both dimensions.
    wrapper.style.transform = 'scale(0.8) translate(-50%, -50%)';
    player.$set({ width: 700, height: 400 });
    await tick();
    expect(wrapper.style.transform).toContain('scale(0.8)');
  });

  it('applies a resize made while hidden once the frame measures', async () => {
    const observers: ResizeObserverCallback[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          observers.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
    try {
      const player = await mount({ width: 640, height: 360, maxScale: 0 });
      const { iframe, wrapper } = player.getReplayer();
      wrapper.style.transform = 'scale(0.8) translate(-50%, -50%)';
      player.$set({ width: 400, height: 400 });
      await tick();
      expect(wrapper.style.transform).toContain('scale(0.8)');

      Object.defineProperties(iframe, {
        offsetWidth: { value: 800 },
        offsetHeight: { value: 400 },
      });
      observers.forEach((callback) => callback([], {} as ResizeObserver));
      expect(wrapper.style.transform).toContain('scale(0.5)');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('only exits fullscreen when this player owns it', async () => {
    const player = await mount();
    const root = target.querySelector<HTMLElement>('.rr-player')!;
    const requestFullscreen = vi.fn(() => Promise.resolve());
    Object.defineProperty(root, 'requestFullscreen', {
      value: requestFullscreen,
    });

    fullscreenElement = target;
    player.toggleFullscreen();
    expect(requestFullscreen).toHaveBeenCalledOnce();
    expect(exitFullscreen).not.toHaveBeenCalled();

    fullscreenElement = root;
    player.toggleFullscreen();
    expect(exitFullscreen).toHaveBeenCalledOnce();
  });
});
