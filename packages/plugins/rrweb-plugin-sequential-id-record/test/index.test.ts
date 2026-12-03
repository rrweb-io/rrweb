import { afterEach, describe, expect, it, vi } from 'vitest';
import type { eventWithTime } from '@rrweb/types';
import { getRecordSequentialIdPlugin } from '../src';

const event = () => ({ type: 5, data: {}, timestamp: 1 } as eventWithTime);

function ids(
  plugin: ReturnType<typeof getRecordSequentialIdPlugin>,
  count: number,
  key = '_sid',
) {
  return Array.from({ length: count }, () => {
    const processed = plugin.eventProcessor?.(event());
    return (processed as unknown as Record<string, number>)[key];
  });
}

function stubStorage(items = new Map<string, string>()) {
  vi.stubGlobal('sessionStorage', {
    getItem: (name: string) => items.get(name) ?? null,
    setItem: (name: string, value: string) => void items.set(name, value),
    removeItem: (name: string) => void items.delete(name),
  });
  return items;
}

describe('sequential id record plugin', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('counts from 1 under _sid in memory by default', () => {
    const items = stubStorage();
    expect(ids(getRecordSequentialIdPlugin(), 3)).toEqual([1, 2, 3]);
    expect(items.size).toBe(0);
    // a new instance, as after a page load, starts again
    expect(ids(getRecordSequentialIdPlugin(), 2)).toEqual([1, 2]);
  });

  it('takes each option on its own', () => {
    expect(ids(getRecordSequentialIdPlugin({ key: 'n' }), 2, 'n')).toEqual([
      1, 2,
    ]);
    expect(ids(getRecordSequentialIdPlugin({ start: 0 }), 2)).toEqual([0, 1]);
    expect(ids(getRecordSequentialIdPlugin({ start: undefined }), 2)).toEqual([
      1, 2,
    ]);
  });

  it('leaves skipped events unnumbered without using an id', () => {
    const plugin = getRecordSequentialIdPlugin({
      skip: (e) => e.timestamp === 2,
    });
    const skipped = plugin.eventProcessor?.({ ...event(), timestamp: 2 });
    expect(skipped).not.toHaveProperty('_sid');
    expect(ids(plugin, 2)).toEqual([1, 2]);
  });

  it('carries on from storage in a new instance', () => {
    const items = stubStorage();
    const options = { start: 0, storageKey: 'seq' };
    expect(ids(getRecordSequentialIdPlugin(options), 3)).toEqual([0, 1, 2]);
    expect(ids(getRecordSequentialIdPlugin(options), 2)).toEqual([3, 4]);
    items.delete('seq');
    expect(ids(getRecordSequentialIdPlugin(options), 2)).toEqual([0, 1]);
  });

  it('repeats ids on the next page load when storage cannot be written', () => {
    const items = stubStorage();
    const options = { start: 0, storageKey: 'seq' };
    expect(ids(getRecordSequentialIdPlugin(options), 2)).toEqual([0, 1]);
    vi.stubGlobal('sessionStorage', {
      getItem: (name: string) => items.get(name) ?? null,
      setItem: () => {
        throw new Error('quota');
      },
    });
    const plugin = getRecordSequentialIdPlugin(options);
    expect(ids(plugin, 2)).toEqual([2, 3]);
    stubStorage(items);
    // the stored number is stale, so a later page reuses 2 and 3
    expect(ids(getRecordSequentialIdPlugin(options), 2)).toEqual([2, 3]);
  });

  it('keeps counting in memory when storage throws', () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => {
        throw new Error('denied');
      },
    });
    const plugin = getRecordSequentialIdPlugin({ storageKey: 'seq' });
    expect(ids(plugin, 3)).toEqual([1, 2, 3]);
  });
});
