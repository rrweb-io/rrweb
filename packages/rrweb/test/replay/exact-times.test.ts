import * as fs from 'fs';
import * as path from 'path';
import type { Browser, Page } from 'puppeteer';
import { EventType, IncrementalSource, NodeType } from '@rrweb/types';
import type { eventWithTime } from '@rrweb/types';
import { launchPuppeteer } from '../utils';

const T = 1_000_000;
const scroll = (t: number, y: number): eventWithTime => ({
  type: EventType.IncrementalSnapshot,
  timestamp: T + t,
  data: { source: IncrementalSource.Scroll, id: 1, x: 0, y },
});
const custom = (t: number, tag: string): eventWithTime => ({
  type: EventType.Custom,
  timestamp: T + t,
  data: { tag, payload: {} },
});
const element = (id: number, tagName: string, style = '') => ({
  type: NodeType.Element,
  id,
  tagName,
  attributes: { style },
  childNodes: [] as unknown[],
});
const html = element(2, 'html');
const body = element(3, 'body');
html.childNodes = [body];
body.childNodes = [element(4, 'div', 'height: 9000px')];
const page = [
  {
    type: EventType.Meta,
    timestamp: T,
    data: { href: 'about:blank', width: 800, height: 600 },
  },
  {
    type: EventType.FullSnapshot,
    timestamp: T + 1,
    data: {
      node: { type: NodeType.Document, id: 1, childNodes: [html] },
      initialOffset: { top: 0, left: 0 },
    },
  },
] as eventWithTime[];

