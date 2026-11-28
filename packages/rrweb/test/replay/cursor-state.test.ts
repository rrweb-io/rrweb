/**
 * @vitest-environment jsdom
 */
import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it, vi } from 'vitest';
import {
  EventType,
  IncrementalSource,
  MouseInteractions,
  type eventWithTime,
} from '@rrweb/types';
import record from '../../src/record';
import { Replayer } from '../../src/replay';
import type { CursorPack } from '../../src/types';

// jsdom has no iframe.sandbox, which the protected rebuild checks
Object.defineProperty(HTMLIFrameElement.prototype, 'sandbox', {
  get(this: HTMLIFrameElement) {
    return (this.getAttribute('sandbox') || '').split(/\s+/).filter(Boolean);
  },
});

// cursor resolution runs after the next frame has painted
const settle = (ms = 0) =>
  new Promise((r) => requestAnimationFrame(() => setTimeout(r, ms)));

function recordPage(html: string) {
  document.body.innerHTML = html;
  const events: eventWithTime[] = [];
  const stop = record({ emit: (e) => events.push(e) })!;
  stop();
  const ids: Record<string, number> = {};
  document
    .querySelectorAll('[id]')
    .forEach((el) => (ids[el.id] = record.mirror.getId(el)));
  ids.document = record.mirror.getId(document);
  ids.body = record.mirror.getId(document.body);
  document.body.innerHTML = '';
  const start = events[0].timestamp;
  const at = (dt: number, data: unknown) =>
    ({
      type: EventType.IncrementalSnapshot,
      timestamp: start + dt,
      data,
    } as eventWithTime);
  const move = (
    dt: number,
    id: string,
    source = IncrementalSource.MouseMove,
    x = 10,
  ) => at(dt, { source, positions: [{ x, y: x, id: ids[id], timeOffset: 0 }] });
  const interaction = (dt: number, id: string, type: MouseInteractions) =>
    at(dt, {
      source: IncrementalSource.MouseInteraction,
      type,
      id: ids[id],
      x: 10,
      y: 10,
    });
  return { events, ids, at, move, interaction };
}

type CSSLength =
  | { kind: 'pixels'; value: number }
  | { kind: 'unresolved'; css: string };

const cssLength = (css: string): CSSLength => {
  const match = /^(-?\d*\.?\d+)px$/.exec(css);
  return match
    ? { kind: 'pixels', value: Number(match[1]) }
    : { kind: 'unresolved', css };
};

const ringStyles = () =>
  `<style>${fs.readFileSync(
    path.resolve(__dirname, '../../src/replay/styles/style.css'),
    'utf8',
  )}</style>`;

const mouseOf = (replayer: Replayer) =>
  replayer.wrapper.querySelector('.replayer-mouse') as HTMLElement;

