import type { CursorPack, CursorState, playerConfig } from '../types';
import { cursors } from './cursor-pack';

const TEXT_INPUT = /^(text|search|url|tel|email|password|number)$/;
const TWO_WAY: Record<string, string> = {
  n: 'ns',
  s: 'ns',
  e: 'ew',
  w: 'ew',
  ne: 'nesw',
  sw: 'nesw',
  nw: 'nwse',
  se: 'nwse',
};

export type CursorMode = { click: 'contract' | 'ripple' } & (
  | { mode: 'dot' }
  | { mode: 'state'; resolveAuto: boolean; pack: PackChoice }
);

export type PackChoice =
  | { kind: 'built-in' }
  | { kind: 'custom'; pack: CursorPack };

export function cursorMode(option: playerConfig['cursor']): CursorMode {
  const click = option?.click === 'ripple' ? 'ripple' : 'contract';
  return option?.mode === 'state'
    ? {
        click,
        mode: 'state',
        resolveAuto: option.resolveAuto !== false,
        pack: option.pack
          ? { kind: 'custom', pack: option.pack }
          : { kind: 'built-in' },
      }
    : { click, mode: 'dot' };
}

export type Position =
  | { kind: 'known'; x: number; y: number }
  | { kind: 'unknown' };

export const positionOf = (x?: number, y?: number): Position =>
  x !== undefined && y !== undefined
    ? { kind: 'known', x, y }
    : { kind: 'unknown' };

/** Missing button or contact state is treated as released. */
export type Pointer =
  | { type: 'unobserved' }
  | { type: 'mouse' | 'pen'; button: 'up' | 'down' | 'unknown' }
  | { type: 'touch'; contact: 'active' | 'ended' | 'cancelled' | 'unknown' };

export const initialPointer: Pointer = { type: 'unobserved' };

export const isPressed = (p: Pointer) =>
  p.type === 'touch'
    ? p.contact === 'active'
    : p.type !== 'unobserved' && p.button === 'down';

export const pointerTypeOf = (p: Pointer): CursorState['pointerType'] =>
  p.type === 'unobserved' ? 'mouse' : p.type;

/** A mouse event that a browser also emulates after a tap. */
export type CompatEvent = 'move' | 'down' | 'up';

// Browsers can emit synthetic mouse events at the touch point after a tap.
export type TouchEmulation =
  | { kind: 'no-touch' }
  | { kind: 'touch-active'; at: Position }
  | {
      kind: 'compatibility-events-pending';
      at: Position;
      seen: CompatEvent[];
    };

export type PointerInput =
  | {
      kind: 'touch';
      contact: 'active' | 'ended' | 'cancelled' | 'unchanged';
      at: Position;
    }
  // the click that ends a tap, after its emulated mouse events
  | { kind: 'tap-click' }
  // a mouse or pen event that names its pointerType
  | { kind: 'explicit' }
  // a mouse event that does not, which a tap can emulate
  | { kind: 'implicit'; event: CompatEvent; at: Position };

const near = (a: Position, b: Position) =>
  a.kind === 'known' &&
  b.kind === 'known' &&
  Math.abs(a.x - b.x) < 1 &&
  Math.abs(a.y - b.y) < 1;

export function followTouch(
  state: TouchEmulation,
  input: PointerInput,
): { emulated: boolean; state: TouchEmulation } {
  if (input.kind === 'touch') {
    const { contact } = input;
    if (contact === 'unchanged') return { emulated: false, state };
    return {
      emulated: false,
      state:
        contact === 'active'
          ? { kind: 'touch-active', at: input.at }
          : contact === 'ended'
          ? { kind: 'compatibility-events-pending', at: input.at, seen: [] }
          : { kind: 'no-touch' },
    };
  }
  const real = { emulated: false, state: { kind: 'no-touch' } as const };
  if (input.kind === 'tap-click') return real;
  if (input.kind === 'explicit' || state.kind === 'no-touch') return real;
  if (!near(state.at, input.at)) return real;
  if (state.kind === 'touch-active') return { emulated: true, state };
  // each emulated event comes once, so a repeat is a real mouse
  if (state.seen.includes(input.event)) return real;
  return {
    emulated: true,
    state: { ...state, seen: [...state.seen, input.event] },
  };
}

