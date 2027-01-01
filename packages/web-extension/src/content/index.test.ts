// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { MessageName } from '~/types';

const port = vi.hoisted(() => ({
  disconnect: undefined as unknown as () => void,
}));

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: {
      onMessage: { addListener: () => undefined },
      connect: () => ({
        onDisconnect: {
          addListener: (l: () => void) => (port.disconnect = l),
        },
        disconnect: () => undefined,
      }),
    },
  },
}));

it('stops a recording page when the background goes away', async () => {
  const posted = vi.fn();
  window.postMessage = posted;
  const fromPageScript = (message: MessageName) =>
    window.dispatchEvent(
      new MessageEvent('message', { data: { message }, source: window }),
    );
  await import('./index');

  fromPageScript(MessageName.RecordScriptReady);
  expect(posted).not.toHaveBeenCalled();
  port.disconnect();
  expect(posted).toHaveBeenCalledTimes(1);
  expect(posted.mock.calls[0][0]).toEqual({ message: MessageName.StopRecord });
});
