/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EventType,
  type eventWithTime,
  type listenerHandler,
  type mediaFeatures,
  type metaEvent,
} from '@rrweb/types';
import record from '../../src/record';
import type { recordOptions } from '../../src/types';

const desktopFeatures: Record<string, string[]> = {
  'prefers-color-scheme': ['light'],
  pointer: ['fine'],
  hover: ['hover'],
  'any-pointer': ['coarse', 'fine'],
  'any-hover': ['hover'],
  'display-mode': ['browser'],
  'prefers-reduced-motion': ['no-preference'],
  'prefers-reduced-transparency': ['no-preference'],
  'prefers-contrast': ['no-preference'],
  'forced-colors': ['none'],
};

const basicDesktopFeatures: mediaFeatures = {
  'prefers-color-scheme': 'light',
  pointer: 'fine',
  hover: 'hover',
  'any-pointer': ['coarse', 'fine'],
  'any-hover': 'hover',
  'display-mode': 'browser',
};

describe('media features', () => {
  let browserFeatures: Record<string, string[]>;
  let printing: boolean;
  let listeners: Set<{ query: string; listener: () => void }>;
  let events: eventWithTime[];
  let stop: listenerHandler | undefined;

  const matches = (query: string) => {
    if (query === 'print') return printing;
    const [, feature, value] = /^\((.+): (.+)\)$/.exec(query)!;
    return Boolean(browserFeatures[feature]?.includes(value));
  };

  const changeFeatures = (changed: Record<string, string[]>) => {
    const before = [...listeners].map(({ query }) => matches(query));
    browserFeatures = { ...browserFeatures, ...changed };
    [...listeners].forEach(({ query, listener }, index) => {
      if (matches(query) !== before[index]) listener();
    });
  };

  const start = (options: recordOptions<eventWithTime> = {}) => {
    stop = record({ emit: (event) => events.push(event), ...options });
  };

  const recordedFeatures = () =>
    events
      .filter((event) => event.type === EventType.Meta)
      .map((event) => (event.data as metaEvent['data']).mediaFeatures);

  const fullSnapshotCount = () =>
    events.filter((event) => event.type === EventType.FullSnapshot).length;

  beforeEach(() => {
    browserFeatures = { ...desktopFeatures };
    printing = false;
    listeners = new Set();
    events = [];
    vi.stubGlobal('matchMedia', (query: string) => {
      const registered = new Map<
        () => void,
        { query: string; listener: () => void }
      >();
      return {
        get matches() {
          return matches(query);
        },
        addEventListener: (_type: string, listener: () => void) => {
          const entry = { query, listener };
          registered.set(listener, entry);
          listeners.add(entry);
        },
        removeEventListener: (_type: string, listener: () => void) => {
          listeners.delete(registered.get(listener)!);
        },
      };
    });
  });

  afterEach(() => {
    stop?.();
    stop = undefined;
    vi.unstubAllGlobals();
  });

  it('records the basic features by default', () => {
    start();
    expect(recordedFeatures()).toEqual([basicDesktopFeatures]);
  });

  it("adds the accessibility preferences with 'all'", () => {
    start({ mediaFeatures: 'all' });
    expect(recordedFeatures()).toEqual([
      {
        ...basicDesktopFeatures,
        'prefers-reduced-motion': 'no-preference',
        'prefers-reduced-transparency': 'no-preference',
        'prefers-contrast': 'no-preference',
        'forced-colors': 'none',
      },
    ]);
  });

  it('records and observes nothing when disabled', () => {
    start({ mediaFeatures: false });
    const meta = events.find((event) => event.type === EventType.Meta)!;
    expect(meta.data).not.toHaveProperty('mediaFeatures');
    expect(listeners.size).toBe(0);
  });

  it('leaves out features the browser does not support', () => {
    delete browserFeatures['any-hover'];
    start();
    expect(recordedFeatures()[0]).not.toHaveProperty('any-hover');
  });

  it('still records when matchMedia is unavailable', () => {
    vi.stubGlobal('matchMedia', undefined);
    start();
    expect(recordedFeatures()).toEqual([undefined]);
    expect(fullSnapshotCount()).toBe(1);
  });

  it('takes one full snapshot when several features change together', () => {
    start();
    changeFeatures({
      'prefers-color-scheme': ['dark'],
      pointer: ['coarse'],
      hover: ['none'],
    });
    expect(fullSnapshotCount()).toBe(2);
    expect(recordedFeatures()[1]).toEqual({
      ...basicDesktopFeatures,
      'prefers-color-scheme': 'dark',
      pointer: 'coarse',
      hover: 'none',
    });
  });

  it('does not take a full snapshot when only the display mode changes', () => {
    start();
    changeFeatures({ 'display-mode': ['fullscreen'] });
    expect(fullSnapshotCount()).toBe(1);

    record.takeFullSnapshot();
    expect(recordedFeatures()[1]?.['display-mode']).toBe('fullscreen');
  });

  it('ignores changes made for printing', () => {
    browserFeatures['prefers-color-scheme'] = ['dark'];
    start();
    printing = true;
    changeFeatures({ 'prefers-color-scheme': ['light'] });
    printing = false;
    changeFeatures({ 'prefers-color-scheme': ['dark'] });
    expect(fullSnapshotCount()).toBe(1);
  });

  it('does not observe changes when the DOM is not recorded', () => {
    start({ recordDOM: false });
    expect(listeners.size).toBe(0);
  });

  it('stops observing when recording stops', () => {
    start();
    expect(listeners.size).toBeGreaterThan(0);
    stop!();
    stop = undefined;
    expect(listeners.size).toBe(0);
  });
});
