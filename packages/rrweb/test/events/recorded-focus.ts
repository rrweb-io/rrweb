import {
  EventType,
  IncrementalSource,
  MouseInteractions,
  NodeType,
} from '@rrweb/types';
import type { eventWithTime } from '@rrweb/types';

const now = Date.now();
const focus = (id: number, offset: number): eventWithTime => ({
  type: EventType.IncrementalSnapshot,
  data: {
    source: IncrementalSource.MouseInteraction,
    type: MouseInteractions.Focus,
    id,
  },
  timestamp: now + offset,
});
const input = (id: number, name: string) => ({
  id,
  type: NodeType.Element as const,
  tagName: 'input',
  attributes: { id: name },
  childNodes: [],
});

// Focuses #name, then #email.
const events: eventWithTime[] = [
  {
    type: EventType.Meta,
    data: { href: 'http://localhost', width: 1000, height: 800 },
    timestamp: now,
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
                tagName: 'body',
                attributes: {},
                childNodes: [input(4, 'name'), input(5, 'email')],
              },
            ],
          },
        ],
      },
      initialOffset: { top: 0, left: 0 },
    },
    timestamp: now + 100,
  },
  // A DOM change, so a seek uses the virtual DOM as most seeks do.
  {
    type: EventType.IncrementalSnapshot,
    data: {
      source: IncrementalSource.Mutation,
      texts: [],
      attributes: [{ id: 4, attributes: { placeholder: 'Name' } }],
      removes: [],
      adds: [],
    },
    timestamp: now + 150,
  },
  focus(4, 200),
  focus(5, 300),
];

export default events;