describe('events at the end or at the time of a pause', () => {
  vi.setConfig({ testTimeout: 20_000 });

  let browser: Browser;
  let tab: Page;

  beforeAll(async () => {
    browser = await launchPuppeteer();
  });
  beforeEach(async () => {
    tab = await browser.newPage();
    await tab.evaluate(
      fs.readFileSync(
        path.resolve(__dirname, '../../dist/rrweb.umd.cjs'),
        'utf8',
      ),
    );
  });
  afterEach(() => tab.close());
  afterAll(() => browser.close());

  /** Creates a replayer that lists what it plays. */
  const replay = (events: eventWithTime[]) =>
    tab.evaluate(`
      var replayer = new rrweb.Replayer(${JSON.stringify([
        ...page,
        ...events,
      ])}, { showWarning: false });
      var wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      var played = [];
      replayer.on('event-cast', ({ timestamp, data }) =>
        played.push(data.tag ?? timestamp - ${T}));
      var scrollY = () => replayer.iframe.contentWindow.scrollY;
      0;
    `);

  it('applies the last event when it pauses at the end', async () => {
    await replay([scroll(100, 300), scroll(200, 1700)]);
    const seen = await tab.evaluate(`
      (async () => {
        replayer.play();
        await new Promise((end) => replayer.on('finish', end));
        replayer.pause(replayer.getMetaData().totalTime);
        return [scrollY(), replayer.getCurrentTime()];
      })()
    `);
    expect(seen).toEqual([1700, 200]);
    await tab.evaluate('replayer.pause(200)');
    expect(await tab.evaluate('replayer.getCurrentTime()')).toBe(200);
  });

  it('applies the last event when it seeks to the end after another seek', async () => {
    await replay([scroll(100, 300), scroll(200, 1700)]);
    await tab.evaluate('replayer.pause(150)');
    await tab.evaluate('replayer.pause(200)');
    expect(await tab.evaluate('scrollY()')).toBe(1700);
  });

  it('reports where a handler went during a seek to the end', async () => {
    await replay([custom(100, 'a'), custom(200, 'last')]);
    await tab.evaluate(`
      let sought = false;
      replayer.on('event-cast', ({ data }) => {
        if (sought || data.tag !== 'a') return;
        sought = true;
        replayer.pause(150);
      });
      replayer.pause(200);
    `);
    expect(await tab.evaluate('replayer.getCurrentTime()')).toBe(150);
  });

  it('applies an event that is added at the end after a seek there', async () => {
    await replay([scroll(100, 300), custom(200, 'last')]);
    await tab.evaluate(`
      replayer.pause(200);
      replayer.addEvent(${JSON.stringify(scroll(200, 1700))});
      replayer.addEvent(${JSON.stringify(custom(400, 'later'))});
      replayer.pause(250);
    `);
    expect(await tab.evaluate('scrollY()')).toBe(1700);
  });

  it('leaves the events at any other time to playback', async () => {
    await replay([scroll(100, 300), scroll(200, 1700), scroll(260, 2500)]);
    await tab.evaluate('replayer.pause(200)');
    expect(await tab.evaluate('played.slice()')).toEqual([0, 1, 100]);
    await tab.evaluate('replayer.play(200); wait(300)');
    expect(await tab.evaluate('played')).toEqual([0, 1, 100, 200, 260]);
  });

  it.each([
    ['while it plays', 'replayer.play()'],
    ['during another seek', 'replayer.pause(200)'],
    [
      'for an event that was added',
      `replayer.play();
       replayer.addEvent(${JSON.stringify(custom(300, 'last'))})`,
    ],
  ])('does not loop when handlers seek to the end %s', async (_, start) => {
    await replay([custom(200, 'before'), custom(200, 'last')]);
    await tab.evaluate(`
      var calls = [];
      for (const type of ['custom-event', 'event-cast'])
        replayer.on(type, ({ data, timestamp }) => {
          const end = replayer.getMetaData().totalTime;
          // stop a loop
          if (data.tag !== 'last' || timestamp - ${T} !== end) return;
          if (calls.push(type) > 9) return;
          replayer.pause(end);
        });
      ${start};
      wait(500);
    `);
    expect(await tab.evaluate('calls')).toEqual(['custom-event', 'event-cast']);
  });

  it('does not play a batch of mouse moves again after a click', async () => {
    await replay([
      scroll(150, 300),
      custom(200, 'click'),
      {
        type: EventType.IncrementalSnapshot,
        timestamp: T + 200,
        data: {
          source: IncrementalSource.MouseMove,
          positions: [{ x: 1, y: 1, id: 4, timeOffset: -100 }],
        },
      },
      scroll(5000, 0),
    ]);
    await tab.evaluate(`
      replayer.on('event-cast', ({ data }) => {
        if (data.tag === 'click') replayer.pause();
      });
      replayer.play();
      wait(400);
    `);
    await tab.evaluate('replayer.play(250); wait(100)');
    expect(await tab.evaluate('played')).toEqual([0, 1, 200, 150, 'click']);
  });

  it('plays events once when a handler seeks while it resumes', async () => {
    await replay([
      custom(100, 'a'),
      custom(200, 'b'),
      custom(200, 'c'),
      scroll(5000, 0),
    ]);
    await tab.evaluate(`
      replayer.on('event-cast', ({ data }) => {
        if (data.tag === 'a') replayer.pause();
        if (data.tag === 'b') replayer.pause(225);
      });
      replayer.play();
      wait(200).then(() => replayer.play(210)).then(() => wait(100));
    `);
    expect(await tab.evaluate('played')).toEqual([0, 1, 'a', 'b', 'c']);
  });

  it('applies the last event after a stall at the end', async () => {
    await replay([scroll(100, 300), scroll(200, 1700)]);
    const y = await tab.evaluate(`
      let stalled = true;
      const stall = (t) => {
        if (!stalled || t <= 200) return false;
        replayer.stall(t);
        return true;
      };
      replayer.addStallController({
        registerEvent() {},
        isStallMarker: () => false,
        stallOnPlay: stall,
        stallOnPause: stall,
      });
      replayer.pause(200);
      stalled = false;
      replayer.clearStall();
      scrollY();
    `);
    expect(y).toBe(1700);
  });

  it('can pause a live replay without events', async () => {
    await tab.evaluate(`
      replayer = new rrweb.Replayer([], { liveMode: true });
      replayer.startLive();
      replayer.pause(0);
    `);
  });

  it('leaves the last event to the first frame when it plays from the end', async () => {
    await replay([scroll(100, 300), scroll(200, 1700)]);
    expect(await tab.evaluate('replayer.play(200); played.slice()')).toEqual([
      0, 1, 100,
    ]);
    await tab.evaluate('wait(100)');
    expect(await tab.evaluate('played')).toEqual([0, 1, 100, 200]);
  });

  it('does not play events again that came with the start of a batch of mouse moves', async () => {
    await replay([
      scroll(100, 300),
      scroll(100, 1700),
      {
        type: EventType.IncrementalSnapshot,
        timestamp: T + 200,
        data: {
          source: IncrementalSource.MouseMove,
          positions: [
            { x: 1, y: 1, id: 4, timeOffset: -100 },
            { x: 2, y: 2, id: 4, timeOffset: 0 },
          ],
        },
      },
      scroll(5000, 0),
    ]);
    await tab.evaluate('replayer.play(); wait(300)');
    for (let i = 0; i < 2; i++)
      await tab.evaluate(`
        replayer.pause();
        replayer.play(replayer.getCurrentTime());
        wait(50);
      `);
    const all = (await tab.evaluate('played')) as unknown[];
    expect(all.filter((event) => event === 100)).toHaveLength(2);
  });

  it('does not loop when a handler seeks to the end a little later', async () => {
    await replay([scroll(100, 300), custom(200, 'last')]);
    await tab.evaluate(`
      var calls = 0;
      replayer.on('event-cast', async ({ data }) => {
        await 0;
        // stop a loop
        if (data.tag === 'last' && ++calls < 5) replayer.pause(200);
      });
      replayer.play();
      wait(500);
    `);
    expect(await tab.evaluate('calls')).toBe(1);
  });

  it('resumes when PLAY is sent without a time', async () => {
    await replay([custom(200, 'a'), scroll(5000, 0)]);
    await tab.evaluate(`
      replayer.pause(50);
      replayer.service.send('PLAY');
      wait(300);
    `);
    expect(await tab.evaluate('played')).toEqual([0, 1, 'a']);
  });

  it('skips every event of a millisecond again after a seek to the start', async () => {
    await replay([scroll(100, 300), scroll(100, 1700), scroll(5000, 0)]);
    for (const t of [150, 0, 150]) await tab.evaluate(`replayer.pause(${t})`);
    expect(await tab.evaluate('scrollY()')).toBe(1700);
  });

  it('rebuilds the page when it plays from the event it was paused on', async () => {
    await replay([custom(200, 'here'), scroll(5000, 0)]);
    await tab.evaluate(`
      replayer.on('event-cast', ({ data }) => {
        if (data.tag === 'here') replayer.pause();
      });
      replayer.play();
      wait(300);
    `);
    await tab.evaluate('played = []; replayer.play(200); wait(100)');
    expect(await tab.evaluate('played')).toEqual([0, 1, 'here']);
  });

  it('does not play an event again that was added in the last millisecond', async () => {
    await replay([custom(200, 'a'), custom(200, 'b'), scroll(5000, 0)]);
    await tab.evaluate(`
      replayer.play();
      replayer.addEvent(${JSON.stringify(custom(200, 'added'))});
      wait(300);
    `);
    await tab.evaluate('replayer.pause(400)');
    const all = (await tab.evaluate('played')) as unknown[];
    expect(all.slice(2).sort()).toEqual(['a', 'added', 'b']);
  });

  it('does not play an event again that a handler seeked past', async () => {
    await replay([
      custom(100, 'pause'),
      custom(200, 'a'),
      custom(200, 'b'),
      scroll(5000, 0),
    ]);
    await tab.evaluate(`
      var sought = false;
      replayer.on('event-cast', ({ data }) => {
        if (data.tag === 'pause') replayer.pause();
      });
      replayer.on('custom-event', ({ data }) => {
        if (sought || data.tag !== 'a') return;
        sought = true;
        replayer.pause(250);
      });
      replayer.play();
      wait(200).then(() => replayer.play(110)).then(() => wait(200));
    `);
    await tab.evaluate('replayer.play(250); wait(100)');
    const all = (await tab.evaluate('played')) as unknown[];
    // the seek plays the event of the handler too
    expect(all.slice(3).sort()).toEqual(['a', 'a', 'b']);
  });

  it.each(['first', 'second'])(
    'resumes with the rest of a millisecond after a pause at its %s event',
    async (tag) => {
      await replay([
        scroll(100, 300),
        custom(200, 'first'),
        custom(200, 'second'),
        scroll(200, 1700),
        scroll(5000, 0),
      ]);
      await tab.evaluate(`
        replayer.on('event-cast', ({ data }) => {
          if (data.tag === '${tag}') replayer.pause();
        });
        0;
      `);
      const all = [0, 1, 100, 'first', 'second', 200];
      // the second viewing starts over
      for (let viewing = 1; viewing <= 2; viewing++) {
        await tab.evaluate('played = []; replayer.play(0); wait(400)');
        expect(await tab.evaluate('played')).toEqual(
          all.slice(0, all.indexOf(tag) + 1),
        );
        await tab.evaluate(
          // a resume at the time of the last played event plays it again
          'replayer.play(replayer.getCurrentTime() + 1); wait(200)',
        );
        expect(await tab.evaluate('played')).toEqual(all);
      }
    },
  );
});
