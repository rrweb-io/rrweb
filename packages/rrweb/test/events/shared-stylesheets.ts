import { EventType, NodeType } from '@rrweb/types';
import type { eventWithTime } from '@rrweb/types';

const now = Date.now();

const style = (id: number, css: string) => ({
  id,
  type: NodeType.Element as const,
  tagName: 'style',
  attributes: { _cssText: css },
  childNodes: [],
});

const page = (timestamp: number): eventWithTime[] => [
  {
    type: EventType.Meta,
    data: { href: 'http://localhost', width: 800, height: 600 },
    timestamp,
  },
  {
    type: EventType.FullSnapshot,
    data: {
      node: {
        id: 1,
        type: NodeType.Document,
        childNodes: [
          {
            id: 2,
            type: NodeType.Element,
            tagName: 'html',
            attributes: {},
            childNodes: [
              {
                id: 3,
                type: NodeType.Element,
                tagName: 'head',
                attributes: {},
                childNodes: [
                  style(4, 'a:hover { color: red; }'),
                  // can't be parsed, so each attempt to rewrite it logs a warning
                  style(5, 'a {'),
                ],
              },
              {
                id: 6,
                type: NodeType.Element,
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
    timestamp,
  },
];

/** Two FullSnapshots, 1s apart, with the same stylesheets. */
const events: eventWithTime[] = [
  ...page(now),
  ...page(now + 1000),
  {
    type: EventType.Meta,
    data: { href: 'http://localhost', width: 800, height: 600 },
    timestamp: now + 2000,
  },
];

export default events;