export type CursorResolution =
  | { kind: 'resolved'; cursor: string }
  | { kind: 'auto'; overText: 'text' | 'not-text' | 'unknown' }
  | { kind: 'auto-detection-disabled' }
  // a removed target has an empty computed style, or reading it threw
  | { kind: 'unavailable' };

export function resolveCursor(
  target: Element,
  at: Position,
  resolveAuto: boolean,
): CursorResolution {
  try {
    const doc = target.ownerDocument;
    const cursor = doc
      .defaultView!.getComputedStyle(target)
      .cursor.split(',')
      .pop()!
      .trim();
    if (!cursor) return { kind: 'unavailable' };
    if (cursor !== 'auto') return { kind: 'resolved', cursor };
    if (!resolveAuto) return { kind: 'auto-detection-disabled' };
    return {
      kind: 'auto',
      // text under an unknown point cannot be looked up
      overText:
        at.kind === 'known' ? overText(doc, target, at.x, at.y) : 'unknown',
    };
  } catch {
    return { kind: 'unavailable' };
  }
}

export function cursorKeyword(r: CursorResolution, pressed: boolean) {
  const cursor =
    r.kind === 'resolved'
      ? r.cursor
      : r.kind === 'auto' && r.overText === 'text'
      ? 'text'
      : 'default';
  return pressed && cursor === 'grab' ? 'grabbing' : cursor;
}

function overText(
  doc: Document,
  el: Element,
  x: number,
  y: number,
): 'text' | 'not-text' | 'unknown' {
  if (
    el.tagName === 'TEXTAREA' ||
    (el.tagName === 'INPUT' &&
      TEXT_INPUT.test((el as HTMLInputElement).type)) ||
    (el as HTMLElement).isContentEditable
  )
    return 'text';
  // caretPositionFromPoint is missing from TypeScript's DOM lib before 5.5
  const d = doc as Document & {
    caretPositionFromPoint?(x: number, y: number): { offsetNode: Node } | null;
  };
  if (!d.caretPositionFromPoint && !doc.caretRangeFromPoint) return 'unknown';
  const node = d.caretPositionFromPoint
    ? d.caretPositionFromPoint(x, y)?.offsetNode
    : doc.caretRangeFromPoint(x, y)?.startContainer;
  if (
    node?.nodeType !== Node.TEXT_NODE ||
    !node.textContent?.trim() ||
    node.parentElement?.closest('a,button,select,input,textarea')
  )
    return 'not-text';
  // caret APIs snap to the nearest text, so check the point is on it
  const range = doc.createRange();
  range.selectNodeContents(node);
  return Array.from(range.getClientRects()).some(
    (r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom,
  )
    ? 'text'
    : 'not-text';
}

export type Presentation =
  | { kind: 'image'; url: string; hotspot: [number, number] }
  | { kind: 'hidden' };

export const samePresentation = (a: Presentation, b: Presentation) =>
  a.kind === 'image' && b.kind === 'image'
    ? a.url === b.url &&
      a.hotspot[0] === b.hotspot[0] &&
      a.hotspot[1] === b.hotspot[1]
    : a.kind === b.kind;

function defaultPresentation({
  cursor,
  pointerType,
}: CursorState): Presentation {
  if (pointerType === 'pen') return image('pen-tip');
  if (cursor === 'none') return { kind: 'hidden' };
  return image(
    cursor.replace(/^(\w\w?)-resize$/, (m, d: string) =>
      TWO_WAY[d] ? `${TWO_WAY[d]}-resize` : m,
    ),
  );
}

function image(key: string): Presentation {
  const [svg, x, y] = cursors[key] || cursors.default;
  return {
    kind: 'image',
    url: `data:image/svg+xml,${encodeURIComponent(svg)}`,
    hotspot: [x, y],
  };
}

const defaultArrow = (pointerType: CursorState['pointerType']) =>
  image(pointerType === 'pen' ? 'pen-tip' : 'default');

export function presentationOf(
  state: CursorState,
  choice: PackChoice,
): Presentation {
  if (choice.kind === 'built-in') return defaultPresentation(state);
  const result = choice.pack.resolve(state);
  // copied, so a pack that reuses its hotspot array cannot change what was drawn
  return result
    ? {
        kind: 'image',
        url: result.url,
        hotspot: [result.hotspot[0], result.hotspot[1]],
      }
    : defaultArrow(state.pointerType);
}
