// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChakraProvider } from '@chakra-ui/react';
import { EventName, LocalDataKey } from '~/types';

const fake = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  get: undefined as unknown as (key: string) => Promise<object>,
  sent: [] as unknown[],
  listeners: new Set<(changes: object) => void>(),
}));

vi.mock('webextension-polyfill', () => ({
  default: {
    storage: {
      local: {
        get: (key: string) => fake.get(key),
        set: () => Promise.resolve(),
        onChanged: {
          addListener: (l: (changes: object) => void) => fake.listeners.add(l),
          removeListener: (l: (changes: object) => void) =>
            fake.listeners.delete(l),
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
  fake.get = (key) => Promise.resolve({ [key]: fake.store[key] });
  fake.sent = [];
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const changed = (changes: object) =>
  fake.listeners.forEach((listener) => listener(changes));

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
    changed({
      [LocalDataKey.recorderStatus]: { newValue: { state: 'starting' } },
    }),
  );
  expect(container.textContent).not.toContain('The recording did not upload.');
});

it('offers no recording until it knows whether one is running', async () => {
  let answer: (data: object) => void = () => undefined;
  fake.get = (key) =>
    key === LocalDataKey.recorderStatus
      ? new Promise((resolve) => (answer = resolve))
      : Promise.resolve({});
  await open();
  expect(container.querySelector('button')).toBeNull();

  // A change heard before the read answers is newer than that answer.
  await act(async () =>
    changed({
      [LocalDataKey.recorderStatus]: {
        newValue: {
          state: 'recording',
          tabId: 7,
          startTimestamp: Date.now(),
          destination: { name: 'stored-only' },
        },
      },
    }),
  );
  await act(async () => answer({}));
  expect(container.textContent).toContain('Stop recording');
});

it('offers nothing when it cannot check whether a recording is running', async () => {
  fake.get = () => Promise.reject(new Error('storage unavailable'));
  await open();
  expect(container.textContent).toContain(
    'Could not check whether a recording is running.',
  );
  expect(container.querySelectorAll('button')).toHaveLength(0);
});

it('keeps the record button as it was while a start is in flight, and ignores clicks', async () => {
  fake.store[LocalDataKey.recorderStatus] = { state: 'starting' };
  await open();
  const record = Array.from(container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('Record offline'),
  );
  expect(record?.disabled).toBe(false);
  expect(record?.getAttribute('aria-busy')).toBe('true');
  await act(async () => record?.click());
  expect(fake.sent).toEqual([]);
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
    changed({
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
