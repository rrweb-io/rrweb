// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { EventType } from '@rrweb/types';

// Loads the built player, as embedders do.
async function mount(width?: number) {
  const { Player } = await import('rrweb-player');
  const target = document.createElement('div');
  document.body.append(target);
  const player = new Player({
    target,
    props: {
      width,
      autoPlay: false,
      events: [
        {
          type: EventType.Meta,
          timestamp: 1000,
          data: { href: 'https://example.com', width: 800, height: 400 },
        },
        {
          type: EventType.Custom,
          timestamp: 11000,
          data: { tag: 'end', payload: {} },
        },
      ],
    },
  });
  return { player, target };
}

afterEach(() => vi.unstubAllGlobals());

// A page can limit Trusted Types policies to its own.
it('replays on a page that rejects other Trusted Types policies', async () => {
  vi.stubGlobal('trustedTypes', {
    createPolicy(name: string) {
      throw new TypeError(`Policy "${name}" disallowed.`);
    },
  });
  const { player, target } = await mount();

  player.goto(4000, false);

  expect(player.getReplayer().getCurrentTime()).toBe(4000);
  expect(target.querySelector('.rr-controller')).not.toBeNull();
});

it('mounts in browsers without String.prototype.replaceAll', async () => {
  const { replaceAll } = String.prototype;
  Reflect.deleteProperty(String.prototype, 'replaceAll');
  try {
    const { target } = await mount(200);
    const { style } = target.querySelector<HTMLElement>('.rr-player')!;
    expect(style.width).toBe('200px');
    expect(style.getPropertyValue('--rr-timeline-marker-panel-width')).toBe(
      '140px',
    );
  } finally {
    // Not enumerable, like the original.
    Object.defineProperty(String.prototype, 'replaceAll', {
      value: replaceAll,
      writable: true,
      configurable: true,
    });
  }
});
