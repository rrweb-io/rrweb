import { EventType, IncrementalSource } from '@rrweb/types';
import type { eventWithTime } from '@rrweb/types';

const now = Date.now();

const page = (rootId: number, text: string) => ({
  id: rootId,
  type: 0,
  childNodes: [
    { id: rootId + 1, name: 'html', type: 1, publicId: '', systemId: '' },
    {
      id: rootId + 2,
      type: 2,
      tagName: 'html',
      attributes: {},
      childNodes: [
        {
          id: rootId + 3,
          type: 2,
          tagName: 'head',
          attributes: {},
          childNodes: [],
        },
        {
          id: rootId + 4,
          type: 2,
          tagName: 'body',
          attributes: {},
          childNodes: [{ id: rootId + 5, type: 3, textContent: text }],
        },
      ],
    },
  ],
});

/**
 * Two page loads, each its own FullSnapshot, followed by a mutation on the
 * second page so the recording runs on past it.
 */
const events: eventWithTime[] = [
  {
    type: EventType.Meta,
    data: { href: 'http://localhost/one', width: 1200, height: 500 },
    timestamp: now,
  },
  {
    type: EventType.FullSnapshot,
    data: { node: page(1, 'page one'), initialOffset: { top: 0, left: 0 } },
    timestamp: now,
  },
  {
    type: EventType.Meta,
    data: { href: 'http://localhost/two', width: 1200, height: 500 },
    timestamp: now + 1000,
  },
  {
    type: EventType.FullSnapshot,
    data: { node: page(1, 'page two'), initialOffset: { top: 0, left: 0 } },
    timestamp: now + 1000,
  },
  {
    type: EventType.IncrementalSnapshot,
    data: {
      source: IncrementalSource.Mutation,
      texts: [{ id: 6, value: 'page two, later' }],
      attributes: [],
      removes: [],
      adds: [],
    },
    timestamp: now + 1200,
  },
];

export default events;
