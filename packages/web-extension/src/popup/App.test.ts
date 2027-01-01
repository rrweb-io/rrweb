// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChakraProvider } from '@chakra-ui/react';
import { EventName, LocalDataKey } from '~/types';

const fake = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  sent: [] as unknown[],
  changed: undefined as unknown as (changes: object) => void,
}));

vi.mock('webextension-polyfill', () => ({
  default: {
    storage: {
      local: {
        get: (key: string) => Promise.resolve({ [key]: fake.store[key] }),
        set: () => Promise.resolve(),
        onChanged: {
          addListener: (l: (changes: object) => void) => (fake.changed = l),
          removeListener: () => undefined,
        },
      },
    },
    tabs: { query: () => Promise.resolve([{ id: 7 }]) },
    runtime: {
      getURL: (path: string) => path,
      onMessage: { addListener: () => undefined },
      sendMessage: (message: string) => {
        fake.sent.push(JSON.parse(message));
        return Promise.resolve();
      },
    },
  },
}));

import { App } from './App';

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  fake.store = {};
  fake.sent = [];
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const open = () =>
  act(async () => {
    root.render(createElement(ChakraProvider, null, createElement(App)));
  });

it('names the tab the button was pressed on', async () => {
  await open();
  const record = Array.from(container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('Record offline'),
  );
  await act(async () => record?.click());
  expect(fake.sent).toEqual([
    {
      type: 'event',
      event: EventName.StartButtonClicked,
      detail: { mode: 'offline', tabId: 7 },
    },
  ]);
});

it('shows a failure from while the popup was closed, until a new start', async () => {
  fake.store[LocalDataKey.recorderStatus] = {
    state: 'idle',
    lastError: { name: 'failed', message: 'The recording did not upload.' },
  };
  await open();
  expect(container.textContent).toContain('The recording did not upload.');

  await act(async () =>
    fake.changed({
      [LocalDataKey.recorderStatus]: { newValue: { state: 'starting' } },
    }),
  );
  expect(container.textContent).not.toContain('The recording did not upload.');
});

it('a paused timer shows the time until the pause, not until the popup heard', async () => {
  const startTimestamp = Date.now() - 60_000;
  const running = {
    tabId: 7,
    startTimestamp,
    destination: { name: 'stored-only' },
  };
  fake.store[LocalDataKey.recorderStatus] = { state: 'recording', ...running };
  await open();
  expect(container.textContent).toContain('01:00');
  await act(async () =>
    fake.changed({
      [LocalDataKey.recorderStatus]: {
        newValue: {
          state: 'paused',
          ...running,
          pausedTimestamp: startTimestamp + 50_000,
          lastError: { name: 'none' },
        },
      },
    }),
  );
  expect(container.textContent).toContain('00:50');
});

it('offers no Cloud in Firefox', async () => {
  vi.stubEnv('VITE_TARGET_BROWSER', 'firefox');
  vi.resetModules();
  const { App: FirefoxApp } = await import('./App');
  await act(async () =>
    root.render(createElement(ChakraProvider, null, createElement(FirefoxApp))),
  );
  vi.unstubAllEnvs();
  expect(container.textContent).toContain('Record offline');
  expect(container.textContent).not.toContain('Cloud');
  expect(container.textContent).not.toContain('Connect your rrweb account');
});
