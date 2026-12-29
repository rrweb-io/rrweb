import {
  EventType,
  IncrementalSource,
  MouseInteractions,
  NodeType,
} from '@rrweb/types';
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
                    tagName: 'input',
                    attributes: { id: 'postcode' },
                    childNodes: [],
                  },
                  {
                    id: 5,
                    type: NodeType.Element,
                    tagName: 'input',
                    attributes: { id: 'locked', readonly: '' },
                    childNodes: [],
                  },
                  // Names that hide document.addEventListener,
                  // form.getRootNode and form.matches.
                  {
                    id: 6,
                    type: NodeType.Element,
                    tagName: 'form',
                    attributes: {
                      id: 'order',
                      name: 'addEventListener',
                      tabindex: '0',
                    },
                    childNodes: [
                      {
                        id: 7,
                        type: NodeType.Element,
                        tagName: 'input',
                        attributes: { id: 'matches', name: 'getRootNode' },
                        childNodes: [],
                      },
                    ],
                  },
                  {
                    id: 8,
                    type: NodeType.Element,
                    tagName: 'input',
                    attributes: { id: 'go', type: 'button', value: 'Go' },
                    childNodes: [],
                  },
                  {
                    id: 9,
                    type: NodeType.Element,
                    tagName: 'textarea',
                    attributes: { id: 'notes', value: 'one\ntwo' },
                    childNodes: [],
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
  // A seek past a DOM change goes through the virtual DOM.
  {
    type: EventType.IncrementalSnapshot,
    data: {
      source: IncrementalSource.Mutation,
      texts: [],
      attributes: [{ id: 4, attributes: { placeholder: 'Postcode' } }],
      removes: [],
      adds: [],
    },
    timestamp: now + 150,
  },
  {
    type: EventType.IncrementalSnapshot,
    data: {
      source: IncrementalSource.MouseInteraction,
      type: MouseInteractions.Focus,
      id: 5,
    },
    timestamp: now + 200,
  },
  {
    type: EventType.IncrementalSnapshot,
    data: {
      source: IncrementalSource.MouseInteraction,
      type: MouseInteractions.Focus,
      id: 6,
    },
    timestamp: now + 250,
  },
  {
    type: EventType.IncrementalSnapshot,
    data: {
      source: IncrementalSource.MouseInteraction,
      type: MouseInteractions.Focus,
      id: 4,
    },
    timestamp: now + 300,
  },
];

export default events;
