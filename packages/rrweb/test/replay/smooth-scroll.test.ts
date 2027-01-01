import * as fs from 'fs';
import * as path from 'path';
import { vi } from 'vitest';
import type * as puppeteer from 'puppeteer';
import { EventType, IncrementalSource, MouseInteractions } from '@rrweb/types';
import type { eventWithTime, fullSnapshotEvent } from '@rrweb/types';
import { nextScroll } from '../../src/replay/smooth-scroll';
import { launchPuppeteer } from '../utils';

const T = 1_000_000;

const at = (t: number, data: object) =>
  ({
    type: EventType.IncrementalSnapshot,
    timestamp: T + t,
    data,
  } as eventWithTime);

const scroll = (t: number, y: number, id = 1, x = 0) =>
  at(t, { source: IncrementalSource.Scroll, id, x, y });

const click = (t: number) =>
  at(t, {
    source: IncrementalSource.MouseInteraction,
    type: MouseInteractions.Click,
    id: 5,
    x: 1,
    y: 1,
  });

const custom = (t: number, tag = 'pause') =>
  ({
    type: EventType.Custom,
    timestamp: T + t,
    data: { tag, payload: {} },
  } as eventWithTime);
const mutation = (t: number, changes: object) =>
  at(t, {
    source: IncrementalSource.Mutation,
    texts: [],
    attributes: [],
    removes: [],
    adds: [],
    ...changes,
  });

const el = (
  id: number,
  tagName: string,
  style = '',
  childNodes: object[] = [],
  attributes = {},
) => ({
  type: 2,
  id,
  tagName,
  attributes: { style, ...attributes },
  childNodes,
});

const doc = (id: number, body: object[], htmlStyle = '') => ({
  type: 0,
  id,
  childNodes: [
    { type: 1, id: id + 1, name: 'html', publicId: '', systemId: '' },
    el(id + 2, 'html', htmlStyle, [
      el(id + 3, 'head'),
      el(id + 4, 'body', 'margin: 0', body),
    ]),
  ],
});

const snapshot = (body: object[], htmlStyle?: string, t = 1) =>
  ({
    type: EventType.FullSnapshot,
    timestamp: T + t,
    data: {
      node: doc(1, body, htmlStyle),
      initialOffset: { top: 0, left: 0 },
    },
  } as unknown as eventWithTime);

const page = (body: object[], htmlStyle?: string) => [
  {
    type: EventType.Meta,
    timestamp: T,
    data: { href: 'http://rrweb.test/', width: 800, height: 600 },
  } as eventWithTime,
  snapshot(body, htmlStyle),
];

/** 0px tall until the test lets it load, then 2000px. */
const image = (id: number) =>
  el(id, 'img', 'display: block', [], { src: 'http://rrweb.test/tall.svg' });

describe('nextScroll', () => {
  const events = [scroll(0, 0), scroll(100, 5, 2), scroll(400, 50)];

  it('finds the next scroll of the same target up to 400ms away', () => {
    expect(nextScroll(events, 1, T)).toEqual({ t: T + 400, x: 0, y: 50 });
    expect(nextScroll([events[0], scroll(401, 50)], 1, T)).toBeUndefined();
    // it does not look further
    const late = scroll(900, 60);
    const look = vi.fn(() => false);
    const past = [events[0], scroll(401, 50), late];
    expect(nextScroll(past, 1, T, look)).toBeUndefined();
    expect(look).not.toHaveBeenCalledWith(late);
  });

  it('stops at a new page, which reuses the node ids', () => {
    const navigated = [events[0], snapshot([], '', 200), events[2]];
    expect(nextScroll(navigated, 1, T)).toBeUndefined();
  });

  it('stops at a stall marker recorded together with the first scroll', () => {
    const marker = { ...click(0), type: EventType.Custom } as eventWithTime;
    const stalled = [events[0], marker, events[2]];
    const isMarker = (e: eventWithTime) => e === marker;
    expect(nextScroll(stalled, 1, T, isMarker)).toBeUndefined();
    expect(nextScroll(stalled, 1, T)).toBeDefined();
  });

  it('takes a mutation that was recorded without its lists or a node', () => {
    const bare = at(200, { source: IncrementalSource.Mutation });
    const damaged = mutation(300, {
      adds: [{ parentId: 5, nextId: null }, null],
      removes: [null],
    });
    expect(
      nextScroll([events[0], bare, damaged, events[2]], 1, T),
    ).toBeDefined();
  });

  it('stops at a click, which may have caused the scroll', () => {
    expect(
      nextScroll([events[0], click(390), events[2]], 1, T),
    ).toBeUndefined();
  });
});

describe('nextScroll around a moved element', () => {
  it.each([
    { adds: [{ parentId: 5, nextId: null, node: el(1, 'div') }] },
    { removes: [{ parentId: 5, id: 1 }] },
    // a page scrolls under the id of its document
    { adds: [{ parentId: 1, nextId: null, node: el(30, 'html') }] },
  ])('stops where the page resets its scroll', (changes) => {
    const moved = [scroll(0, 600), mutation(200, changes), scroll(300, 0)];
    expect(nextScroll(moved, 1, T)).toBeUndefined();
    // another element's scroll goes on
    expect(
      nextScroll([scroll(0, 600, 2), moved[1], scroll(300, 0, 2)], 2, T),
    ).toBeDefined();
  });
});

