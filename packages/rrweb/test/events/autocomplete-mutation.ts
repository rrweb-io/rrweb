import { EventType, IncrementalSource, NodeType } from '@rrweb/types';
import type { eventWithTime } from '@rrweb/types';

const now = Date.now();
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
                childNodes: [
                  {
                    id: 4,
                    type: NodeType.Element,
                    tagName: 'form',
                    attributes: { autocomplete: 'off' },
                    childNodes: [
                      {
                        id: 5,
                        type: NodeType.Element,
                        tagName: 'input',
                        attributes: { autocomplete: 'off' },
                        childNodes: [],
                      },
                      {
                        id: 6,
                        type: NodeType.Element,
                        tagName: 'textarea',
                        attributes: { autocomplete: 'off' },
                        childNodes: [],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      initialOffset: { top: 0, left: 0 },
    },
    timestamp: now + 100,
  },
  // autocomplete is turned on
  {
    type: EventType.IncrementalSnapshot,
    data: {
      source: IncrementalSource.Mutation,
      texts: [],
      attributes: [
        { id: 4, attributes: { autocomplete: 'on' } },
        { id: 5, attributes: { autocomplete: 'email', title: 'updated' } },
        { id: 6, attributes: { autocomplete: 'on', title: 'updated' } },
      ],
      removes: [],
      adds: [],
    },
    timestamp: now + 200,
  },
  // autocomplete is removed
  {
    type: EventType.IncrementalSnapshot,
    data: {
      source: IncrementalSource.Mutation,
      texts: [],
      attributes: [
        { id: 4, attributes: { autocomplete: null } },
        { id: 5, attributes: { autocomplete: null } },
        { id: 6, attributes: { autocomplete: null } },
      ],
      removes: [],
      adds: [],
    },
    timestamp: now + 300,
  },
];

export default events;
