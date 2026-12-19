import * as fs from 'fs';
import * as path from 'path';
import { vi } from 'vitest';
import { EventType, IncrementalSource, type eventWithTime } from '@rrweb/types';
import { launchPuppeteer } from '../utils';
import type * as puppeteer from 'puppeteer';
import hoverEvents from '../events/hover';
import scrollEvents from '../events/scroll';
import iframeEvents from '../events/iframe-shadowdom-hover';

const base = hoverEvents.slice(0, 4);
const BODY = 14;
const t0 = base[3].timestamp;
const positions = (from: number, n: number) =>
  Array.from({ length: n }, (_, i) => ({
    x: 100 + from + i * 10,
    y: 100 + Math.sin((from + i * 10) / 40) * 40,
    id: BODY,
    timeOffset: (i - n) * 50,
  }));
const mouseMove = (ts: number, n: number): eventWithTime => ({
  type: EventType.IncrementalSnapshot,
  data: { source: IncrementalSource.MouseMove, positions: positions(0, n) },
  timestamp: ts,
});
const events: eventWithTime[] = [
  ...base,
  mouseMove(t0 + 1000, 10),
  mouseMove(t0 + 1500, 10),
  mouseMove(t0 + 2000, 10),
  {
    type: EventType.IncrementalSnapshot,
    data: { source: IncrementalSource.Scroll, id: 1, x: 0, y: 0 },
    timestamp: t0 + 3000,
  },
];

describe('cursor.smooth', () => {
  vi.setConfig({ testTimeout: 20_000, hookTimeout: 30_000 });
  let browser: puppeteer.Browser;
  let page: puppeteer.Page;
  let code: string;

  beforeAll(async () => {
    browser = await launchPuppeteer();
    code = fs.readFileSync(
      path.resolve(__dirname, '../../dist/rrweb.umd.cjs'),
      'utf8',
    );
  });
  afterAll(async () => browser.close());

  it('moves the cursor every frame between samples', async () => {
    page = await browser.newPage();
    await page.goto('about:blank');
    await page.evaluate(code);
    await page.evaluate(`let events = ${JSON.stringify(events)}`);
    const r = await page.evaluate(`(async () => {
      const replayer = new rrweb.Replayer(events, { cursor: { smooth: true } });
      replayer.play(500);
      const m = document.querySelector('.replayer-mouse');
      const seen = [];
      const start = performance.now();
      while (performance.now() - start < 2200) {
        await new Promise((r) => requestAnimationFrame(r));
        seen.push(m.style.left + '|' + m.style.top);
      }
      // Recorded x values are multiples of 10, so any other left is interpolated.
      const between = seen.filter((p) => parseFloat(p) % 10 !== 0).length;
      return { frames: seen.length, distinct: new Set(seen).size, between, sample: seen.filter((_, i) => i % 20 === 0) };
    })()`);
    console.log(JSON.stringify(r));
    expect(r.distinct).toBeGreaterThan(40);
    expect(r.between).toBeGreaterThan(20);
    await page.close();
  });
});

describe('mouseTail.taper', () => {
  vi.setConfig({ testTimeout: 20_000, hookTimeout: 30_000 });
  let browser: puppeteer.Browser;
  let code: string;

  beforeAll(async () => {
    browser = await launchPuppeteer();
    code = fs.readFileSync(
      path.resolve(__dirname, '../../dist/rrweb.umd.cjs'),
      'utf8',
    );
  });
  afterAll(async () => browser.close());

  const strokeWidths = async (mouseTail: unknown) => {
    const page = await browser.newPage();
    await page.goto('about:blank');
    await page.evaluate(code);
    await page.evaluate(`let events = ${JSON.stringify(events)}`);
    const widths = await page.evaluate(`(async () => {
      const widths = new Set();
      const stroke = CanvasRenderingContext2D.prototype.stroke;
      CanvasRenderingContext2D.prototype.stroke = function (...args) {
        widths.add(this.lineWidth);
        return stroke.apply(this, args);
      };
      const replayer = new rrweb.Replayer(events, { mouseTail: ${JSON.stringify(
        mouseTail,
      )} });
      replayer.play(500);
      await new Promise((r) => setTimeout(r, 1500));
      return [...widths];
    })()`);
    await page.close();
    return widths as number[];
  };

  it('narrows the trail toward its end', async () => {
    const widths = await strokeWidths({ lineWidth: 3, taper: true });
    expect(widths.length).toBeGreaterThan(2);
    expect(Math.min(...widths)).toBeLessThan(3);
  });

  it('keeps one width without it', async () => {
    expect(await strokeWidths({ lineWidth: 3 })).toEqual([3]);
  });
});