describe('replayer cursor state', () => {
  it.each([
    [undefined, false],
    [{ click: 'contract' as const }, false],
    [{ click: 'ripple' as const }, true],
    [{ mode: 'state' as const, click: 'ripple' as const }, true],
  ])('marks the click effect for cursor %j', async (cursor, ripple) => {
    const { events, move, interaction } = recordPage('<div id="d"></div>');
    const replayer = new Replayer(
      [
        ...events,
        move(100, 'd'),
        interaction(150, 'd', MouseInteractions.Click),
        move(200, 'd'),
      ],
      cursor ? { cursor } : {},
    );
    const m = mouseOf(replayer);
    replayer.play(140);
    await settle(60);
    replayer.pause();
    expect(m.classList.contains('active')).toBe(true);
    expect(m.querySelectorAll('.replayer-mouse__ripple')).toHaveLength(
      ripple ? 2 : 0,
    );
  });

  it('keeps the touch ring for the whole session without cursor options', async () => {
    const { events, move, interaction } = recordPage('<div id="d"></div>');
    const replayer = new Replayer([
      ...events,
      // away from later mouse events, which would read as emulated by the touch
      move(50, 'd', IncrementalSource.TouchMove, 5),
      move(100, 'd'),
      interaction(150, 'd', MouseInteractions.MouseDown),
      move(200, 'd'),
    ]);
    const m = mouseOf(replayer);
    const seen = [];
    for (const t of [60, 110, 160]) {
      replayer.pause(t);
      await settle();
      seen.push(m.classList.contains('touch-device'));
    }
    replayer.play(160);
    await settle(150);
    replayer.pause();
    seen.push(m.classList.contains('touch-device'));
    expect(seen).toEqual([true, true, true, true]);
  });

  it('releases the press when seeking back before the mouse down', async () => {
    const { events, move, interaction } = recordPage(
      '<div id="grab" style="cursor: grab"></div>',
    );
    const replayer = new Replayer(
      [
        ...events,
        move(100, 'grab'),
        interaction(150, 'grab', MouseInteractions.MouseDown),
        move(200, 'grab'),
      ],
      { cursor: { mode: 'state' } },
    );
    const m = mouseOf(replayer);
    const seen = [];
    for (const t of [210, 120]) {
      replayer.pause(t);
      await settle();
      seen.push(m.dataset.cursor);
    }
    expect(seen).toEqual(['grabbing', 'grab']);
  });

  it('calls the pack for each new target with the same cursor', async () => {
    const { events, move } = recordPage(
      '<div id="a" style="cursor: pointer"></div><div id="b" style="cursor: pointer"></div>',
    );
    const resolve = vi.fn<Parameters<CursorPack['resolve']>, null>(() => null);
    const replayer = new Replayer([...events, move(100, 'a'), move(200, 'b')], {
      cursor: { mode: 'state', pack: { name: 'spy', resolve } },
    });
    const changes: string[] = [];
    replayer.on('cursor-change', (s) =>
      changes.push((s as { cursor: string }).cursor),
    );
    resolve.mockClear(); // the arrow shown before the first pointer event
    for (const t of [110, 210]) {
      replayer.pause(t);
      await settle();
    }
    expect(resolve.mock.calls.map(([s]) => [s.cursor, s.target?.id])).toEqual([
      ['pointer', 'a'],
      ['pointer', 'b'],
    ]);
    expect(changes).toEqual(['pointer']);
  });

  it('refreshes a stationary cursor after a stylesheet change', async () => {
    const { events, ids, at, move } = recordPage(
      '<style id="s"></style><div id="d" class="c"></div>',
    );
    const rule = (dt: number, cursor: string, index: number) =>
      at(dt, {
        source: IncrementalSource.StyleSheetRule,
        id: ids.s,
        adds: [{ rule: `.c { cursor: ${cursor}; }`, index }],
      });
    const replayer = new Replayer(
      [
        ...events,
        move(100, 'd'),
        rule(200, 'pointer', 0),
        rule(300, 'move', 1),
      ],
      { cursor: { mode: 'state' } },
    );
    const m = mouseOf(replayer);
    const seen = [];
    for (const t of [150, 250]) {
      replayer.pause(t);
      await settle();
      seen.push(m.dataset.cursor);
    }
    replayer.play(250);
    await settle(150);
    replayer.pause();
    seen.push(m.dataset.cursor);
    expect(seen).toEqual(['default', 'pointer', 'move']);
  });

  it('follows the current pointer in state mode when touch events are added', async () => {
    const { events, move } = recordPage('<div id="d"></div>');
    const touch = move(800, 'd', IncrementalSource.TouchMove, 5);
    const seen = [];
    const loaded = new Replayer([...events, move(100, 'd'), touch], {
      cursor: { mode: 'state' },
    });
    seen.push(mouseOf(loaded).classList.contains('touch-device'));
    const live = new Replayer([...events, move(100, 'd')], {
      cursor: { mode: 'state' },
    });
    live.pause(150);
    await settle();
    live.addEvent(touch);
    await settle();
    seen.push(mouseOf(live).classList.contains('touch-device'));
    expect(seen).toEqual([false, false]);
  });

  it('forgets the pen when replaying a finished recording', async () => {
    const { events, at, ids, move } = recordPage('<div id="d"></div>');
    const replayer = new Replayer(
      [
        ...events,
        move(100, 'd'),
        at(150, {
          source: IncrementalSource.MouseInteraction,
          type: MouseInteractions.MouseDown,
          id: ids.d,
          x: 20,
          y: 20,
          pointerType: 1, // pen
        }),
        move(200, 'd', IncrementalSource.MouseMove, 30),
      ],
      { cursor: { mode: 'state' } },
    );
    const finished = new Promise((r) => replayer.on('finish', r));
    replayer.play(180);
    await finished;
    const m = mouseOf(replayer);
    const seen = [m.dataset.pointer];
    replayer.pause(110);
    await settle();
    seen.push(m.dataset.pointer);
    expect(seen).toEqual(['pen', 'mouse']);
  });

  it('refreshes a stationary cursor after a sheet is adopted', async () => {
    const { events, ids, at, move } = recordPage(
      '<div id="d" class="c"></div>',
    );
    const adopt = (dt: number, styleId: number) =>
      at(dt, {
        source: IncrementalSource.AdoptedStyleSheet,
        id: ids.document,
        styleIds: [styleId],
        styles: [{ styleId, rules: [{ rule: '.c { cursor: pointer; }' }] }],
      });
    const replayer = new Replayer(
      [...events, move(100, 'd'), adopt(200, 1), adopt(300, 2)],
      { cursor: { mode: 'state' } },
    );
    replayer.pause(150);
    await settle();
    // jsdom ignores adopted sheets in computed style, so count the reads
    const w = replayer.iframe.contentWindow!;
    const read = vi.spyOn(w, 'getComputedStyle');
    const seen = [];
    replayer.pause(250); // a seek adopts the sheet synchronously
    await settle();
    seen.push(read.mock.calls.length);
    replayer.play(250); // playback adopts it from the timer
    await settle(150);
    replayer.pause();
    seen.push(read.mock.calls.length);
    expect(seen).toEqual([1, 2]);
  });

  it('shows the initial cursor after seeking before the first pointer event', async () => {
    const { events, move, interaction } = recordPage(
      '<div id="grab" style="cursor: grab"></div>',
    );
    const replayer = new Replayer(
      [
        ...events,
        move(100, 'grab'),
        interaction(150, 'grab', MouseInteractions.MouseDown),
        move(200, 'grab'),
      ],
      { cursor: { mode: 'state' } },
    );
    const m = mouseOf(replayer);
    const seen = [];
    replayer.pause(210);
    await settle();
    seen.push(m.dataset.cursor);
    replayer.pause(50);
    await settle();
    seen.push(m.dataset.cursor);
    replayer.pause(210);
    replayer.pause(50);
    await settle();
    seen.push(m.dataset.cursor);
    expect(seen).toEqual(['grabbing', 'default', 'default']);

    const touched = new Replayer(
      [...events, move(100, 'grab', IncrementalSource.TouchMove)],
      { cursor: { mode: 'state' } },
    );
    touched.pause(110);
    await settle();
    const ring = [mouseOf(touched).classList.contains('touch-device')];
    touched.pause(50);
    await settle();
    ring.push(mouseOf(touched).classList.contains('touch-device'));
    expect(ring).toEqual([true, false]);
  });

  it('reports the initial cursor when a seek resets a held cursor', async () => {
    const { events, move, interaction } = recordPage(
      '<div id="grab" style="cursor: grab"></div><div id="d"></div>',
    );
    const replayer = new Replayer(
      [
        ...events,
        move(100, 'grab'),
        interaction(150, 'grab', MouseInteractions.MouseDown),
        move(200, 'grab'),
        interaction(250, 'grab', MouseInteractions.MouseUp),
        move(300, 'd'),
      ],
      { cursor: { mode: 'state' } },
    );
    const changes: string[] = [];
    replayer.on('cursor-change', (s) =>
      changes.push((s as { cursor: string }).cursor),
    );
    for (const t of [210, 50, 310]) {
      replayer.pause(t);
      await settle();
    }
    expect(changes).toEqual(['grabbing', 'default']);
  });

  it('follows the hovered element into the page a checkout rebuilds', async () => {
    const { events, ids, at, move } = recordPage(
      '<style>.m { cursor: move; }</style><div id="a" style="cursor: pointer"></div>',
    );
    const start = events[0].timestamp;
    const checkout = events.map((e) => ({ ...e, timestamp: start + 200 }));
    const replayer = new Replayer(
      [
        ...events,
        move(100, 'a'),
        ...checkout,
        at(300, {
          source: IncrementalSource.Mutation,
          texts: [],
          attributes: [{ id: ids.a, attributes: { style: null, class: 'm' } }],
          removes: [],
          adds: [],
        }),
      ],
      { cursor: { mode: 'state' } },
    );
    // a seek starts from the checkout and drops the earlier move, so play
    // through it
    replayer.pause(150);
    await settle();
    expect(mouseOf(replayer).dataset.cursor).toBe('pointer');
    replayer.play(150);
    await settle(250);
    replayer.pause();
    expect(mouseOf(replayer).dataset.cursor).toBe('move');
  });

  it('shows the default arrow once the hovered element is removed', async () => {
    const { events, ids, at, move } = recordPage(
      '<div id="a" style="cursor: pointer"></div>',
    );
    const replayer = new Replayer(
      [
        ...events,
        move(100, 'a'),
        at(150, {
          source: IncrementalSource.Mutation,
          texts: [],
          attributes: [],
          adds: [],
          removes: [{ parentId: ids.body, id: ids.a }],
        }),
      ],
      { cursor: { mode: 'state' } },
    );
    const m = mouseOf(replayer);
    const seen = [];
    for (const t of [120, 160]) {
      replayer.pause(t);
      await settle();
      seen.push(m.dataset.cursor);
    }
    expect(seen).toEqual(['pointer', 'default']);
  });

  it('refreshes a stationary cursor when focus changes', async () => {
    const { events, move, interaction } = recordPage('<input id="i">');
    const replayer = new Replayer(
      [
        ...events,
        move(100, 'i'),
        interaction(200, 'i', MouseInteractions.Focus),
        interaction(300, 'i', MouseInteractions.Blur),
      ],
      { cursor: { mode: 'state' } },
    );
    // jsdom matches :focus but leaves :focus rules out of computed style, so
    // stand in for the cascade of an `input:focus { cursor: crosshair }` rule
    const win = replayer.iframe.contentWindow!;
    const computed = win.getComputedStyle.bind(win);
    win.getComputedStyle = (el: Element) =>
      el.matches(':focus')
        ? ({ cursor: 'crosshair' } as CSSStyleDeclaration)
        : computed(el);
    const m = mouseOf(replayer);
    const seen = [];
    for (const t of [150, 250, 350]) {
      replayer.pause(t);
      await settle();
      seen.push(m.dataset.cursor);
    }
    expect(seen).toEqual(['text', 'crosshair', 'text']);
  });

  it('removes the state mode image when switching to dot mode', async () => {
    const { events, ids, at, move } = recordPage(
      '<style id="s"></style><div id="d" class="c" style="cursor: grab"></div>',
    );
    const replayer = new Replayer(
      [
        ...events,
        move(100, 'd'),
        at(200, {
          source: IncrementalSource.StyleSheetRule,
          id: ids.s,
          adds: [{ rule: '.c { cursor: move !important; }', index: 0 }],
        }),
      ],
      { cursor: { mode: 'state' } },
    );
    const m = mouseOf(replayer);
    replayer.pause(150);
    await settle();
    expect(m.dataset.cursor).toBe('grab');
    const changes: string[] = [];
    replayer.on('cursor-change', (s) =>
      changes.push((s as { cursor: string }).cursor),
    );
    replayer.setConfig({ cursor: { mode: 'dot' } });
    replayer.pause(250);
    await settle();
    expect([m.dataset.cursor, m.style.getPropertyValue('--rr-cursor')]).toEqual(
      [undefined, ''],
    );
    expect(changes).toEqual([]);
    replayer.setConfig({ cursor: { mode: 'state' } });
    expect(m.dataset.cursor).toBe('grab');
  });

  it('sets the touch ring for the new mode when switching modes', async () => {
    const { events, move } = recordPage('<div id="d"></div>');
    const replayer = new Replayer([
      ...events,
      move(100, 'd'),
      move(800, 'd', IncrementalSource.TouchMove, 5),
    ]);
    const m = mouseOf(replayer);
    replayer.pause(150);
    await settle();
    const seen = [m.classList.contains('touch-device')];
    replayer.setConfig({ cursor: { mode: 'state' } });
    seen.push(m.classList.contains('touch-device'));
    replayer.setConfig({ cursor: { mode: 'dot' } });
    seen.push(m.classList.contains('touch-device'));
    expect(seen).toEqual([true, false, true]);
  });

  it('shows the current cursor from a pack set while paused', async () => {
    const { events, move } = recordPage(
      '<div id="d" style="cursor: pointer"></div>',
    );
    const pack = (url: string): CursorPack => ({
      name: url,
      resolve: () => ({ url, hotspot: [0, 0] }),
    });
    const replayer = new Replayer([...events, move(100, 'd')], {
      cursor: { mode: 'state', pack: pack('a.svg') },
    });
    const m = mouseOf(replayer);
    replayer.pause(150);
    await settle();
    replayer.setConfig({ cursor: { mode: 'state', pack: pack('b.svg') } });
    await settle();
    expect([m.dataset.cursor, m.style.getPropertyValue('--rr-cursor')]).toEqual(
      ['pointer', 'url("b.svg")'],
    );
  });

  it('restores dot mode when the cursor option is set to undefined', async () => {
    const { events, move } = recordPage(
      '<div id="d" style="cursor: pointer"></div>',
    );
    const replayer = new Replayer([...events, move(100, 'd')], {
      cursor: { mode: 'state' },
    });
    const m = mouseOf(replayer);
    replayer.pause(150);
    await settle();
    expect(m.dataset.cursor).toBe('pointer');
    replayer.setConfig({ cursor: undefined });
    expect([m.dataset.cursor, m.style.getPropertyValue('--rr-cursor')]).toEqual(
      [undefined, ''],
    );
  });

  it('takes a real mouse or pen at the last touch point after the emulated events', async () => {
    const { events, ids, at, move } = recordPage('<div id="d"></div>');
    const touch = (dt: number, type: MouseInteractions) =>
      at(dt, {
        source: IncrementalSource.MouseInteraction,
        type,
        id: ids.d,
        x: 10,
        y: 10,
      });
    const tap = (dt: number) => [
      touch(dt, MouseInteractions.TouchStart),
      touch(dt + 5, MouseInteractions.TouchEnd),
    ];
    // the mouse events a browser emulates after a tap; with pointer events
    // the recorder sees only the mousemove
    const emulated = (dt: number) => [
      move(dt, 'd'),
      touch(dt + 1, MouseInteractions.MouseDown),
      touch(dt + 2, MouseInteractions.MouseUp),
    ];
    const replayer = new Replayer(
      [
        ...events,
        ...tap(100),
        ...emulated(106),
        touch(200, MouseInteractions.MouseDown), // a real mouse
        ...tap(300),
        move(306, 'd'),
        move(400, 'd'), // a real mouse
        ...tap(500),
        at(506, {
          source: IncrementalSource.MouseInteraction,
          type: MouseInteractions.MouseDown,
          id: ids.d,
          x: 10,
          y: 10,
          pointerType: 1, // pen
        }),
      ],
      { cursor: { mode: 'state' } },
    );
    const m = mouseOf(replayer);
    const seen = [];
    for (const t of [110, 210, 310, 410, 510]) {
      replayer.pause(t);
      await settle();
      seen.push(m.dataset.pointer);
    }
    expect(seen).toEqual(['touch', 'mouse', 'touch', 'mouse', 'pen']);
  });

  it('does not take a touch without coordinates for one at the origin', async () => {
    const { events, ids, at, move } = recordPage('<div id="d"></div>');
    const replayer = new Replayer(
      [
        ...events,
        at(100, {
          source: IncrementalSource.MouseInteraction,
          type: MouseInteractions.TouchStart,
          id: ids.d,
        }),
        move(200, 'd', IncrementalSource.MouseMove, 0),
      ],
      { cursor: { mode: 'state' } },
    );
    replayer.pause(210);
    await settle();
    expect(mouseOf(replayer).dataset.pointer).toBe('mouse');
  });

  it('shows the known pointer when state mode is enabled while paused', async () => {
    const { events, ids, at, move } = recordPage('<div id="d"></div>');
    const replayer = new Replayer([
      ...events,
      move(100, 'd'),
      at(150, {
        source: IncrementalSource.MouseInteraction,
        type: MouseInteractions.MouseDown,
        id: ids.d,
        x: 10,
        y: 10,
        pointerType: 1, // pen
      }),
    ]);
    replayer.pause(160);
    await settle();
    const resolve = vi.fn<Parameters<CursorPack['resolve']>, null>(() => null);
    replayer.setConfig({
      cursor: { mode: 'state', pack: { name: 'spy', resolve } },
    });
    expect(resolve.mock.calls.map(([s]) => [s.pointerType, s.pressed])).toEqual(
      [['pen', true]],
    );
    expect(mouseOf(replayer).dataset.pointer).toBe('pen');
  });

  it('reports a touch as pressed while the finger is down', async () => {
    const { events, ids, at, move } = recordPage('<div id="d"></div>');
    const press = (dt: number, type: MouseInteractions, x: number) =>
      at(dt, {
        source: IncrementalSource.MouseInteraction,
        type,
        id: ids.d,
        x,
        y: x,
      });
    const resolve = vi.fn<Parameters<CursorPack['resolve']>, null>(() => null);
    const replayer = new Replayer(
      [
        ...events,
        move(100, 'd', IncrementalSource.MouseMove, 50),
        press(120, MouseInteractions.MouseDown, 50), // held into the touch
        press(150, MouseInteractions.TouchStart, 10),
        press(200, MouseInteractions.TouchEnd, 10),
      ],
      { cursor: { mode: 'state', pack: { name: 'spy', resolve } } },
    );
    const seen = [];
    for (const t of [130, 160, 210]) {
      replayer.pause(t);
      await settle();
      const [s] = resolve.mock.calls[resolve.mock.calls.length - 1];
      seen.push([s.pointerType, s.pressed]);
    }
    expect(seen).toEqual([
      ['mouse', true],
      ['touch', true],
      ['touch', false],
    ]);
  });

  it('refreshes a stationary cursor after an input changes its style', async () => {
    const { events, ids, at, move } = recordPage(
      '<style>input:checked { cursor: pointer; }</style><input id="c" type="checkbox">',
    );
    const replayer = new Replayer(
      [
        ...events,
        move(100, 'c'),
        at(200, {
          source: IncrementalSource.Input,
          id: ids.c,
          text: '',
          isChecked: true,
        }),
      ],
      { cursor: { mode: 'state' } },
    );
    const m = mouseOf(replayer);
    replayer.pause(150);
    await settle();
    const seen = [m.dataset.cursor];
    replayer.play(150);
    await settle(150);
    replayer.pause();
    seen.push(m.dataset.cursor);
    expect(seen).toEqual(['default', 'pointer']);
  });

  it('repaints when the image a pack picks changes', async () => {
    const { events, ids, at, move } = recordPage(
      '<div id="a" data-art="a.svg" style="cursor: pointer"></div><div id="b" data-art="b.svg" style="cursor: pointer"></div>',
    );
    const pack: CursorPack = {
      name: 'art',
      resolve: ({ target }) => ({
        url: target?.getAttribute('data-art') || 'none.svg',
        hotspot: [0, 0],
      }),
    };
    const replayer = new Replayer(
      [
        ...events,
        move(100, 'a'),
        at(200, {
          source: IncrementalSource.Mutation,
          texts: [],
          attributes: [{ id: ids.a, attributes: { 'data-art': 'c.svg' } }],
          removes: [],
          adds: [],
        }),
        move(300, 'b'),
      ],
      { cursor: { mode: 'state', pack } },
    );
    const m = mouseOf(replayer);
    const changes: string[] = [];
    const seen = [];
    for (const t of [150, 250, 350]) {
      replayer.pause(t);
      await settle();
      seen.push(m.style.getPropertyValue('--rr-cursor'));
    }
    replayer.on('cursor-change', () => changes.push('change'));
    replayer.pause(250);
    await settle();
    replayer.pause(350);
    await settle();
    expect(seen).toEqual(['url("a.svg")', 'url("c.svg")', 'url("b.svg")']);
    expect(changes).toEqual(['change', 'change']);
  });

  it('resolves nothing after the replayer is destroyed', async () => {
    const { events, ids, at, move } = recordPage(
      '<div id="d" style="cursor: pointer"></div>',
    );
    // style 2 never arrives, so the replayer keeps retrying the adoption
    const adopt = at(20, {
      source: IncrementalSource.AdoptedStyleSheet,
      id: ids.document,
      styleIds: [1, 2],
      styles: [{ styleId: 1, rules: [] }],
    });
    const destroyed = async (pending: boolean) => {
      const resolve = vi.fn<Parameters<CursorPack['resolve']>, null>(
        () => null,
      );
      const root = document.createElement('div');
      document.body.appendChild(root);
      const replayer = new Replayer([...events, adopt, move(100, 'd')], {
        root,
        cursor: { mode: 'state', pack: { name: 'spy', resolve } },
      });
      const changes: unknown[] = [];
      replayer.on('cursor-change', (s) => changes.push(s));
      replayer.pause(150);
      await settle();
      replayer.pause(50); // schedules the reset to the arrow
      if (!pending) await settle(50); // between retries
      resolve.mockClear();
      changes.length = 0;
      replayer.destroy();
      await settle(150); // past a retry of the adoption
      return [resolve.mock.calls.length, changes.length];
    };
    expect([await destroyed(true), await destroyed(false)]).toEqual([
      [0, 0],
      [0, 0],
    ]);
  });

  it('hides the image over cursor: none', async () => {
    const { events, move } = recordPage(
      '<div id="d" style="cursor: none"></div>',
    );
    const replayer = new Replayer([...events, move(100, 'd')], {
      cursor: { mode: 'state' },
    });
    const m = mouseOf(replayer);
    replayer.pause(150);
    await settle();
    expect([m.dataset.cursor, m.style.getPropertyValue('--rr-cursor')]).toEqual(
      ['none', 'none'],
    );
  });

  describe('round 2', () => {
    const spyPack = () => {
      const resolve = vi.fn<Parameters<CursorPack['resolve']>, null>(
        () => null,
      );
      return { resolve, pack: { name: 'spy', resolve } };
    };
    const last = (resolve: ReturnType<typeof spyPack>['resolve']) =>
      resolve.mock.calls[resolve.mock.calls.length - 1][0];

    it('ends a press released over a node a seek adds', async () => {
      const { events, ids, at, move, interaction } = recordPage(
        '<div id="grab" style="cursor: grab"></div>',
      );
      const { resolve, pack } = spyPack();
      const replayer = new Replayer(
        [
          ...events,
          move(100, 'grab'),
          interaction(150, 'grab', MouseInteractions.MouseDown),
          at(200, {
            source: IncrementalSource.Mutation,
            texts: [],
            attributes: [],
            removes: [],
            adds: [
              {
                parentId: ids.body,
                nextId: null,
                node: {
                  type: 2, // element
                  tagName: 'div',
                  attributes: { style: 'cursor: grab' },
                  childNodes: [],
                  id: 1000,
                },
              },
            ],
          }),
          at(250, {
            source: IncrementalSource.MouseInteraction,
            type: MouseInteractions.MouseUp,
            id: 1000,
            x: 10,
            y: 10,
          }),
        ],
        { cursor: { mode: 'state', pack } },
      );
      replayer.pause(300);
      await settle();
      expect(last(resolve).pressed).toBe(false);
      expect(mouseOf(replayer).dataset.cursor).toBe('grab');
    });

    it('keeps a lifted finger lifted when its last moves arrive late', async () => {
      const { events, ids, at } = recordPage('<div id="d"></div>');
      const touch = (dt: number, type: MouseInteractions) =>
        at(dt, {
          source: IncrementalSource.MouseInteraction,
          type,
          id: ids.d,
          x: 10,
          y: 10,
        });
      const { resolve, pack } = spyPack();
      const replayer = new Replayer(
        [
          ...events,
          touch(100, MouseInteractions.TouchStart),
          touch(150, MouseInteractions.TouchEnd),
          // the batch holding the moves before the TouchEnd
          at(160, {
            source: IncrementalSource.TouchMove,
            positions: [{ x: 12, y: 12, id: ids.d, timeOffset: -20 }],
          }),
          // a real mouse where that late move was
          at(300, {
            source: IncrementalSource.MouseInteraction,
            type: MouseInteractions.MouseDown,
            id: ids.d,
            x: 12,
            y: 12,
          }),
        ],
        { cursor: { mode: 'state', pack } },
      );
      const seen = [];
      for (const t of [170, 310]) {
        replayer.pause(t);
        await settle();
        seen.push([last(resolve).pointerType, last(resolve).pressed]);
      }
      expect(seen).toEqual([
        ['touch', false],
        ['mouse', true],
      ]);
    });

    it('takes a mouse press at the point of a tap its click completed', async () => {
      const { events, ids, at, move } = recordPage('<div id="d"></div>');
      const touch = (dt: number, type: MouseInteractions, extra = {}) =>
        at(dt, {
          source: IncrementalSource.MouseInteraction,
          type,
          id: ids.d,
          x: 10,
          y: 10,
          ...extra,
        });
      const replayer = new Replayer(
        [
          ...events,
          // what a recorder with pointer events sees for a tap
          touch(100, MouseInteractions.TouchStart),
          touch(105, MouseInteractions.TouchEnd),
          move(106, 'd'),
          touch(107, MouseInteractions.Click, { pointerType: 2 }),
          touch(2000, MouseInteractions.MouseDown), // a real mouse
        ],
        { cursor: { mode: 'state' } },
      );
      replayer.pause(2010);
      await settle();
      expect(mouseOf(replayer).dataset.pointer).toBe('mouse');
    });

    it('follows every move of a batch when seeking', async () => {
      const { events, ids, at } = recordPage('<div id="d"></div>');
      const touch = (dt: number, type: MouseInteractions) =>
        at(dt, {
          source: IncrementalSource.MouseInteraction,
          type,
          id: ids.d,
          x: 10,
          y: 10,
        });
      const replayer = new Replayer(
        [
          ...events,
          touch(100, MouseInteractions.TouchStart),
          touch(105, MouseInteractions.TouchEnd),
          // the emulated move, then a real one at the same point
          at(120, {
            source: IncrementalSource.MouseMove,
            positions: [
              { x: 10, y: 10, id: ids.d, timeOffset: -10 },
              { x: 10, y: 10, id: ids.d, timeOffset: 0 },
            ],
          }),
        ],
        { cursor: { mode: 'state' } },
      );
      replayer.pause(130);
      await settle();
      expect(mouseOf(replayer).dataset.pointer).toBe('mouse');
    });

    it('drops the touch ring for a pointer change without a position', async () => {
      const { events, ids, at, move } = recordPage('<div id="d"></div>');
      const replayer = new Replayer(
        [
          ...events,
          move(100, 'd', IncrementalSource.TouchMove),
          at(150, {
            source: IncrementalSource.MouseInteraction,
            type: MouseInteractions.ContextMenu,
            id: ids.d,
            x: 10,
            y: 10,
            pointerType: 1, // pen
          }),
        ],
        { cursor: { mode: 'state' } },
      );
      const m = mouseOf(replayer);
      replayer.pause(110);
      await settle();
      const seen = [m.classList.contains('touch-device')];
      replayer.pause(160);
      await settle();
      seen.push(m.classList.contains('touch-device'));
      expect(seen).toEqual([true, false]);
    });

    it('shows the arrow when the latest pointer target is missing', async () => {
      const { events, at, move } = recordPage(
        '<div id="a" style="cursor: pointer"></div>',
      );
      const replayer = new Replayer(
        [
          ...events,
          move(100, 'a'),
          at(200, {
            source: IncrementalSource.MouseMove,
            positions: [{ x: 5, y: 5, id: 999, timeOffset: 0 }],
          }),
        ],
        { cursor: { mode: 'state' } },
      );
      const m = mouseOf(replayer);
      replayer.pause(110);
      await settle();
      const seen = [m.dataset.cursor];
      replayer.pause(210);
      await settle();
      seen.push(m.dataset.cursor);
      expect(seen).toEqual(['pointer', 'default']);
    });

    it('does not look up text at the origin for an interaction without coordinates', async () => {
      const { events, ids, at, move } = recordPage(
        '<div id="d" style="cursor: auto"></div>',
      );
      const replayer = new Replayer(
        [
          ...events,
          move(100, 'd'),
          at(150, {
            source: IncrementalSource.MouseInteraction,
            type: MouseInteractions.Click,
            id: ids.d,
          }),
        ],
        { cursor: { mode: 'state' } },
      );
      replayer.pause(50);
      await settle();
      const doc = replayer.iframe.contentDocument!;
      const lookup = vi.fn(() => null);
      (doc as unknown as { caretRangeFromPoint: unknown }).caretRangeFromPoint =
        lookup;
      replayer.pause(160);
      await settle();
      expect(lookup).not.toHaveBeenCalled();
    });

    it('reports a hotspot change from a pack that reuses its array', async () => {
      const { events, move } = recordPage(
        '<div id="a" style="cursor: pointer"></div><div id="b" style="cursor: pointer"></div>',
      );
      const hotspot: [number, number] = [0, 0];
      const pack: CursorPack = {
        name: 'reuse',
        resolve: ({ target }) => {
          hotspot[0] = target?.id === 'b' ? 5 : 0;
          return { url: 'x.svg', hotspot };
        },
      };
      const replayer = new Replayer(
        [...events, move(100, 'a'), move(200, 'b')],
        { cursor: { mode: 'state', pack } },
      );
      replayer.pause(110);
      await settle();
      const changes: unknown[] = [];
      replayer.on('cursor-change', (s) => changes.push(s));
      replayer.pause(210);
      await settle();
      expect(changes).toHaveLength(1);
    });

    it('resolves a cursor option set during a seek after its Flush', async () => {
      const { events, ids, at, move } = recordPage(
        '<style id="s"></style><div id="d" class="c"></div>',
      );
      const rule = at(200, {
        source: IncrementalSource.StyleSheetRule,
        id: ids.s,
        adds: [{ rule: '.c { cursor: pointer; }', index: 0 }],
      });
      const replayer = new Replayer([...events, move(100, 'd'), rule]);
      replayer.pause(150);
      await settle();
      const { resolve, pack } = spyPack();
      replayer.on('event-cast', (e) => {
        if (e === rule) replayer.setConfig({ cursor: { mode: 'state', pack } });
      });
      replayer.pause(250);
      await settle();
      expect(resolve.mock.calls.map(([s]) => s.cursor)).toEqual(['pointer']);
    });
  });

  describe('round 3', () => {
    it('takes the pointer from before a checkout when seeking past it', async () => {
      const { events, ids, at, move } = recordPage(
        '<div id="grab" style="cursor: grab"></div>',
      );
      const start = events[0].timestamp;
      const checkout = events.map((e) => ({ ...e, timestamp: start + 200 }));
      const replayer = new Replayer(
        [
          ...events,
          move(100, 'grab'),
          at(150, {
            source: IncrementalSource.MouseInteraction,
            type: MouseInteractions.MouseDown,
            id: ids.grab,
            x: 10,
            y: 10,
            pointerType: 1, // pen
          }),
          ...checkout,
          move(300, 'grab'),
        ],
        { cursor: { mode: 'state' } },
      );
      replayer.pause(310);
      await settle();
      const m = mouseOf(replayer);
      expect([m.dataset.pointer, m.dataset.cursor]).toEqual([
        'pen',
        'grabbing',
      ]);
    });

    it('resolves an interaction on a node a seek adds', async () => {
      const { events, ids, at, move } = recordPage(
        '<div id="grab" style="cursor: grab"></div>',
      );
      const replayer = new Replayer(
        [
          ...events,
          move(100, 'grab'),
          at(200, {
            source: IncrementalSource.Mutation,
            texts: [],
            attributes: [],
            removes: [],
            adds: [
              {
                parentId: ids.body,
                nextId: null,
                node: {
                  type: 2, // element
                  tagName: 'div',
                  attributes: { style: 'cursor: crosshair' },
                  childNodes: [],
                  id: 1000,
                },
              },
            ],
          }),
          at(250, {
            source: IncrementalSource.MouseInteraction,
            type: MouseInteractions.MouseUp,
            id: 1000,
            x: 10,
            y: 10,
          }),
        ],
        { cursor: { mode: 'state' } },
      );
      replayer.pause(300);
      await settle();
      expect(mouseOf(replayer).dataset.cursor).toBe('crosshair');
    });

    it('resolves late events from several tasks once per frame', async () => {
      const { events, at, move } = recordPage(
        '<div id="d" style="cursor: pointer"></div>',
      );
      const replayer = new Replayer([...events, move(100, 'd')], {
        cursor: { mode: 'state' },
      });
      replayer.pause(500);
      await settle();
      const w = replayer.iframe.contentWindow!;
      const read = vi.spyOn(w, 'getComputedStyle');
      const frames: FrameRequestCallback[] = [];
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) =>
        frames.push(cb),
      );
      vi.stubGlobal('cancelAnimationFrame', () => undefined);
      for (let i = 0; i < 5; i++) {
        replayer.addEvent(
          at(200 + i, {
            source: IncrementalSource.Mutation,
            texts: [],
            attributes: [],
            removes: [],
            adds: [],
          }),
        );
        await new Promise((r) => setTimeout(r));
      }
      const before = read.mock.calls.length;
      frames.splice(0).forEach((cb) => cb(0));
      await new Promise((r) => setTimeout(r));
      vi.unstubAllGlobals();
      expect([before, read.mock.calls.length]).toEqual([0, 1]);
    });

    it('shows a late pointer change added while paused', async () => {
      const { events, ids, at, move } = recordPage(
        '<div id="d"></div><div id="p" style="cursor: pointer"></div>',
      );
      const replayer = new Replayer(
        [...events, move(100, 'd', IncrementalSource.TouchMove)],
        { cursor: { mode: 'state' } },
      );
      const m = mouseOf(replayer);
      replayer.pause(500);
      await settle();
      const seen = [m.classList.contains('touch-device')];
      replayer.addEvent(
        at(200, {
          source: IncrementalSource.MouseInteraction,
          type: MouseInteractions.ContextMenu,
          id: ids.d,
          x: 50,
          y: 50,
          pointerType: 1, // pen
        }),
      );
      replayer.addEvent(move(300, 'p', IncrementalSource.MouseMove, 60));
      await settle();
      seen.push(m.classList.contains('touch-device'));
      expect([...seen, m.dataset.cursor]).toEqual([true, false, 'pointer']);
    });

    it('keeps the finished cursor when a stall holds back the restart', async () => {
      const { events, at, ids, move } = recordPage('<div id="d"></div>');
      const replayer = new Replayer(
        [
          ...events,
          move(100, 'd'),
          at(150, {
            source: IncrementalSource.MouseInteraction,
            type: MouseInteractions.MouseDown,
            id: ids.d,
            x: 20,
            y: 20,
            pointerType: 1, // pen
          }),
        ],
        { cursor: { mode: 'state' } },
      );
      const finished = new Promise((r) => replayer.on('finish', r));
      replayer.play(140);
      await finished;
      replayer.addStallController({
        registerEvent: () => undefined,
        stallOnPlay: () => true,
        stallOnPause: () => false,
        isStallMarker: () => false,
      });
      replayer.play();
      await settle();
      expect(mouseOf(replayer).dataset.pointer).toBe('pen');
    });
  });

  it('centres the click ripple on the tap in touch mode', () => {
    document.head.innerHTML = `<style>${fs.readFileSync(
      path.resolve(__dirname, '../../src/replay/styles/style.css'),
      'utf8',
    )}</style>`;
    // jsdom has no layout, so add up the cascaded offsets from the mouse's
    // left edge, which sits on the pointer, to the ripple's centre
    const centre = (classes: string) => {
      document.body.innerHTML = `<div class="${classes}"><span class="replayer-mouse__ripple"></span></div>`;
      const mouse = getComputedStyle(document.body.firstElementChild!);
      const ripple = getComputedStyle(document.querySelector('span')!);
      const px = (css: string, unset?: 0) => {
        const length = cssLength(css);
        if (length.kind === 'pixels') return length.value;
        if (css === '' && unset === 0) return 0;
        throw new Error(`unresolved length ${JSON.stringify(css)}`);
      };
      const border =
        mouse.borderLeftStyle === 'solid' ? px(mouse.borderLeftWidth) : 0;
      return [
        px(mouse.marginLeft, 0) +
          border +
          px(ripple.left) +
          px(ripple.width) / 2,
        px(mouse.marginTop, 0) +
          border +
          px(ripple.top) +
          px(ripple.height) / 2,
      ];
    };
    const seen = [
      centre('replayer-mouse active'),
      centre('replayer-mouse touch-device active'),
    ];
    document.head.innerHTML = '';
    expect(seen).toEqual([
      [0, 0],
      [0, 0],
    ]);
  });

  it('animates both click rings outwards, the light one just behind', () => {
    document.head.innerHTML = `<style>${fs.readFileSync(
      path.resolve(__dirname, '../../src/replay/styles/style.css'),
      'utf8',
    )}</style>`;
    document.body.innerHTML =
      '<div class="replayer-mouse active replayer-mouse--rippling"><span class="replayer-mouse__ripple"></span><span class="replayer-mouse__ripple"></span></div>';
    const [dark, light] = Array.from(document.querySelectorAll('span')).map(
      (ring) => getComputedStyle(ring).animation,
    );
    const rules = Array.from(document.styleSheets[0].cssRules);
    const keyframes = rules.find(
      (r) => (r as CSSKeyframesRule).name === 'click-ripple',
    ) as CSSKeyframesRule | undefined;
    if (!keyframes) throw new Error('no click-ripple keyframes');
    const frame = (key: string) => {
      // jsdom's keyframes rule has no findRule
      const f = (Array.from(keyframes.cssRules) as CSSKeyframeRule[]).find(
        (r) => r.keyText === key,
      );
      if (!f) throw new Error(`no ${key} frame in click-ripple`);
      return [f.style.transform, f.style.opacity, f.style.filter];
    };
    document.head.innerHTML = '';
    document.body.innerHTML = '';
    expect([dark, light]).toEqual([
      'click-ripple 0.5s linear 1',
      'click-ripple 0.5s linear 0.06s 1 backwards',
    ]);
    expect([frame('from'), frame('to')]).toEqual([
      ['scale(0.33)', '1', 'blur(0)'],
      ['scale(1)', '0', 'blur(2px)'],
    ]);
  });

  it('switches the click effect through setConfig', () => {
    const replayer = new Replayer(recordPage('<div></div>').events);
    const m = mouseOf(replayer);
    const rings = () => m.querySelectorAll('.replayer-mouse__ripple').length;
    const seen = [rings()];
    replayer.setConfig({ cursor: { click: 'ripple' } });
    seen.push(rings());
    replayer.setConfig({ cursor: { click: 'ripple', mode: 'state' } });
    seen.push(rings());
    replayer.setConfig({ cursor: { mode: 'state' } });
    seen.push(rings());
    expect(seen).toEqual([0, 2, 2, 0]);
  });

  it('removes the ripple when the cursor option is set to undefined', () => {
    const replayer = new Replayer(recordPage('<div></div>').events, {
      cursor: { click: 'ripple' },
    });
    const m = mouseOf(replayer);
    replayer.setConfig({ cursor: undefined });
    expect(m.querySelectorAll('.replayer-mouse__ripple')).toHaveLength(0);
  });

  it('ripples only for a recorded click', async () => {
    const { events, move, interaction } = recordPage('<div id="d"></div>');
    const replayer = new Replayer([
      ...events,
      move(100, 'd'),
      interaction(150, 'd', MouseInteractions.Click),
      move(200, 'd'),
    ]);
    document.head.innerHTML = ringStyles();
    const m = mouseOf(replayer);
    const animations = () =>
      Array.from(m.querySelectorAll('.replayer-mouse__ripple')).map(
        (ring) => getComputedStyle(ring).animation.split(' ')[0] || 'none',
      );
    replayer.play(140);
    await settle(60);
    replayer.pause();
    replayer.setConfig({ cursor: { click: 'ripple' } });
    const seen = [animations()];
    replayer.play(140);
    await settle(60);
    replayer.pause();
    seen.push(animations());
    m.lastElementChild!.dispatchEvent(new Event('animationend'));
    seen.push(animations());
    document.head.innerHTML = '';
    expect(seen).toEqual([
      ['none', 'none'],
      ['click-ripple', 'click-ripple'],
      ['none', 'none'],
    ]);
  });

  it('ripples only with the rings the last configuration installed', async () => {
    const { events, move, interaction } = recordPage('<div id="d"></div>');
    const cursor: { click: 'contract' | 'ripple' } = { click: 'contract' };
    const replayer = new Replayer(
      [
        ...events,
        move(100, 'd'),
        interaction(150, 'd', MouseInteractions.Click),
        move(200, 'd'),
      ],
      { cursor },
    );
    // changed in place, without setConfig
    cursor.click = 'ripple';
    const m = mouseOf(replayer);
    replayer.play(140);
    await settle(60);
    replayer.pause();
    expect([
      m.classList.contains('replayer-mouse--rippling'),
      m.querySelectorAll('.replayer-mouse__ripple').length,
    ]).toEqual([false, 0]);
  });
});