describe('smoothScroll', () => {
  vi.setConfig({ testTimeout: 20_000, hookTimeout: 30_000 });
  let browser: puppeteer.Browser;
  let code: string;
  let tab: puppeteer.Page;
  let loadImages: () => void;
  let errors: unknown[];

  beforeAll(async () => {
    browser = await launchPuppeteer();
    code = fs.readFileSync(
      path.resolve(__dirname, '../../dist/rrweb.umd.cjs'),
      'utf8',
    );
  });
  afterAll(async () => browser.close());

  beforeEach(async () => {
    tab = await browser.newPage();
    errors = [];
    tab.on('pageerror', (error) => errors.push(error));
    const images = new Promise<void>((resolve) => (loadImages = resolve));
    await tab.setRequestInterception(true);
    tab.on('request', (request) => {
      if (!request.url().endsWith('.svg'))
        return void request.respond({
          contentType: 'text/html',
          body: '<body></body>',
        });
      void images.then(() =>
        request.respond({
          contentType: 'image/svg+xml',
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="2000"/>',
        }),
      );
    });
    await tab.goto('http://rrweb.test/');
    await tab.evaluate(code);
  });
  afterEach(async () => {
    await tab.close();
    expect(errors).toEqual([]);
  });

  const replay = (
    events: eventWithTime[],
    config: object = { smoothScroll: true },
  ) =>
    tab.evaluate(`
      var replayer = new rrweb.Replayer(${JSON.stringify(events)}, {
        showWarning: false,
        ...${JSON.stringify(config)},
      });
      var win = replayer.iframe.contentWindow;
      var node = (id) => replayer.getMirror().getNode(id);
      var settled = () => new Promise((resolve) => setTimeout(resolve, 500));
      0;
    `);
  /** Lets the images load after the replayer first checked its positions. */
  const afterLoad = async (position = 'win.scrollY') => {
    await tab.evaluate('settled()');
    loadImages();
    return tab.evaluate(`
      (async () => {
        const images = [...win.document.images];
        await Promise.all(images.map((image) => image.decode()));
        await settled();
        return ${position};
      })()
    `);
  };
  const positionsUntil = (time: number) =>
    tab.evaluate(`
      (async () => {
        const seen = [];
        while (replayer.getCurrentTime() < ${time}) {
          seen.push(win.scrollY);
          await new Promise(requestAnimationFrame);
        }
        return seen;
      })()
    `) as Promise<number[]>;

  it('glides between scrolls up to 400ms apart and jumps between others', async () => {
    await replay([
      ...page([el(10, 'div', 'height: 9000px')]),
      scroll(100, 1000),
      scroll(500, 2000),
      scroll(1000, 4000),
      scroll(1300, 4000),
    ]);
    await tab.evaluate('replayer.play(50)');
    const seen = await positionsUntil(1200);
    const between = (from: number, to: number) =>
      seen.filter((y) => y > from && y < to);
    expect(between(1000, 2000).length).toBeGreaterThan(3);
    expect(between(2000, 4000)).toEqual([]);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(seen[seen.length - 1]).toBe(4000);
  });

  it('keeps the page where the recording is at each frame', async () => {
    await replay([
      ...page([el(10, 'div', 'height: 9000px')]),
      scroll(100, 1000),
      scroll(500, 5000),
      scroll(1000, 5000),
    ]);
    const late = (await tab.evaluate(`
      (async () => {
        replayer.play(50);
        const late = [];
        while (replayer.getCurrentTime() < 480) {
          await new Promise(requestAnimationFrame);
          const t = replayer.getCurrentTime();
          if (t > 150) late.push(Math.abs(win.scrollY - Math.min(t, 500) * 10));
        }
        return late;
      })()
    `)) as number[];
    expect(late.length).toBeGreaterThan(5);
    // 10px is 1ms, and a frame is 8ms or more
    expect(Math.max(...late)).toBeLessThan(10);
  });

  it('glides to a scroll that arrives during a live replay', async () => {
    await replay(page([el(10, 'div', 'height: 9000px')]), {
      smoothScroll: true,
      liveMode: true,
    });
    const seen = (await tab.evaluate(`
      (async () => {
        const start = Date.now();
        const add = (event, t) =>
          replayer.addEvent({ ...event, timestamp: start + t });
        replayer.startLive(start - 200);
        add(${JSON.stringify(
          snapshot([el(10, 'div', 'height: 9000px')]),
        )}, -200);
        add(${JSON.stringify(scroll(0, 1000))}, 0);
        await new Promise((resolve) => setTimeout(resolve, 250));
        add(${JSON.stringify(scroll(0, 2000))}, 300);
        const seen = [];
        while (Date.now() - start < 800) {
          seen.push(win.scrollY);
          await new Promise(requestAnimationFrame);
        }
        return seen;
      })()
    `)) as number[];
    const between = new Set(seen.filter((y) => y > 1000 && y < 2000));
    expect(between.size).toBeGreaterThan(3);
    expect(seen[seen.length - 1]).toBe(2000);
  });

  it('does not start towards a scroll before a click that arrives after it', async () => {
    await replay(page([el(10, 'div', 'height: 9000px')]), {
      smoothScroll: true,
      liveMode: true,
    });
    const seen = (await tab.evaluate(`
      (async () => {
        const start = Date.now();
        const add = (event, t) =>
          replayer.addEvent({ ...event, timestamp: start + t });
        replayer.startLive(start - 200);
        add(${JSON.stringify(
          snapshot([el(10, 'div', 'height: 9000px')]),
        )}, -200);
        add(${JSON.stringify(scroll(0, 1000))}, 0);
        // it runs 200ms behind, so this is past the first scroll
        await new Promise((resolve) => setTimeout(resolve, 300));
        add(${JSON.stringify(scroll(0, 2000))}, 390);
        add(${JSON.stringify(click(0))}, 380);
        const seen = [];
        while (Date.now() - start < 800) {
          seen.push(win.scrollY);
          await new Promise(requestAnimationFrame);
        }
        return seen;
      })()
    `)) as number[];
    expect([...new Set(seen)]).toEqual([1000, 2000]);
  });

  it('goes back when a click arrives after the glide began', async () => {
    await replay(page([el(10, 'div', 'height: 9000px')]), {
      smoothScroll: true,
      liveMode: true,
    });
    const [onItsWay, atClick] = (await tab.evaluate(`
      (async () => {
        const start = Date.now();
        const add = (event, t) =>
          replayer.addEvent({ ...event, timestamp: start + t });
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        replayer.startLive(start - 300);
        add(${JSON.stringify(
          snapshot([el(10, 'div', 'height: 9000px')]),
        )}, -300);
        add(${JSON.stringify(scroll(0, 1000))}, 0);
        add(${JSON.stringify(scroll(0, 5000))}, 390);
        // past the check that follows the first scroll
        await wait(550);
        const onItsWay = win.scrollY;
        add(${JSON.stringify(click(0))}, 380);
        await wait(100);
        return [onItsWay, win.scrollY];
      })()
    `)) as number[];
    expect(onItsWay).toBeGreaterThan(1000);
    expect(atClick).toBe(1000);
  });

  it('does not turn back for a scroll that arrives too late', async () => {
    await replay(page([el(10, 'div', 'height: 9000px')]), {
      smoothScroll: true,
      liveMode: true,
    });
    const seen = (await tab.evaluate(`
      (async () => {
        const start = Date.now();
        const add = (event, t) =>
          replayer.addEvent({ ...event, timestamp: start + t });
        replayer.startLive(start - 300);
        add(${JSON.stringify(
          snapshot([el(10, 'div', 'height: 9000px')]),
        )}, -300);
        add(${JSON.stringify(scroll(0, 1000))}, 0);
        add(${JSON.stringify(mutation(0, {}))}, 200);
        add(${JSON.stringify(scroll(0, 5000))}, 390);
        await new Promise((resolve) => setTimeout(resolve, 530));
        const seen = [win.scrollY];
        add(${JSON.stringify(scroll(0, 1200))}, 100);
        while (Date.now() < start + 800) {
          await new Promise(requestAnimationFrame);
          seen.push(win.scrollY);
        }
        return seen;
      })()
    `)) as number[];
    expect(seen[0]).toBeGreaterThan(1200);
    expect(seen.at(-1)).toBe(5000);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
  });

  it('does not turn back either when nothing is scheduled to play', async () => {
    await replay(page([el(10, 'div', 'height: 9000px')]), {
      smoothScroll: true,
      liveMode: true,
    });
    const end = await tab.evaluate(`
      (async () => {
        const start = Date.now();
        const add = (event, t) =>
          replayer.addEvent({ ...event, timestamp: start + t });
        replayer.startLive(start - 300);
        // from here on, each is in the past when it arrives
        await new Promise((resolve) => setTimeout(resolve, 300));
        add(${JSON.stringify(
          snapshot([el(10, 'div', 'height: 9000px')]),
        )}, -300);
        add(${JSON.stringify(scroll(0, 1000))}, -200);
        add(${JSON.stringify(mutation(0, {}))}, -50);
        add(${JSON.stringify(scroll(0, 500))}, -100);
        await settled();
        return win.scrollY;
      })()
    `);
    expect(end).toBe(1000);
  });

  it('seeks at once when the page has CSS smooth scrolling', async () => {
    const smooth = 'scroll-behavior: smooth';
    await replay([
      ...page(
        [
          el(10, 'div', `height: 300px; overflow: scroll; ${smooth}`, [
            el(11, 'div', 'height: 9000px'),
          ]),
          el(12, 'div', 'height: 9000px'),
        ],
        smooth,
      ),
      scroll(100, 2500, 10),
      scroll(200, 250),
    ]);
    expect(
      await tab.evaluate(
        'replayer.pause(300); [node(10).scrollTop, win.scrollY]',
      ),
    ).toEqual([2500, 250]);
  });

  it('reaches a position once an image makes the page tall enough', async () => {
    await replay([
      ...page([image(10), el(11, 'div', 'height: 700px')]),
      scroll(100, 1500),
    ]);
    await tab.evaluate('replayer.pause(200)');
    expect(await tab.evaluate('win.scrollY')).toBe(100);
    expect(await afterLoad()).toBe(1500);
  });

  it.each([
    { config: { smoothScroll: true }, y: 1000 },
    { config: {}, y: 3000 },
  ])(
    'ends at $y after an image above 1000 loads, with $config',
    async ({ config, y }) => {
      const text = (id: number) =>
        el(id, 'p', 'height: 50px; margin: 0', [
          { type: 3, id: id + 100, textContent: 'text' },
        ]);
      await replay(
        [
          ...page([
            image(10),
            ...Array.from({ length: 60 }, (_, i) => text(20 + i)),
          ]),
          scroll(100, 1000),
        ],
        config,
      );
      await tab.evaluate('replayer.pause(200)');
      expect(await afterLoad()).toBe(y);
    },
  );

  it.each([false, true])(
    'reaches a position in an iframe once an image loads there, after interaction: %s',
    async (interactive) => {
      await replay([
        ...page([el(10, 'iframe', 'width: 500px; height: 300px')]),
        mutation(50, {
          isAttachIframe: true,
          adds: [
            {
              parentId: 10,
              nextId: null,
              node: doc(50, [image(60), el(61, 'div', 'height: 400px')]),
            },
          ],
        }),
        scroll(100, 1500, 50),
      ]);
      if (interactive) await tab.evaluate('replayer.enableInteract()');
      await tab.evaluate('replayer.pause(200); settled()');
      if (interactive)
        await tab.evaluate('replayer.disableInteract(); settled()');
      loadImages();
      expect(
        await tab.evaluate(`
        (async () => {
          await node(60).decode();
          await settled();
          return node(50).defaultView.scrollY;
        })()
      `),
      ).toBe(1500);
    },
  );

  it('restores an element that was scrolled when its iframe was recorded', async () => {
    const box = el(
      60,
      'div',
      'height: 100px; overflow: scroll',
      [el(61, 'div', 'height: 9000px')],
      { rr_scrollTop: 1500 },
    );
    await replay([
      ...page([el(10, 'iframe', 'width: 500px; height: 300px')]),
      mutation(50, {
        isAttachIframe: true,
        adds: [{ parentId: 10, nextId: null, node: doc(50, [box]) }],
      }),
      scroll(350, 1800, 60),
    ]);
    await tab.evaluate('replayer.pause(150); settled()');
    expect(await tab.evaluate('node(60).scrollTop')).toBe(1600);
  });

  it('restores an iframe that was scrolled when it was recorded, until it scrolls', async () => {
    const framed = doc(50, [el(60, 'div', 'height: 9000px')]);
    (framed.childNodes[1] as ReturnType<typeof el>).attributes = {
      style: '',
      rr_scrollTop: 700,
    } as never;
    await replay([
      ...page([el(10, 'iframe', 'width: 500px; height: 300px')]),
      mutation(50, {
        isAttachIframe: true,
        adds: [{ parentId: 10, nextId: null, node: framed }],
      }),
      scroll(1000, 1800, 50),
      scroll(5000, 0),
    ]);
    const framedY = 'node(10).contentWindow.scrollY';
    await tab.evaluate('replayer.pause(150); settled()');
    expect(await tab.evaluate(framedY)).toBe(700);
    await tab.evaluate('replayer.pause(2000); settled()');
    expect(await tab.evaluate(framedY)).toBe(1800);
  });

  it('restores an element in an iframe that was added after its page', async () => {
    const box = el(
      60,
      'div',
      'height: 100px; overflow: scroll',
      [el(61, 'div', 'height: 9000px')],
      { rr_scrollTop: 700 },
    );
    const frame = el(10, 'iframe', 'width: 500px; height: 300px');
    await replay([
      ...page([]),
      mutation(200, {
        isAttachIframe: true,
        adds: [{ parentId: 10, nextId: null, node: doc(50, [box]) }],
      }),
      mutation(700, { adds: [{ parentId: 5, nextId: null, node: frame }] }),
      scroll(5000, 0),
    ]);
    // two frames after it was added, so before the page is checked
    const y = await tab.evaluate(`
      (async () => {
        replayer.play();
        while (!node(60)?.isConnected || !node(60).clientHeight)
          await new Promise(requestAnimationFrame);
        for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
        return node(60).scrollTop;
      })()
    `);
    expect(y).toBe(700);
  });

  it('plays on after a snapshot without an offset', async () => {
    const body = [image(10), el(11, 'div', 'height: 700px')];
    const next = snapshot(body, '', 200);
    (next.data as { initialOffset?: object }).initialOffset = undefined;
    (next.data as any).node.childNodes[1].attributes.rr_scrollTop = 700;
    await replay([...page(body), next, scroll(2500, 1000), scroll(9000, 0)]);
    await tab.evaluate('replayer.play(); settled()');
    expect(await tab.evaluate('win.scrollY')).toBe(100);
    expect(await afterLoad()).toBe(700);
    await tab.evaluate('settled().then(settled).then(settled).then(settled)');
    expect(await tab.evaluate('win.scrollY')).toBe(1000);
  });

  it('reaches a position in an iframe once the iframe gets smaller', async () => {
    await replay([
      ...page([el(10, 'iframe', 'width: 500px; height: 600px')]),
      mutation(50, {
        isAttachIframe: true,
        adds: [
          {
            parentId: 10,
            nextId: null,
            node: doc(50, [el(60, 'div', 'height: 1000px')]),
          },
        ],
      }),
      scroll(100, 700, 50),
    ]);
    const framedY = 'node(50).defaultView.scrollY';
    await tab.evaluate('replayer.pause(200); settled()');
    expect(await tab.evaluate(framedY)).toBe(400);
    await tab.evaluate("node(10).style.height = '300px'; settled()");
    expect(await tab.evaluate(framedY)).toBe(700);
  });

  it('scrolls a form that has a control named scrollTo', async () => {
    const form = el(60, 'form', 'height: 100px; overflow: scroll', [
      el(61, 'input', '', [], { name: 'scrollTo' }),
      el(62, 'div', 'height: 9000px'),
    ]);
    await replay([
      ...page([form, el(10, 'div', 'height: 9000px')]),
      scroll(100, 300, 60),
      scroll(400, 1000),
      scroll(5000, 0),
    ]);
    await tab.evaluate('replayer.play(); settled().then(settled)');
    expect(await tab.evaluate('[node(60).scrollTop, win.scrollY]')).toEqual([
      300, 1000,
    ]);
  });

  it('shows such an element in place at once, also when a click follows', async () => {
    const box = el(
      60,
      'div',
      'height: 100px; overflow: scroll',
      [el(61, 'div', 'height: 9000px')],
      { rr_scrollTop: 1500 },
    );
    await replay([
      ...page([box]),
      mutation(50, {
        adds: [
          {
            parentId: 5,
            nextId: null,
            node: { ...box, id: 70, childNodes: [] },
          },
          { parentId: 70, nextId: null, node: el(71, 'div', 'height: 9000px') },
        ],
      }),
      click(200),
      scroll(300, 1800, 70),
      scroll(5000, 0),
    ]);
    const soon = await tab.evaluate(`
      replayer.pause(150);
      new Promise((resolve) =>
        setTimeout(() => resolve([60, 70].map((id) => node(id).scrollTop)), 60),
      )
    `);
    expect(soon).toEqual([1500, 1500]);
    // and does not move it on every frame from then on
    const moves = await tab.evaluate(`
      (async () => {
      let moves = 0;
      const { scrollTo } = Element.prototype;
      Element.prototype.scrollTo = function (...args) {
        if (this === node(60)) moves++;
        return scrollTo.apply(this, args);
      };
      replayer.play(150);
      await new Promise((resolve) => setTimeout(resolve, 60));
      const atStart = moves;
      await settled();
      return [atStart > 0, moves - atStart < 5];
      })()
    `);
    // at the start, and then only the occasional check
    expect(moves).toEqual([true, true]);
  });

  it('shows such an element in place at once during playback', async () => {
    await replay([
      ...page([el(10, 'div', 'height: 9000px')]),
      mutation(300, {
        adds: [
          {
            parentId: 5,
            nextId: null,
            node: el(70, 'div', 'height: 100px; overflow: scroll', [], {
              rr_scrollTop: 1500,
            }),
          },
          { parentId: 70, nextId: null, node: el(71, 'div', 'height: 9000px') },
        ],
      }),
      scroll(5000, 0),
    ]);
    const soon = await tab.evaluate(`
      (async () => {
        replayer.play();
        while (!node(70)) await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
        return node(70).scrollTop;
      })()
    `);
    expect(soon).toBe(1500);
  });

  it('glides from where a replaced root was recorded', async () => {
    await replay([
      ...page([el(10, 'div', 'height: 9000px')]),
      mutation(700, {
        removes: [{ parentId: 1, id: 3 }],
        adds: [
          {
            parentId: 1,
            nextId: null,
            node: el(30, 'html', '', [], { rr_scrollTop: 700 }),
          },
          { parentId: 30, nextId: null, node: el(31, 'body', 'margin: 0') },
          { parentId: 31, nextId: null, node: el(32, 'div', 'height: 9000px') },
        ],
      }),
      scroll(1000, 1900),
      scroll(5000, 0),
    ]);
    await tab.evaluate('replayer.pause(850); settled()');
    expect(await tab.evaluate('win.scrollY')).toBe(1300);
    await tab.evaluate('replayer.pause(2000); settled()');
    expect(await tab.evaluate('win.scrollY')).toBe(1900);
  });

  it('checks the page again after each seek', async () => {
    await replay(
      [
        ...page([el(10, 'div', 'height: 700px')]),
        scroll(100, 0),
        mutation(250, {
          attributes: [
            {
              id: 10,
              attributes: { style: 'height: 2200px; transition: height 1s' },
            },
          ],
        }),
        scroll(500, 1000),
      ],
      { smoothScroll: true, pauseAnimation: false },
    );
    await tab.evaluate('replayer.pause(120); settled()');
    expect(await tab.evaluate('win.scrollY')).toBe(50);
    await tab.evaluate(
      'replayer.pause(300); settled().then(settled).then(settled)',
    );
    expect(await tab.evaluate('win.scrollY')).toBe(500);
  });

  it('goes back when a click arrives while paused', async () => {
    await replay([
      ...page([el(10, 'div', 'height: 9000px')]),
      scroll(100, 1000),
      scroll(500, 5000),
    ]);
    await tab.evaluate('replayer.pause(300); settled()');
    expect(await tab.evaluate('win.scrollY')).toBe(3000);
    await tab.evaluate(
      `replayer.addEvent(${JSON.stringify(click(450))}); settled()`,
    );
    expect(await tab.evaluate('win.scrollY')).toBe(1000);
  });

  it.each([true, false])(
    'leaves no frame behind when destroyed, with smoothScroll: %s',
    async (smoothScroll) => {
      await tab.evaluate(`
        var pending = new Set();
        const { requestAnimationFrame: request, cancelAnimationFrame: cancel } =
          window;
        window.requestAnimationFrame = (callback) => {
          const id = request((time) => {
            pending.delete(id);
            callback(time);
          });
          pending.add(id);
          return id;
        };
        window.cancelAnimationFrame = (id) => {
          pending.delete(id);
          cancel(id);
        };
      `);
      const events = [
        ...page([el(10, 'div', 'height: 9000px')]),
        scroll(100, 1500),
        scroll(5000, 0),
      ];
      await replay(events, { smoothScroll });
      // without the option it schedules none at all
      expect(
        await tab.evaluate(`
          replayer.pause(250);
          const scheduled = pending.size;
          replayer.destroy();
          [scheduled, pending.size];
        `),
      ).toEqual([smoothScroll ? 1 : 0, 0]);
      // also right after a frame that applied a scroll
      await replay(events, { smoothScroll });
      const left = await tab.evaluate(`
        new Promise((resolve) => {
          replayer.on('event-cast', ({ data }) => {
            if (data.source !== ${IncrementalSource.Scroll}) return;
            queueMicrotask(() => {
              replayer.destroy();
              resolve(pending.size);
            });
          });
          replayer.play();
        })
      `);
      expect(left).toBe(0);
    },
  );

  it('leaves nothing behind when destroyed during a live replay', async () => {
    await replay(page([el(10, 'div', 'height: 9000px')]), {
      smoothScroll: true,
      liveMode: true,
    });
    const left = await tab.evaluate(`
      (async () => {
        const start = Date.now();
        replayer.startLive(start);
        for (const [event, t] of [
          [${JSON.stringify(snapshot([el(10, 'div')]))}, 0],
          [${JSON.stringify(scroll(0, 1000))}, 300],
        ])
          replayer.addEvent({ ...event, timestamp: start + t });
        await new Promise((resolve) => setTimeout(resolve, 100));
        let cast = false;
        replayer.on('event-cast', ({ data }) => {
          cast ||= data.source === ${IncrementalSource.Scroll};
        });
        const { smoothScroll } = replayer;
        replayer.destroy();
        while (!cast) await new Promise(requestAnimationFrame);
        await settled();
        return [smoothScroll.raf, smoothScroll.timeout];
      })()
    `);
    expect(left).toEqual([null, null]);
  });

  it('is in place when an event handler pauses the replay', async () => {
    await replay([
      ...page([el(10, 'div', 'height: 9000px')]),
      scroll(100, 1000),
      {
        type: EventType.Custom,
        timestamp: T + 400,
        data: { tag: 'pause', payload: {} },
      } as eventWithTime,
      scroll(500, 5000),
    ]);
    const [y, t] = (await tab.evaluate(`
      replayer.on('event-cast', ({ type }) => {
        if (type === ${EventType.Custom}) replayer.pause();
      });
      replayer.play();
      settled().then(settled).then(() => [
        win.scrollY,
        replayer.service.state.context.timer.timeOffset,
      ]);
    `)) as number[];
    expect(t).toBeLessThan(500);
    expect(Math.abs(y - t * 10)).toBeLessThan(2);
  });

  it.each([
    [4, 120],
    [16, 120],
    [16, 0],
  ])(
    'finishes a glide that a pause cuts short at %ix, after a long frame from %ims',
    async (speed, from) => {
      await replay([
        ...page([el(10, 'div', 'height: 9000px')]),
        scroll(100, 1000),
        {
          type: EventType.Custom,
          timestamp: T + 499,
          data: { tag: 'pause', payload: {} },
        } as eventWithTime,
        scroll(500, 5000),
        scroll(5000, 0),
      ]);
      const [y, t] = (await tab.evaluate(`
      replayer.on('event-cast', ({ type }) => {
        if (type === ${EventType.Custom}) replayer.pause();
      });
      replayer.setConfig({ speed: ${speed} });
      replayer.play();
      // a frame that passes both
      const { timer } = replayer.service.state.context;
      const slow = setInterval(() => {
        if (timer.timeOffset < ${from}) return;
        clearInterval(slow);
        const until = performance.now() + 100;
        while (performance.now() < until);
      }, 1);
      settled().then(settled).then(() => [win.scrollY, timer.timeOffset]);
    `)) as number[];
      expect(t).toBeGreaterThan(500);
      expect(y).toBe(5000);
    },
  );

  it('takes the page back after the viewer could scroll it', async () => {
    await replay([
      ...page([el(10, 'div', 'height: 9000px')]),
      scroll(100, 1500),
      mutation(200, {}),
      scroll(5000, 0),
    ]);
    const seen = await tab.evaluate(`
      (async () => {
        replayer.enableInteract();
        replayer.play();
        // the browser animates the recorded scroll
        await settled();
        await settled();
        win.scrollTo(0, 0);
        await settled();
        const free = win.scrollY;
        replayer.disableInteract();
        await settled();
        const playing = win.scrollY;
        replayer.pause();
        await settled();
        replayer.enableInteract();
        win.scrollTo(0, 0);
        replayer.disableInteract();
        await settled();
        return [free, playing, win.scrollY];
      })()
    `);
    expect(seen).toEqual([0, 1500, 1500]);
  });

  it('glides to a scroll that arrived too late only after seeking back', async () => {
    await replay([
      ...page([el(10, 'div', 'height: 9000px')]),
      scroll(100, 1000),
      mutation(250, {}),
      scroll(5000, 0),
    ]);
    await tab.evaluate(`
      replayer.play();
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      wait(330).then(() => {
        replayer.addEvent(${JSON.stringify(scroll(200, 2000))});
        replayer.pause();
        replayer.play(replayer.getCurrentTime());
        return wait(40);
      });
    `);
    expect(await tab.evaluate('win.scrollY')).toBe(1000);
    await tab.evaluate('replayer.pause(150); settled()');
    expect(await tab.evaluate('win.scrollY')).toBe(1500);
    await tab.evaluate('replayer.pause(250); settled()');
    expect(await tab.evaluate('win.scrollY')).toBe(2000);
  });

  it.each([
    { late: scroll(200, 3000), seek: 150, y: 2000 },
    // it is applied now, and stops the glide to 5000
    { late: click(200), seek: 225, y: 1000 },
  ])(
    'seeks back to $seek right after a late event',
    async ({ late, seek, y }) => {
      await replay([
        ...page([el(10, 'div', 'height: 9000px')]),
        scroll(100, 1000),
        mutation(250, {}),
        scroll(500, 5000),
      ]);
      await tab.evaluate(`
      replayer.play();
      new Promise((resolve) => setTimeout(resolve, 330)).then(() => {
        replayer.addEvent(${JSON.stringify(late)});
        replayer.pause(${seek});
        return settled();
      });
    `);
      expect(await tab.evaluate('win.scrollY')).toBe(y);
    },
  );

  it('stops measuring a container that it leaves to the browser', async () => {
    const carousel =
      'height: 100px; overflow: scroll; scroll-snap-type: y mandatory';
    await replay([
      ...page([
        el(60, 'div', carousel, [el(61, 'div', 'height: 9000px')]),
        el(10, 'div', 'height: 9000px'),
      ]),
      scroll(100, 300, 60),
      scroll(5000, 0),
    ]);
    const reads = await tab.evaluate(`
      (async () => {
        replayer.play(1000);
        await settled();
        let reads = 0;
        const { getComputedStyle } = win;
        win.getComputedStyle = (el) => {
          reads++;
          return getComputedStyle(el);
        };
        await settled();
        return reads;
      })()
    `);
    expect(reads).toBe(0);
  });

  it('shows the scroll at the exact time of a seek', async () => {
    await replay([
      ...page([el(10, 'div', 'height: 9000px')]),
      scroll(100, 1000),
      scroll(500, 5000),
      scroll(5000, 0),
    ]);
    await tab.evaluate('replayer.pause(500); settled()');
    expect(await tab.evaluate('win.scrollY')).toBe(5000);
  });

  it('stays on its way when a handler pauses at a batch of mouse moves', async () => {
    await replay([
      ...page([el(10, 'div', 'height: 9000px')]),
      scroll(100, 1000),
      scroll(450, 4500),
      // played from 250
      at(480, {
        source: IncrementalSource.MouseMove,
        positions: [{ x: 1, y: 1, id: 10, timeOffset: -230 }],
      }),
      scroll(5000, 0),
    ]);
    const off = await tab.evaluate(`
      replayer.on('event-cast', ({ data }) => {
        if (data.source === ${IncrementalSource.MouseMove}) replayer.pause();
      });
      replayer.play();
      settled().then(() =>
        Math.abs(win.scrollY - replayer.getCurrentTime() * 10));
    `);
    expect(off).toBeLessThan(2);
  });

  it('does not search the events around a scroll that is long ago', async () => {
    await replay([
      ...page([el(10, 'div', 'height: 9000px')]),
      scroll(100, 1500),
      mutation(300, {}),
      scroll(5000, 0),
    ]);
    const reads = await tab.evaluate(`
      (async () => {
        replayer.pause(3000);
        await settled();
        const event = replayer.service.state.context.events[3];
        const { timestamp } = event;
        let reads = 0;
        Object.defineProperty(event, 'timestamp', {
          get: () => (reads++, timestamp),
        });
        replayer.smoothScroll.scheduleCheck();
        await settled();
        return reads;
      })()
    `);
    expect(reads).toBe(0);
  });

  it('keeps a scroll when its handler seeks past it', async () => {
    await replay([
      ...page([el(10, 'div', 'height: 9000px')]),
      scroll(100, 1000),
      scroll(650, 4000),
      custom(700, 'later'),
      scroll(5000, 0),
    ]);
    await tab.evaluate(`
      let sought = false;
      replayer.on('state-change', () => {
        const { lastPlayedEvent } = replayer.service.state.context;
        if (sought || lastPlayedEvent?.timestamp !== ${T + 650}) return;
        sought = true;
        replayer.pause(800);
      });
      replayer.play();
      settled().then(settled);
    `);
    expect(
      await tab.evaluate(
        '[win.scrollY, Math.round(replayer.getCurrentTime())]',
      ),
    ).toEqual([4000, 800]);
  });

  it('stays where a plugin seeks to while a scroll is played', async () => {
    await replay([
      ...page([el(10, 'div', 'height: 9000px')]),
      scroll(100, 1000),
      custom(500, 'later'),
      scroll(650, 4000),
      scroll(5000, 0),
    ]);
    await tab.evaluate(`
      let sought = false;
      replayer.setConfig({
        plugins: [{
          handler({ timestamp }) {
            if (sought || timestamp !== ${T + 650}) return;
            sought = true;
            replayer.pause(350);
          },
        }],
      });
      replayer.play();
      settled().then(settled);
    `);
    expect(await tab.evaluate('win.scrollY')).toBe(1000);
  });

  it('forgets its positions when it is off during a seek', async () => {
    await replay([
      ...page([el(10, 'div', 'height: 9000px')]),
      scroll(100, 1000),
      scroll(900, 3000),
      scroll(5000, 0),
    ]);
    await tab.evaluate(`
      replayer.play();
      new Promise((resolve) => setTimeout(resolve, 300)).then(() => {
        replayer.setConfig({ smoothScroll: false });
        replayer.play(1100);
        replayer.setConfig({ smoothScroll: true });
        return settled();
      });
    `);
    expect(await tab.evaluate('win.scrollY')).toBe(3000);
  });

  describe('at exact frames', () => {
    /** Plays from a time, in frames at the given times after it. */
    const frames = async (
      events: eventWithTime[],
      from: number,
      times: number[],
      position = 'win.scrollY',
    ) => {
      await replay([...page([el(10, 'div', 'height: 9000px')]), ...events]);
      return tab.evaluate(`
        (() => {
          let clock = 0;
          let id = 0;
          const pending = new Map();
          performance.now = () => clock;
          window.requestAnimationFrame = (callback) => {
            pending.set(++id, callback);
            return id;
          };
          window.cancelAnimationFrame = (id) => pending.delete(id);
          replayer.on('event-cast', ({ type, data }) => {
            if (type === ${EventType.Custom}) replayer[data.tag]();
            if (data.source === ${
              IncrementalSource.MouseMove
            }) replayer.pause();
          });
          replayer.play(${from});
          return ${JSON.stringify(times)}.map((time) => {
            clock = time;
            const callbacks = [...pending.values()];
            pending.clear();
            for (const callback of callbacks) callback(time);
            return Math.round(${position});
          });
        })()
      `);
    };

    it('does not turn back just before a scroll, when the times round', async () => {
      const late = 1_700_000_000_000 - T;
      const events = [scroll(200, 1000), scroll(300, 2000), scroll(900, 0)];
      const shift = (event: eventWithTime) => ({
        ...event,
        timestamp: event.timestamp + late,
      });
      await replay([
        ...page([el(10, 'div', 'height: 9000px')]).map(shift),
        ...events.map(shift),
      ]);
      const seen = await tab.evaluate(`
        (() => {
          let clock = 0;
          let next = null;
          performance.now = () => clock;
          window.requestAnimationFrame = (callback) => ((next = callback), 1);
          window.cancelAnimationFrame = () => {};
          replayer.play(200.2);
          return [83.3, 99.8, 110].map((time) => {
            clock = time;
            next(time);
            return Math.round(win.scrollY / 10);
          });
        })()
      `);
      expect(seen).toEqual([184, 200, 200]);
    });

    it('ignores a late scroll when mouse moves play again before a stall', async () => {
      const late = scroll(200, 20);
      await replay([
        ...page([el(10, 'div', 'height: 9000px')]),
        scroll(100, 1000),
        mutation(250, {}),
        // played from 130
        at(330, {
          source: IncrementalSource.MouseMove,
          positions: [{ x: 1, y: 1, id: 10, timeOffset: -200 }],
        }),
        custom(350, 'marker'),
        scroll(900, 0),
      ]);
      const y = await tab.evaluate(`
        (() => {
          let clock = 0;
          let id = 0;
          const pending = new Map();
          performance.now = () => clock;
          window.requestAnimationFrame = (callback) => {
            pending.set(++id, callback);
            return id;
          };
          window.cancelAnimationFrame = (id) => pending.delete(id);
          const frame = (time) => {
            clock = time;
            const callbacks = [...pending.values()];
            pending.clear();
            for (const callback of callbacks) callback(time);
          };
          const never = () => false;
          replayer.addStallController({
            registerEvent() {},
            isStallMarker: ({ type }) => type === ${EventType.Custom},
            stallOnPlay: never,
            stallOnPause: never,
          });
          replayer.play(90);
          frame(20);
          frame(210);
          replayer.pause();
          replayer.addEvent(${JSON.stringify(late)});
          replayer.setConfig({ speed: 4 });
          replayer.play(300);
          frame(226);
          frame(242);
          return replayer.isStalled() && win.scrollY;
        })()
      `);
      expect(y).toBe(1000);
    });

    it('is in place when a handler stalls the replay', async () => {
      const events = [
        scroll(100, 1000),
        custom(450, 'stall'),
        scroll(500, 5000),
        scroll(900, 0),
      ];
      const seen = await frames(events, 90, [20, 260, 375, 390]);
      expect(seen).toEqual([1100, 3500, 3500, 4650]);
    });

    it.each([
      // played from 290
      [
        'a batch of mouse moves',
        at(400, {
          source: IncrementalSource.MouseMove,
          positions: [{ x: 1, y: 1, id: 10, timeOffset: -110 }],
        }),
      ],
      ['an event at the time of the scroll', custom(300)],
    ])('finishes a glide when a handler pauses at %s', async (_, event) => {
      const events =
        event.type === EventType.Custom
          ? [scroll(200, 1000), event, scroll(300, 2000), scroll(900, 0)]
          : [scroll(200, 1000), scroll(300, 2000), event, scroll(900, 0)];
      const seen = (await frames(events, 190, [20, 95, 112, 130])) as number[];
      expect(seen[1]).toBe(1850);
      expect(seen[3]).toBe(2000);
    });
  });

  it.each([1, 8])('does not glide from a reset at %ix', async (speed) => {
    const box = () =>
      el(60, 'div', 'height: 100px; overflow: scroll', [
        el(61, 'div', 'height: 9000px'),
      ]);
    await replay(
      [
        ...page([box()]),
        scroll(100, 700, 60),
        mutation(600, { removes: [{ parentId: 5, id: 60 }] }),
        mutation(1000, {
          adds: [
            { parentId: 5, nextId: null, node: { ...box(), childNodes: [] } },
            {
              parentId: 60,
              nextId: null,
              node: el(61, 'div', 'height: 9000px'),
            },
          ],
        }),
        scroll(1300, 600, 60),
        scroll(5000, 0),
      ],
      { smoothScroll: true, speed },
    );
    const seen = await tab.evaluate(`
      new Promise((resolve) => {
        const seen = new Set();
        replayer.play();
        const look = () => {
          const t = replayer.getCurrentTime();
          if (t > 1020 && t < 1290) seen.add(node(60).scrollTop);
          if (t > 1400) return resolve([...seen]);
          requestAnimationFrame(look);
        };
        look();
      });
    `);
    expect(seen).toEqual([0]);
  });

  it('stays where a handler seeks to while a scroll is played', async () => {
    await replay([
      ...page([el(10, 'div', 'height: 9000px')]),
      scroll(100, 1000),
      scroll(650, 4000),
      scroll(5000, 0),
    ]);
    await tab.evaluate(`
      let sought = false;
      replayer.on('state-change', () => {
        const { lastPlayedEvent } = replayer.service.state.context;
        if (sought || lastPlayedEvent?.timestamp !== ${T + 650}) return;
        sought = true;
        replayer.pause(350);
      });
      replayer.play();
      settled().then(settled);
    `);
    expect(await tab.evaluate('win.scrollY')).toBe(1000);
  });

  it('ignores a late scroll among mouse moves, and after the end', async () => {
    await replay([
      ...page([el(10, 'div', 'height: 9000px')]),
      scroll(100, 1000),
      // played from 130
      at(350, {
        source: IncrementalSource.MouseMove,
        positions: [{ x: 1, y: 1, id: 10, timeOffset: -220 }],
      }),
      mutation(460, {}),
      mutation(500, {}),
    ]);
    const seen = await tab.evaluate(`
      (async () => {
        const seen = new Set();
        const look = setInterval(() => seen.add(win.scrollY > 1000), 5);
        const ended = new Promise((end) => replayer.on('finish', end));
        replayer.play();
        await new Promise((resolve) => setTimeout(resolve, 400));
        replayer.addEvent(${JSON.stringify(scroll(200, 2500))});
        await ended;
        await settled();
        clearInterval(look);
        return [...seen];
      })()
    `);
    expect(seen).toEqual([false]);
  });

  it('glides on once a stall marker ahead is resolved', async () => {
    await replay([
      ...page([el(10, 'div', 'height: 9000px')]),
      scroll(100, 1000),
      {
        type: EventType.Custom,
        timestamp: T + 440,
        data: { tag: 'marker', payload: {} },
      } as eventWithTime,
      scroll(500, 5000),
      scroll(5000, 0),
    ]);
    const off = await tab.evaluate(`
      (async () => {
        let marker = true;
        const never = () => false;
        replayer.addStallController({
          registerEvent() {},
          isStallMarker: ({ type }) => marker && type === ${EventType.Custom},
          stallOnPlay: never,
          stallOnPause: never,
        });
        replayer.play();
        await new Promise((resolve) => setTimeout(resolve, 330));
        marker = false;
        return new Promise((resolve) => {
          const look = () => {
            const t = replayer.getCurrentTime();
            if (t < 390) return requestAnimationFrame(look);
            resolve(Math.abs(win.scrollY - t * 10));
          };
          look();
        });
      })()
    `);
    // within a few frames
    expect(off).toBeLessThan(600);
  });

  it('glides on during mouse moves, which are recorded in a batch', async () => {
    await replay(
      [
        ...page([el(10, 'div', 'height: 9000px')]),
        scroll(100, 1000),
        // played from 130
        at(480, {
          source: IncrementalSource.MouseMove,
          positions: [{ x: 1, y: 1, id: 10, timeOffset: -350 }],
        }),
        scroll(450, 4500),
        scroll(5000, 0),
      ].sort((a, b) => a.timestamp - b.timestamp),
    );
    const off = await tab.evaluate(`
      replayer.play();
      new Promise((resolve) => {
        const look = () => {
          const t = replayer.getCurrentTime();
          if (t < 250) return requestAnimationFrame(look);
          resolve(Math.abs(win.scrollY - t * 10));
        };
        look();
      });
    `);
    // within a few frames
    expect(off).toBeLessThan(600);
  });

  it('does not turn back for a scroll that arrives too late during a stall', async () => {
    const custom = (t: number, tag: string) =>
      ({
        type: EventType.Custom,
        timestamp: T + t,
        data: { tag, payload: {} },
      } as eventWithTime);
    await replay([
      ...page([el(10, 'div', 'height: 9000px')]),
      scroll(100, 1000),
      custom(220, 'stall'),
      custom(350, 'pause'),
      scroll(500, 5000),
    ]);
    const off = await tab.evaluate(`
      (async () => {
        const off = () =>
          Math.abs(win.scrollY - replayer.getCurrentTime() * 10);
        replayer.on('event-cast', ({ type, data }) => {
          if (type === ${EventType.Custom}) replayer[data.tag]();
        });
        replayer.play();
        await settled();
        replayer.addEvent(${JSON.stringify(scroll(200, 500))});
        await settled();
        const stalled = replayer.isStalled() && off();
        replayer.play();
        await settled();
        return [stalled, replayer.getCurrentTime() >= 350 && off()];
      })()
    `);
    expect(off).toEqual([expect.closeTo(0, -1), expect.closeTo(0, -1)]);
  });

  it('starts at the top when an iframe navigates to another page', async () => {
    const load = (t: number, id: number, height: number) =>
      mutation(t, {
        isAttachIframe: true,
        adds: [
          {
            parentId: 10,
            nextId: null,
            node: doc(id, [el(id + 10, 'div', `height: ${height}px`)]),
          },
        ],
      });
    await replay([
      ...page([
        el(10, 'iframe', 'width: 500px; height: 300px'),
        el(11, 'div', 'height: 9000px'),
      ]),
      load(50, 50, 9000),
      scroll(100, 1500, 50),
      // the browser moves the page up while it is short
      load(600, 100, 100),
      mutation(800, {
        attributes: [{ id: 110, attributes: { style: 'height: 9000px' } }],
      }),
      scroll(5000, 0),
    ]);
    await tab.evaluate('replayer.play(0)');
    await positionsUntil(550);
    expect(await tab.evaluate('node(50).defaultView.scrollY')).toBe(1500);
    await positionsUntil(1200);
    expect(await tab.evaluate('node(100).defaultView.scrollY')).toBe(0);
  });

  it('reaches a position once a mutation makes the page tall enough', async () => {
    await replay([
      ...page([el(10, 'div', 'height: 700px')]),
      scroll(100, 1500),
      mutation(600, {
        attributes: [{ id: 10, attributes: { style: 'height: 9000px' } }],
      }),
      scroll(5000, 0),
    ]);
    await tab.evaluate('replayer.play(50)');
    await positionsUntil(1000);
    expect(await tab.evaluate('win.scrollY')).toBe(1500);
  });

  it('leaves an element that moved in the page at the top', async () => {
    const item = el(11, 'div', 'height: 900px');
    const list = el(10, 'div', 'height: 100px; overflow: scroll', [item]);
    await replay([
      ...page([list, el(12, 'div'), image(13)]),
      scroll(100, 300, 10),
      mutation(700, {
        removes: [{ parentId: 5, id: 10 }],
        adds: [
          { parentId: 5, nextId: null, node: { ...list, childNodes: [] } },
          { parentId: 10, nextId: null, node: item },
        ],
      }),
      scroll(5000, 0),
    ]);
    await tab.evaluate('replayer.play(50)');
    await positionsUntil(600);
    expect(await tab.evaluate('node(10).scrollTop')).toBe(300);
    await positionsUntil(800);
    expect(await afterLoad('node(10).scrollTop')).toBe(0);
  });

  it('starts at the top of a page whose root is replaced during a seek', async () => {
    await replay([
      ...page([el(10, 'div', 'height: 9000px')]),
      mutation(50, {}),
      scroll(100, 1000),
      mutation(700, {
        removes: [{ parentId: 1, id: 3 }],
        adds: [
          { parentId: 1, nextId: null, node: el(30, 'html') },
          { parentId: 30, nextId: null, node: el(31, 'body', 'margin: 0') },
          { parentId: 31, nextId: null, node: el(32, 'div', 'height: 9000px') },
        ],
      }),
      scroll(5000, 0),
    ]);
    const soon = await tab.evaluate(`
      replayer.pause(800);
      new Promise((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => resolve(win.scrollY)),
        ),
      );
    `);
    expect(soon).toBe(0);
    await tab.evaluate('settled()');
    expect(
      await tab.evaluate('win.document.documentElement.scrollHeight'),
    ).toBe(9000);
    expect(await tab.evaluate('win.scrollY')).toBe(0);
  });

  it.each([0, 1500])(
    'shows a page that grew during a seek in place at once, from %i',
    async (top) => {
      const short = page([el(10, 'div', 'height: 700px')]) as any[];
      short[1].data.initialOffset.top = top;
      await replay([
        ...short,
        ...(top ? [] : [scroll(100, 1500)]),
        mutation(150, {
          adds: [
            {
              parentId: 5,
              nextId: null,
              node: el(20, 'div', 'height: 9000px'),
            },
          ],
        }),
        scroll(5000, 0),
      ]);
      const soon = await tab.evaluate(`
        settled().then(() => {
          replayer.pause(250);
          return new Promise((resolve) =>
            requestAnimationFrame(() =>
              requestAnimationFrame(() => resolve(win.scrollY)),
            ),
          );
        });
      `);
      expect(soon).toBe(1500);
    },
  );

  it.each(['transition: height 1s', 'animation: grow 1s forwards'])(
    'reaches a position once the page has grown, with %s',
    async (style) => {
      await replay(
        [
          ...page([el(10, 'div', `height: 700px; ${style}`)]),
          scroll(100, 1500),
        ],
        { smoothScroll: true, pauseAnimation: false },
      );
      await tab.evaluate(`
        replayer.pause(200);
        settled().then(() => {
          const sheet = win.document.createElement('style');
          sheet.textContent = '@keyframes grow { to { height: 2200px } }';
          win.document.head.append(sheet);
          if (${style.startsWith('transition')})
            node(10).style.height = '2200px';
        });
      `);
      expect(await tab.evaluate('win.scrollY')).toBeLessThan(1500);
      await tab.evaluate('settled().then(settled).then(settled)');
      expect(await tab.evaluate('win.scrollY')).toBe(1500);
    },
  );

  it('glides on a page in quirks mode whose html and body both scroll', async () => {
    const overflow = 'overflow: auto; height: 100%; margin: 0';
    const quirks = snapshot([el(10, 'div', 'height: 9000px')], overflow) as any;
    const { node } = quirks.data;
    node.compatMode = 'BackCompat';
    node.childNodes.shift();
    const [, body] = node.childNodes[0].childNodes;
    // the body is as tall as the page, so only the window scrolls
    body.attributes.style = 'overflow: auto; margin: 0; height: 9000px';
    await replay([
      page([])[0],
      quirks,
      scroll(100, 1000),
      scroll(500, 5000),
      scroll(5000, 0),
    ]);
    await tab.evaluate('replayer.pause(300); settled()');
    expect(await tab.evaluate('win.document.scrollingElement')).toBeNull();
    expect(await tab.evaluate('win.scrollY')).toBe(3000);
  });

  it('returns to a position after a style rule made the page short', async () => {
    const rule = (t: number, change: object) =>
      at(t, { source: IncrementalSource.StyleSheetRule, id: 20, ...change });
    await replay([
      ...page([
        el(20, 'style', '', [{ type: 3, id: 21, textContent: 'b {}' }]),
        el(10, 'div', 'height: 9000px'),
      ]),
      scroll(100, 1500),
      // recorded without its empty lists
      at(300, { source: IncrementalSource.Mutation }),
      // and without its node
      mutation(400, { adds: [{ parentId: 5, nextId: null }] }),
      // and without the list of child nodes, or a child in it
      mutation(450, {
        adds: [
          {
            parentId: 5,
            nextId: null,
            node: { ...el(90, 'span'), childNodes: null },
          },
          {
            parentId: 5,
            nextId: null,
            node: { ...el(91, 'span'), childNodes: [null] },
          },
        ],
      }),
      rule(700, {
        adds: [{ rule: 'div { height: 700px !important }', index: 0 }],
      }),
      rule(800, { removes: [{ index: 0 }] }),
      scroll(5000, 0),
    ]);
    const seen = (await tab.evaluate(`
      (async () => {
        const seen = [];
        replayer.play();
        while (replayer.getCurrentTime() < 1300) {
          await new Promise(requestAnimationFrame);
          seen.push(win.scrollY);
        }
        return seen;
      })()
    `)) as number[];
    expect(seen).toContain(100);
    expect(seen.at(-1)).toBe(1500);
  });

  it('returns to a position after an animation that made the page short', async () => {
    await replay(
      [...page([el(10, 'div', 'height: 9000px')]), scroll(100, 1500)],
      { smoothScroll: true, pauseAnimation: false },
    );
    await tab.evaluate(`
      replayer.pause(200);
      settled().then(() => {
        const sheet = win.document.createElement('style');
        sheet.textContent =
          '@keyframes dip { 50% { height: 700px } } div { animation: dip 0.5s 0.3s }';
        win.document.head.append(sheet);
      });
    `);
    await tab.evaluate('settled().then(settled).then(settled)');
    expect(await tab.evaluate('win.scrollY')).toBe(1500);
  });

  it.each(['navigates', 'is removed'])(
    'does not move an element in an iframe that %s',
    async (how) => {
      const box = el(60, 'div', 'height: 100px; overflow: scroll', [
        el(61, 'div', 'height: 9000px'),
      ]);
      const load = (t: number, id: number, body: object[]) =>
        mutation(t, {
          isAttachIframe: true,
          adds: [{ parentId: 10, nextId: null, node: doc(id, body) }],
        });
      await replay([
        ...page([el(10, 'iframe', 'width: 500px; height: 300px')]),
        load(50, 50, [box]),
        scroll(100, 300, 60),
        scroll(110, 0, 50),
        how === 'navigates'
          ? load(300, 80, [])
          : mutation(300, { removes: [{ parentId: 5, id: 10 }] }),
        ...(how === 'navigates' ? [scroll(310, 0, 80)] : []),
        // a scroll can still come in for it
        scroll(320, 50, 60),
        scroll(5000, 0),
      ]);
      const moves = await tab.evaluate(`
        (async () => {
          replayer.play();
          while (!node(60)) await new Promise(requestAnimationFrame);
          const box = node(60);
          await settled();
          let moves = 0;
          const { scrollTo } = Element.prototype;
          Element.prototype.scrollTo = function (to) {
            if (this === box) moves++;
            scrollTo.call(this, to);
          };
          replayer.smoothScroll.scheduleCheck();
          await settled();
          return moves;
        })()
      `);
      expect(moves).toBe(0);
    },
  );

  it('does not return a page in quirks mode to its snapshot', async () => {
    const quirks = snapshot([el(10, 'div', 'height: 9000px')]) as any;
    const { node } = quirks.data;
    node.compatMode = 'BackCompat';
    node.childNodes.shift();
    node.childNodes[0].childNodes[1].attributes.rr_scrollTop = 700;
    quirks.data.initialOffset.top = 700;
    await replay([page([])[0], quirks, scroll(1000, 1800), scroll(5000, 0)]);
    expect(
      await tab.evaluate('win.document.scrollingElement === win.document.body'),
    ).toBe(true);
    const soon = await tab.evaluate(`
      replayer.pause(2000);
      new Promise((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => resolve(win.scrollY)),
        ),
      );
    `);
    expect(soon).toBe(1800);
  });

  it('leaves a page in quirks mode that snaps to the browser', async () => {
    const quirks = snapshot(
      [el(10, 'div', 'height: 9000px')],
      'scroll-snap-type: y mandatory',
    ) as any;
    const { node } = quirks.data;
    node.compatMode = 'BackCompat';
    node.childNodes.shift();
    node.childNodes[0].childNodes[1].attributes.rr_scrollTop = 600;
    quirks.data.initialOffset.top = 600;
    await replay([page([])[0], quirks, scroll(1000, 1800), scroll(5000, 0)]);
    await tab.evaluate('replayer.pause(2000); settled()');
    expect(await tab.evaluate('win.scrollY')).toBe(1800);
  });

  it('reaches a position in a shadow root once an image loads there', async () => {
    const box = el(11, 'div', 'height: 100px; overflow: auto', [image(12)]);
    await replay([
      ...page([
        {
          ...el(10, 'div', '', [{ ...box, isShadow: true }]),
          isShadowHost: true,
        },
      ]),
      scroll(100, 1500, 11),
    ]);
    await tab.evaluate('replayer.pause(200); settled()');
    expect(await tab.evaluate('node(11).scrollTop')).toBe(0);
    loadImages();
    await tab.evaluate('node(12).decode().then(settled)');
    expect(await tab.evaluate('node(11).scrollTop')).toBe(1500);
  });

  it('plays on after a scroll of a node that cannot scroll', async () => {
    await replay([
      ...page([
        { type: 3, id: 9, textContent: 'text' },
        el(10, 'div', 'height: 9000px'),
      ]),
      scroll(100, 50, 9),
      scroll(200, 1500),
      scroll(5000, 0),
    ]);
    await tab.evaluate('replayer.play(); settled()');
    expect(await tab.evaluate('win.scrollY')).toBe(1500);
  });

  it('does not return to the scroll of the snapshot after a seek', async () => {
    const scrolled = snapshot([el(10, 'div', 'height: 9000px')]) as any;
    scrolled.data.node.childNodes[1].attributes = { rr_scrollTop: 700 };
    scrolled.data.initialOffset.top = 700;
    await replay([page([])[0], scrolled, scroll(1000, 1800), scroll(5000, 0)]);
    await tab.evaluate('replayer.pause(2000)');
    const seen = (await tab.evaluate(`
      (async () => {
        const seen = [];
        for (let i = 0; i < 10; i++) {
          await new Promise(requestAnimationFrame);
          seen.push(win.scrollY);
        }
        return seen;
      })()
    `)) as number[];
    expect([...new Set(seen)]).toEqual([1800]);
  });

  it('resets an element that a seek moves in the page', async () => {
    const box = (id: number) =>
      el(id, 'div', 'height: 100px; overflow: scroll', [
        el(id + 1, 'div', 'height: 9000px'),
      ]);
    await replay([
      ...page([box(10), box(20)]),
      scroll(100, 0, 20),
      mutation(350, { attributes: [{ id: 10, attributes: { title: 'a' } }] }),
      scroll(400, 600, 20),
      mutation(500, {
        removes: [{ parentId: 5, id: 20 }],
        adds: [
          { parentId: 5, nextId: 10, node: { ...box(20), childNodes: [] } },
          {
            parentId: 20,
            nextId: null,
            node: el(21, 'div', 'height: 9000px'),
          },
        ],
      }),
      scroll(5000, 0),
    ]);
    await tab.evaluate('replayer.pause(250); settled()');
    expect(await tab.evaluate('node(20).scrollTop')).toBe(300);
    await tab.evaluate('replayer.pause(550); settled()');
    expect(await tab.evaluate('node(20).scrollTop')).toBe(0);
  });

  it('leaves the page where the viewer scrolled it', async () => {
    await replay([
      ...page([el(10, 'div', 'height: 9000px'), image(11)]),
      scroll(100, 1500),
    ]);
    await tab.evaluate(
      'replayer.enableInteract(); replayer.pause(200); win.scrollTo(0, 30)',
    );
    expect(await afterLoad()).toBe(30);
  });

  it('stays on its way between two scrolls when paused there', async () => {
    await replay([
      ...page([image(10), el(11, 'div', 'height: 800px')]),
      scroll(100, 1500),
      scroll(400, 1800),
    ]);
    await tab.evaluate('replayer.pause(200)');
    expect(await afterLoad()).toBe(1600);
  });

  it('glides again when playback resumes between two scrolls', async () => {
    await replay([
      ...page([el(10, 'div', 'width: 9000px; height: 9000px')]),
      scroll(100, 1000),
      scroll(500, 2000, 1, 800),
      scroll(1000, 2000),
    ]);
    // a paused seek shows its position at once, before the page settles
    const soon = await tab.evaluate(`
      replayer.pause(200);
      new Promise((resolve) => setTimeout(() => resolve(win.scrollY), 60));
    `);
    expect(soon).toBe(1250);
    await tab.evaluate('settled()');
    // no scroll lies between this seek and the previous one
    await tab.evaluate('replayer.pause(300); settled()');
    expect(await tab.evaluate('win.scrollY')).toBe(1500);
    await tab.evaluate('replayer.play(200)');
    const seen = await positionsUntil(450);
    expect(new Set(seen).size).toBeGreaterThan(3);
    expect(Number(await tab.evaluate('win.scrollX'))).toBeGreaterThan(400);
  });

  it('waits at a stall before a scroll it holds back', async () => {
    const marker = {
      type: EventType.Custom,
      timestamp: T + 150,
      data: { tag: 'stall', payload: {} },
    } as eventWithTime;
    await replay([
      ...page([el(10, 'div', 'height: 9000px')]),
      scroll(100, 1000),
      marker,
      scroll(300, 2000),
    ]);
    const result = await tab.evaluate(`
      var played;
      replayer.addStallController({
        registerEvent() {},
        isStallMarker: (event) => event.type === ${EventType.Custom},
        stallOnPlay: () => false,
        stallOnPause: () => false,
      });
      replayer.play(250);
      settled()
        .then(() => {
          played = [replayer.isStalled(), win.scrollY];
          replayer.pause(350);
          return settled();
        })
        .then(() => [played, win.scrollY]);
    `);
    expect(result).toEqual([[true, 1000], 1000]);
  });

  it('does not pull back a viewer who scrolls during playback', async () => {
    await replay([
      ...page([el(10, 'div', 'height: 9000px')]),
      scroll(100, 100),
      scroll(500, 200),
    ]);
    await tab.evaluate('replayer.enableInteract(); replayer.play(150)');
    await tab.evaluate('win.scrollTo(0, 5000)');
    expect(new Set(await positionsUntil(400))).toEqual(new Set([5000]));
  });

  it('leaves the motion of a scroll-snap container to the browser', async () => {
    const slide = (id: number) =>
      el(id, 'div', 'scroll-snap-align: start; height: 400px');
    await replay([
      ...page([
        el(
          10,
          'div',
          'height: 400px; overflow: scroll; scroll-snap-type: y mandatory',
          [slide(11), slide(12)],
        ),
      ]),
      scroll(100, 0, 10),
      scroll(200, 400, 10),
      scroll(2000, 400, 10),
    ]);
    await tab.evaluate('replayer.play(50)');
    const seen = (await tab.evaluate(`
      (async () => {
        const seen = new Set();
        while (replayer.getCurrentTime() < 1200) {
          seen.add(node(10).scrollTop);
          await new Promise(requestAnimationFrame);
        }
        return [...seen];
      })()
    `)) as number[];
    expect(seen.length).toBeGreaterThan(4);
    expect(seen[seen.length - 1]).toBe(400);
  });

  it('restores the page and elements a snapshot found scrolled', async () => {
    const box = el(
      10,
      'div',
      'height: 300px; overflow: scroll',
      [image(11), el(12, 'div', 'height: 400px')],
      { rr_scrollTop: 1500 },
    );
    // some recordings leave out empty attributes
    const bare = { type: 2, id: 15, tagName: 'div', childNodes: [] };
    const events = page([bare, box, image(13), el(14, 'div', 'height: 700px')]);
    (events[1] as fullSnapshotEvent).data.initialOffset.top = 1600;
    await replay([...events, scroll(5000, 0)]);
    await tab.evaluate('replayer.pause(200)');
    expect(await afterLoad('[node(10).scrollTop, win.scrollY]')).toEqual([
      1500, 1600,
    ]);
  });

  it('forgets the positions of the previous page', async () => {
    const body = [
      el(10, 'div', 'height: 100px; overflow: scroll', [
        el(11, 'div', 'height: 900px'),
      ]),
      image(12),
    ];
    await replay([
      ...page(body),
      scroll(100, 300, 10),
      snapshot(body, '', 200),
      scroll(5000, 0),
    ]);
    await tab.evaluate('replayer.play(50)');
    await positionsUntil(300);
    expect(await afterLoad('node(10).scrollTop')).toBe(0);
  });

  it('returns to a position after a recorded font was added', async () => {
    await replay([
      ...page([el(10, 'div', 'height: 700px')]),
      scroll(100, 1500),
      // binary, so it may already be loaded when it is added
      at(1000, {
        source: IncrementalSource.Font,
        family: 'recorded',
        fontSource: '[0]',
        buffer: true,
      }),
      scroll(5000, 0),
    ]);
    await tab.evaluate('replayer.pause(200)');
    await tab.evaluate('settled()');
    // starting to play moves the page too, so it grows after that
    await tab.evaluate(`
      replayer.play(700);
      new Promise((resolve) => setTimeout(resolve, 100)).then(() => {
        node(10).style.height = '9000px';
        return settled().then(settled);
      });
    `);
    expect(await tab.evaluate('win.scrollY')).toBe(1500);
  });

  it('returns to a position once a font loads', async () => {
    await replay([
      ...page([el(10, 'div', 'height: 700px')]),
      scroll(100, 1500),
    ]);
    await tab.evaluate('replayer.pause(200)');
    await tab.evaluate('settled()');
    await tab.evaluate(`
      node(10).style.height = '9000px';
      win.document.fonts.dispatchEvent(new Event('loadingdone'));
      settled();
    `);
    expect(await tab.evaluate('win.scrollY')).toBe(1500);
  });
});
