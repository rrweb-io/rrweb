import { expect, it, vi } from 'vitest';
import type { Runtime } from 'webextension-polyfill';
import Channel from './channel';

const fake = vi.hoisted(() => ({
  deliver: undefined as unknown as (message: string, sender: object) => void,
}));

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: {
      onMessage: {
        addListener: (l: (message: string, sender: object) => void) =>
          (fake.deliver = l),
      },
    },
  },
}));

it('a removed handler hears no more events', () => {
  const channel = new Channel();
  const handler = vi.fn((_detail: unknown, _from: Runtime.MessageSender) => 0);
  const remove = channel.on('saved', handler);
  const message = JSON.stringify({ type: 'event', event: 'saved', detail: 1 });
  fake.deliver(message, {});
  expect(handler).toHaveBeenCalledTimes(1);
  remove();
  fake.deliver(message, {});
  expect(handler).toHaveBeenCalledTimes(1);
});
