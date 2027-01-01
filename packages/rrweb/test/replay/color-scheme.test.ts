/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { polyfillWebGLGlobals } from '../utils';
polyfillWebGLGlobals();

import { Replayer } from '../../src/replay';
import {
  EventType,
  NodeType,
  type eventWithTime,
  type mediaFeatures,
} from '@rrweb/types';

const metaAt = (
  timestamp: number,
  features?: mediaFeatures,
): eventWithTime => ({
  type: EventType.Meta,
  timestamp,
  data: {
    href: 'https://example.com',
    width: 800,
    height: 600,
    ...(features && { mediaFeatures: features }),
  },
});

const fullSnapshotAt = (timestamp: number): eventWithTime => ({
  type: EventType.FullSnapshot,
  timestamp,
  data: {
    node: {
      type: NodeType.Document,
      id: 1,
      childNodes: [
        {
          type: NodeType.Element,
          id: 2,
          tagName: 'html',
          attributes: {},
          childNodes: [
            {
              type: NodeType.Element,
              id: 3,
              tagName: 'head',
              attributes: {},
              childNodes: [],
            },
            {
              type: NodeType.Element,
              id: 4,
              tagName: 'body',
              attributes: {},
              childNodes: [],
            },
          ],
        },
      ],
    },
    initialOffset: { top: 0, left: 0 },
  },
});

describe('recorded color scheme', () => {
  let replayer: Replayer;

  const replay = (events: eventWithTime[]) => {
    replayer = new Replayer(events);
    replayer.iframe.contentWindow!.scrollTo = () => undefined;
  };
  const replayedColorScheme = () =>
    replayer.iframe.style.getPropertyValue('color-scheme');

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    replayer.destroy();
    vi.useRealTimers();
  });

  it('is applied to the replay iframe before playback starts', () => {
    replay([metaAt(1, { 'prefers-color-scheme': 'dark' }), fullSnapshotAt(2)]);
    vi.advanceTimersByTime(0);
    expect(replayedColorScheme()).toBe('dark');
  });

  it('leaves the iframe style alone when it was not recorded', () => {
    replay([metaAt(1), fullSnapshotAt(2)]);
    vi.advanceTimersByTime(0);
    replayer.pause(1);
    expect(replayedColorScheme()).toBe('');
  });

  it('follows changes when seeking in either direction', () => {
    replay([
      metaAt(1, { 'prefers-color-scheme': 'light' }),
      metaAt(1000, { 'prefers-color-scheme': 'dark' }),
      metaAt(2000, { 'prefers-color-scheme': 'light' }),
    ]);
    replayer.pause(1500);
    expect(replayedColorScheme()).toBe('dark');
    replayer.pause(500);
    expect(replayedColorScheme()).toBe('light');
  });
});
