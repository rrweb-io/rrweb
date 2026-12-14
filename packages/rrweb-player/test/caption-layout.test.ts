import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { EventType } from '@rrweb/types';
import type { eventWithTime } from '@rrweb/types';
import { expect, it } from 'vitest';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const text = 'Click Save to create your project. '.repeat(16).trimEnd();
const events: eventWithTime[] = [
  {
    type: EventType.Meta,
    timestamp: 0,
    data: { href: 'https://example.com', width: 800, height: 400 },
  },
  {
    type: EventType.Annotation,
    timestamp: 2000,
    data: { type: 'caption', text },
  },
  {
    type: EventType.Custom,
    timestamp: 10000,
    data: { tag: 'end', payload: {} },
  },
];

// Use the built player in Chromium to test actual layout and scrolling.
const script = `
import { readFileSync } from 'node:fs';
import puppeteer from 'puppeteer';
const [dist, events] = [process.argv[1], JSON.parse(process.argv[2])];
const browser = await puppeteer.launch({
  headless: 'new',
  executablePath: process.env.PUPPETEER_EXECUTABLE_PATH,
  args: ['--no-sandbox', '--disable-setuid-sandbox'],
});
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 800 });
  await page.setContent(
    '<style>' + readFileSync(dist + 'style.css', 'utf8') + '</style><div id="target"></div>',
  );
  await page.addScriptTag({ content: readFileSync(dist + 'rrweb-player.umd.cjs', 'utf8') });
  const layouts = await page.evaluate(async (events) => {
    const target = document.getElementById('target');
    const results = [];
    for (const [width, height, captionStyle] of [
      [320, 180],
      [390, 600, { fontSize: '32px', position: 'top-right' }],
      [800, 240, { fontSize: '32px' }],
      [800, 450, { fontSize: '32px' }],
    ]) {
      const player = new window.rrwebPlayer({
        target,
        props: { events, width, height, captionStyle, autoPlay: false },
      });
      player.goto(2000, false);
      await new Promise(requestAnimationFrame);
      const caption = target.querySelector('.rr-player__caption');
      const viewport = target.querySelector('.rr-player__viewport');
      const bounds = caption.getBoundingClientRect();
      const frame = viewport.getBoundingClientRect();
      caption.scrollTop = caption.scrollHeight;
      results.push({
        fontSize: parseFloat(getComputedStyle(caption).fontSize),
        heightShare: bounds.height / frame.height,
        widthShare: bounds.width / frame.width,
        top: bounds.top - frame.top,
        text: caption.textContent,
        scrolls: caption.scrollTop > 0,
      });
      player.$destroy();
    }
    return results;
  }, events);
  console.log(JSON.stringify(layouts));
} finally {
  await browser.close();
}
`;

it('keeps captions readable and scrollable in small replay viewports', async () => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['--input-type=module', '-e', script, dist, JSON.stringify(events)],
    { cwd: fileURLToPath(new URL('.', import.meta.url)) },
  );
  const [small, narrow, short, desktop] = JSON.parse(stdout);
  for (const layout of [small, narrow, short]) {
    expect(layout.heightShare).toBeLessThanOrEqual(0.33);
    expect(layout.widthShare).toBeLessThanOrEqual(0.84);
    expect(layout.text).toBe(text);
    expect(layout.scrolls).toBe(true);
  }
  expect(small.fontSize).toBe(14);
  expect(narrow.fontSize).toBe(18);
  expect(narrow.top).toBe(8);
  expect(short.fontSize).toBe(18);
  expect(desktop.fontSize).toBe(32);
}, 30000);
