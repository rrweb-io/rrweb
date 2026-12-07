// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { tick } from 'svelte';
import {
  EventType,
  IncrementalSource,
  MouseInteractions,
  NodeType,
} from '@rrweb/types';
import type { eventWithTime } from '@rrweb/types';
import Player from '../src/main';

const start = 1700000000000;
// Focuses the recorded #name field two seconds in.
const recording: eventWithTime[] = [
  {
    type: EventType.Meta,
    timestamp: start,
    data: { href: 'https://example.com', width: 800, height: 400 },
  },
  {
    type: EventType.FullSnapshot,
    timestamp: start + 10,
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
                    attributes: { id: 'name' },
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
  },
  {
    type: EventType.IncrementalSnapshot,
    timestamp: start + 2000,
    data: {
      source: IncrementalSource.MouseInteraction,
      type: MouseInteractions.Focus,
      id: 4,
    },
  },
  {
    type: EventType.IncrementalSnapshot,
    timestamp: start + 9000,
    data: {
      source: IncrementalSource.Mutation,
      texts: [],
      attributes: [],
      removes: [],
      adds: [],
    },
  },
];

let player: Player;
let target: HTMLDivElement;
afterEach(() => {
  if (target?.isConnected) player?.$destroy();
  target?.remove();
});

async function mount(markers: object, props: Record<string, unknown> = {}) {
  target = document.createElement('div');
  document.body.append(target);
  player = new Player({
    target,
    props: {
      events: recording,
      autoPlay: false,
      skipInactive: false,
      // happy-dom's frames have no sandbox, which a rebuild otherwise needs.
      UNSAFE_replayCanvas: true,
      features: { timeline: { markers } },
      ...props,
    },
  });
  await tick();
}

/**
 * Seeks past the recorded focus. A browser blurs what had focus while the
 * replay moves focus into its frame, naming no related target, so the
 * focused element blurs at that moment here too.
 */
async function seekPastRecordedFocus() {
  const focused = document.activeElement!;
  player.getReplayer().on('mouse-interaction', () => {
    focused.dispatchEvent(new FocusEvent('blur', { relatedTarget: null }));
    focused.dispatchEvent(
      new FocusEvent('focusout', { relatedTarget: null, bubbles: true }),
    );
  });
  player.goto(3000, false);
  await tick();
}

const press = (element: Element) =>
  element.dispatchEvent(
    new PointerEvent('pointerdown', { bubbles: true, composed: true }),
  );

describe('marker popups when the replay focuses a recorded field', () => {
  const stack = {
    items: [
      { id: 'a', timeOffset: 5000, text: 'A' },
      { id: 'b', timeOffset: 5000, text: 'B' },
    ],
  };
  const list = () => target.querySelector('[role="dialog"]');
  async function openList() {
    target
      .querySelector<HTMLButtonElement>(
        '[aria-label^="2 timeline markers: A. "]',
      )!
      .click();
    await tick();
    await tick();
    expect(list()).not.toBeNull();
  }

  it('keeps a stack list open until a press elsewhere', async () => {
    await mount(stack);
    await openList();
    await seekPastRecordedFocus();
    expect(list()).not.toBeNull();
    press(list()!);
    await tick();
    expect(list()).not.toBeNull();
    press(document.body);
    await tick();
    expect(list()).toBeNull();
  });

  it('closes a stack list on a blur while triggerFocus is off', async () => {
    await mount(stack, { triggerFocus: false });
    await openList();
    await seekPastRecordedFocus();
    expect(list()).toBeNull();
  });

  it('leaves a press elsewhere to the blur when the replay kept no list open', async () => {
    await mount(stack);
    await openList();
    press(document.body);
    await tick();
    expect(list()).not.toBeNull();
  });

  it('keeps a keyboard preview of a marker', async () => {
    await mount({ items: [{ id: 'a', timeOffset: 5000, text: 'Note' }] });
    target
      .querySelector<HTMLButtonElement>(
        '[aria-label^="Timeline marker: Note. "]',
      )!
      .focus();
    await tick();
    const preview = () => target.querySelector('[role="tooltip"]');
    expect(preview()).not.toBeNull();
    await seekPastRecordedFocus();
    expect(preview()).not.toBeNull();
  });

  describe('renaming', () => {
    const editable = (changes: unknown[]) => ({
      items: [{ id: 'h', timeOffset: 4000, endOffset: 6000, text: 'Checkout' }],
      onMarkerChange: (change: unknown) => changes.push(change),
    });
    const field = () =>
      target.querySelector<HTMLInputElement>('.rr-custom-event__field');
    async function editTo(text: string) {
      target
        .querySelector('[aria-label^="Timeline marker: Checkout. "]')!
        .dispatchEvent(new MouseEvent('mouseenter'));
      await tick();
      target
        .querySelector<HTMLButtonElement>(
          '[aria-label="Edit Timeline marker: Checkout"]',
        )!
        .click();
      await tick();
      field()!.value = text;
      field()!.dispatchEvent(new Event('input'));
      field()!.focus();
    }

    it('keeps the draft open', async () => {
      const changes: unknown[] = [];
      await mount(editable(changes));
      await editTo('Paid');
      await seekPastRecordedFocus();
      expect(changes).toEqual([]);
      expect(field()!.value).toBe('Paid');
    });

    it('saves the draft on a blur while triggerFocus is off', async () => {
      const changes: unknown[] = [];
      await mount(editable(changes), { triggerFocus: false });
      await editTo('Paid');
      await seekPastRecordedFocus();
      expect(changes).toEqual([{ type: 'rename', id: 'h', text: 'Paid' }]);
    });
  });
});
