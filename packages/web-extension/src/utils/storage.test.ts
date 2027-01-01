// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Session } from '~/types';
import { addSession, downloadSessions } from './storage';

const fake = vi.hoisted(() => ({
  missing: '',
  events: new Set<string>(),
}));

vi.mock('idb', () => ({
  openDB: (store: string) =>
    Promise.resolve({
      get: (_name: string, id: string) =>
        Promise.resolve(
          id === fake.missing
            ? undefined
            : store === 'events'
            ? { id, events: [] }
            : { id, name: id },
        ),
      put: (_name: string, { id }: { id: string }) =>
        Promise.resolve(void fake.events.add(id)),
      add: () => Promise.reject(new Error('quota exceeded')),
      delete: (_name: string, id: string) =>
        Promise.resolve(void fake.events.delete(id)),
    }),
}));

const saved: string[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  saved.length = 0;
  fake.missing = '';
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push(this.download);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('saves every session, never more than ten in a second', async () => {
  const ids = Array.from({ length: 30 }, (_, i) => `s${i}`);
  const done = downloadSessions(ids);
  while (saved.length < ids.length) {
    const before = saved.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(saved.length).toBeGreaterThan(before);
    expect(saved.length - before).toBeLessThanOrEqual(10);
  }
  await vi.runAllTimersAsync();
  await done;
  expect(saved).toEqual(ids.map((id) => `${id}.json`));
});

it('saves the others when a selected session is gone by its turn', async () => {
  fake.missing = 'b';
  const done = downloadSessions(['a', 'b', 'c']);
  await vi.runAllTimersAsync();
  await done;
  expect(saved).toEqual(['a.json', 'c.json']);
});

it('keeps no events for a session that could not be stored', async () => {
  const added = addSession({ id: 's1' } as Session, []);
  await expect(added).rejects.toThrow('quota exceeded');
  expect(fake.events).toEqual(new Set());
});
