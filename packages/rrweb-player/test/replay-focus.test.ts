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
import Player from '../src/Player.svelte';
import './empty-opened-documents';

const start = 1700000000000;
// Focuses the recorded #name field two seconds in.
const recording = (): eventWithTime[] => [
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
    timestamp: start + 4000,
    data: {
      source: IncrementalSource.Mutation,
      texts: [],
      attributes: [],
      removes: [],
      adds: [],
    },
  },
];

let player: Player | undefined;
let target: HTMLDivElement;
afterEach(() => {
  player?.$destroy();
  target?.remove();
});

async function mount(props: Record<string, unknown> = {}) {
  target = document.createElement('div');
  document.body.append(target);
  player = new Player({
    target,
    props: {
      events: recording(),
      autoPlay: false,
      skipInactive: false,
      features: { toolbar: true },
      // happy-dom's frames have no sandbox, which a rebuild otherwise needs.
      UNSAFE_replayCanvas: true,
      ...props,
    },
  });
  await tick();
  return player;
}

/**
 * Seeks past the recorded focus. A browser blurs what had focus while the
 * replay moves focus into its frame, naming no related target, so the
 * element blurs at that moment here too.
 */
async function seekPastRecordedFocus(
  element: () => Element,
  relatedTarget: Element | null = null,
) {
  player!.getReplayer().on('mouse-interaction', () => {
    if (!relatedTarget && document.activeElement === element()) {
      (element() as HTMLElement).blur();
      return;
    }
    element().dispatchEvent(new FocusEvent('blur', { relatedTarget }));
    element().dispatchEvent(
      new FocusEvent('focusout', { relatedTarget, bubbles: true }),
    );
  });
  player!.goto(3000, false);
  await tick();
}

const press = (element: Element) =>
  element.dispatchEvent(
    new PointerEvent('pointerdown', { bubbles: true, composed: true }),
  );

describe('popups when the replay focuses a recorded field', () => {
  const speedPanel = () =>
    target.querySelector<HTMLElement>('.rr-control-panel');
  async function openSpeed() {
    target.querySelector<HTMLElement>('[aria-label="Playback speed"]')!.click();
    await tick();
    expect(speedPanel()).not.toBeNull();
  }

  async function hoverSpeed() {
    target
      .querySelector('[aria-label="Playback speed"]')!
      .dispatchEvent(
        new PointerEvent('pointerenter', { pointerType: 'mouse' }),
      );
    await tick();
  }

  it('keeps a control panel open until a press elsewhere', async () => {
    await mount();
    await openSpeed();
    await seekPastRecordedFocus(() => speedPanel()!);
    expect(speedPanel()).not.toBeNull();
    press(speedPanel()!);
    await tick();
    expect(speedPanel()).not.toBeNull();
    press(document.body);
    await tick();
    expect(speedPanel()).toBeNull();
  });

  it('returns focus to the trigger that closes a panel the replay kept open', async () => {
    await mount();
    await openSpeed();
    const trigger = target.querySelector<HTMLElement>(
      '[aria-label="Playback speed"]',
    )!;
    await seekPastRecordedFocus(() => speedPanel()!);
    const away = document.body.appendChild(document.createElement('button'));
    // Stands in for focus inside the replay, which the trigger press keeps.
    away.focus();
    trigger.click();
    await tick();
    expect(speedPanel()).toBeNull();
    expect(document.activeElement).toBe(trigger);
    away.remove();
  });

  it('closes a control panel when focus moves to another element', async () => {
    await mount();
    await openSpeed();
    const outside = document.body.appendChild(document.createElement('button'));
    await seekPastRecordedFocus(() => speedPanel()!, outside);
    expect(speedPanel()).toBeNull();
  });

  it('closes a control panel on a blur while triggerFocus is off', async () => {
    await mount({ triggerFocus: false });
    await openSpeed();
    await seekPastRecordedFocus(() => speedPanel()!);
    expect(speedPanel()).toBeNull();
  });

  it('keeps the time popup open until a press elsewhere', async () => {
    await mount();
    const time = target.querySelector<HTMLElement>('.rr-time-pill')!;
    const popup = () => target.querySelector('[role="tooltip"]');
    time.focus();
    await tick();
    expect(popup()).not.toBeNull();
    await seekPastRecordedFocus(() => time);
    expect(document.activeElement).not.toBe(time);
    expect(popup()).not.toBeNull();
    press(popup()!);
    await tick();
    expect(popup()).not.toBeNull();
    press(document.body);
    await tick();
    expect(popup()).toBeNull();
  });

  it('closes the time popup on a blur while triggerFocus is off', async () => {
    await mount({ triggerFocus: false });
    const time = target.querySelector<HTMLElement>('.rr-time-pill')!;
    time.focus();
    await tick();
    await seekPastRecordedFocus(() => time);
    expect(target.querySelector('[role="tooltip"]')).toBeNull();
  });

  it('closes the time popup on a press elsewhere that keeps its focus', async () => {
    await mount();
    const time = target.querySelector<HTMLElement>('.rr-time-pill')!;
    const popup = () => target.querySelector('[role="tooltip"]');
    time.focus();
    await tick();
    expect(popup()).not.toBeNull();
    // A timeline marker keeps focus where it was when pressed.
    press(document.body);
    await tick();
    expect(document.activeElement).toBe(time);
    expect(popup()).toBeNull();
    await hoverSpeed();
    expect(speedPanel()).not.toBeNull();
    // The time losing focus later leaves the other popup alone.
    time.blur();
    await tick();
    expect(speedPanel()).not.toBeNull();
  });

  it('keeps the time popup the replay left open while another control is hovered', async () => {
    await mount();
    const time = target.querySelector<HTMLElement>('.rr-time-pill')!;
    time.focus();
    await tick();
    await seekPastRecordedFocus(() => time);
    await hoverSpeed();
    expect(target.querySelector('[role="tooltip"]')).not.toBeNull();
    expect(speedPanel()).toBeNull();
  });

  it('closes the time popup on a blur that comes before it is drawn', async () => {
    await mount();
    const time = target.querySelector<HTMLElement>('.rr-time-pill')!;
    time.focus();
    time.blur();
    await tick();
    expect(target.querySelector('[role="tooltip"]')).toBeNull();
    await hoverSpeed();
    expect(speedPanel()).not.toBeNull();
  });

  it.each([
    ['the time', { controls: { time: false } }],
    [
      'the recording start',
      { features: { toolbar: { recordingStartTime: false } } },
    ],
  ])('lets other popups open after the host removes %s', async (_, props) => {
    await mount();
    const time = target.querySelector<HTMLElement>('.rr-time-pill')!;
    time.focus();
    await tick();
    // The replay holds focus, so removing the time brings no blur.
    await seekPastRecordedFocus(() => time);
    (player as unknown as { $set(next: object): void }).$set(props);
    await tick();
    expect(target.querySelector('[role="tooltip"]')).toBeNull();
    await hoverSpeed();
    expect(speedPanel()).not.toBeNull();
  });
});
