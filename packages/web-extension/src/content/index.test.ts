// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { MessageName, ServiceName } from '~/types';

const port = vi.hoisted(() => ({
  disconnect: undefined as unknown as () => void,
  /** A message from the background, answered as the browser does. */
  request: undefined as unknown as (message: string) => Promise<unknown>,
}));

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: {
      onMessage: {
        addListener: (l: (message: string) => Promise<unknown>) =>
          (port.request = l),
      },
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

it('confirms only the latest start, never with the answer to an earlier one', async () => {
  const start = (token: string) =>
    port.request(
      JSON.stringify({
        type: 'service',
        service: ServiceName.StartRecord,
        params: { config: {}, token },
      }),
    );
  const fromPage = (data: object) =>
    window.dispatchEvent(new MessageEvent('message', { data, source: window }));
  const started = (token: string) =>
    fromPage({ message: MessageName.RecordStarted, token, startTimestamp: 1 });
  await import('./index');
  fromPage({ message: MessageName.RecordScriptReady });

  void start('first');
  const answered = vi.fn();
  void start('second').then(answered);
  await new Promise((r) => setTimeout(r));
  started('first');
  await new Promise((r) => setTimeout(r));
  expect(answered).not.toHaveBeenCalled();
  started('second');
  await vi.waitFor(() => expect(answered).toHaveBeenCalledOnce());
});
