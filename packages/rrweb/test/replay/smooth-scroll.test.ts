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
  });

  it('stops at a new page, which reuses the node ids', () => {
    const navigated = [events[0], snapshot([], '', 200), events[2]];
    expect(nextScroll(navigated, 1, T)).toBeUndefined();
  });

  it('stops at a click, which may have caused the scroll', () => {
    expect(
      nextScroll([events[0], click(390), events[2]], 1, T),
    ).toBeUndefined();
  });
});

describe('smoothScroll', () => {
  vi.setConfig({ testTimeout: 20_000, hookTimeout: 30_000 });
  let browser: puppeteer.Browser;
  let code: string;
  let tab: puppeteer.Page;
  let loadImages: () => void;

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
  afterEach(async () => tab.close());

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
    expect(seen.filter((y) => y > 1000 && y < 2000).length).toBeGreaterThan(3);
    expect(seen[seen.length - 1]).toBe(2000);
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

  it('reaches a position in an iframe once an image loads there', async () => {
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
    await tab.evaluate('replayer.pause(200)');
    await tab.evaluate('settled()');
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
    await tab.evaluate('replayer.pause(200); settled()');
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
      replayer.addStallController({
        registerEvent() {},
        isStallMarker: (event) => event.type === ${EventType.Custom},
        stallOnPlay: () => false,
        stallOnPause: () => false,
      });
      replayer.play(250);
      settled().then(() => [replayer.isStalled(), win.scrollY]);
    `);
    expect(result).toEqual([true, 1000]);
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
    const events = page([box, image(13), el(14, 'div', 'height: 700px')]);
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
