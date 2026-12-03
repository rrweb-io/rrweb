// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { EventType } from '@rrweb/types';

// A page can limit Trusted Types policies to its own.
it('replays on a page that rejects other Trusted Types policies', async () => {
  vi.stubGlobal('trustedTypes', {
    createPolicy(name: string) {
      throw new TypeError(`Policy "${name}" disallowed.`);
    },
  });
  const { Player } = await import('rrweb-player');
  const target = document.createElement('div');
  document.body.append(target);
  const player = new Player({
    target,
    props: {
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

  player.goto(4000, false);

  expect(player.getReplayer().getCurrentTime()).toBe(4000);
  expect(target.querySelector('.rr-controller')).not.toBeNull();
});
