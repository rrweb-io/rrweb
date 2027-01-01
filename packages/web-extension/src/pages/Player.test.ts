// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChakraProvider } from '@chakra-ui/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { Session } from '~/types';

const fake = vi.hoisted(() => ({
  session: undefined as unknown as () => Promise<unknown>,
  events: undefined as unknown as () => Promise<unknown>,
  played: [] as unknown[],
  target: undefined as Element | undefined,
}));

vi.mock('~/utils/storage', () => ({
  getSession: () => fake.session(),
  getEvents: () => fake.events(),
}));
vi.mock('rrweb-player', () => ({
  default: class {
    constructor({
      target,
      props,
    }: {
      target: Element;
      props: { events: unknown };
    }) {
      fake.played.push(props.events);
      fake.target = target;
    }
    pause() {
      return undefined;
    }
    $destroy() {
      return undefined;
    }
  },
}));
vi.mock('rrweb-player/dist/style.css', () => ({}));
vi.mock('./ShareAction', () => ({ ShareAction: () => 'SHARE' }));

import Player from './Player';

const SESSION: Session = {
  id: 's1',
  name: 'Checkout',
  tags: [],
  createTimestamp: 1,
  modifyTimestamp: 1,
  recorderVersion: '2.4.2',
};
const EVENTS = [{ type: 4 }, { type: 2 }];

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  fake.played = [];
  fake.session = () => Promise.resolve(SESSION);
  fake.events = () => Promise.resolve(EVENTS);
  container = document.createElement('div');
  root = createRoot(container);
});
afterEach(() => act(() => root.unmount()));

const open = () =>
  act(async () => {
    root.render(
      createElement(
        ChakraProvider,
        null,
        createElement(
          MemoryRouter,
          { initialEntries: ['/session/s1'] },
          createElement(
            Routes,
            null,
            createElement(Route, {
              path: 'session/:sessionId',
              element: createElement(Player),
            }),
          ),
        ),
      ),
    );
  });
const heading = () => container.querySelector('h1')?.textContent;
const alert = () => container.querySelector('[role="alert"]')?.textContent;

it('plays a stored session and offers Share', async () => {
  await open();
  expect(heading()).toBe('Checkout');
  expect(fake.played).toEqual([EVENTS]);
  expect(container.contains(fake.target!)).toBe(true);
  expect(fake.target!.closest('[hidden]')).toBeNull();
  expect(container.textContent).toContain('SHARE');
  expect(alert()).toBeUndefined();
});

it('says so when the session is gone, and offers no Share', async () => {
  fake.session = () => Promise.resolve(undefined);
  fake.events = () => Promise.resolve(undefined);
  await open();
  expect(alert()).toContain('not stored in this browser');
  expect(container.textContent).not.toContain('SHARE');
});

it('keeps the title and Share when only the events cannot be read', async () => {
  fake.events = () => Promise.reject(new Error('the database is blocked'));
  await open();
  expect(heading()).toBe('Checkout');
  expect(container.textContent).toContain('SHARE');
  expect(alert()).toContain('could not be played');
});

it.each([
  ['are missing', () => Promise.resolve(undefined)],
  [
    'cannot be read',
    () => Promise.reject(new Error('the database is blocked')),
  ],
])('plays a recording whose details %s', async (_, session) => {
  fake.session = session;
  await open();
  expect(heading()).toBe('Untitled session');
  expect(fake.played).toEqual([EVENTS]);
  expect(alert()).toBeUndefined();
});
