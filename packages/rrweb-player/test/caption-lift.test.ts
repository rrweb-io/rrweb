import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { EventType } from '@rrweb/types';
import type { eventWithTime } from '@rrweb/types';
import { expect, it } from 'vitest';

// Run Puppeteer in a Node process because the player tests resolve browser exports.
const dist = fileURLToPath(new URL('../dist/', import.meta.url));

const start = 1700000000000;
const events: eventWithTime[] = [
  {
    type: EventType.Meta,
    timestamp: start,
    data: { href: 'https://example.com', width: 800, height: 400 },
  },
  {
    type: EventType.Annotation,
    timestamp: start + 2000,
    data: { type: 'caption', text: 'Click Save' },
  },
  {
    type: EventType.Annotation,
    timestamp: start + 2000,
    data: {
      type: 'timelineMarker',
      text: 'Click Save to create your project.',
    },
  },
  {
    type: EventType.Custom,
    timestamp: start + 10000,
    data: { tag: 'end', payload: {} },
  },
];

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
  await page.bringToFront();
  await page.setViewport({ width: 1200, height: 800 });
  await page.setContent(
    '<style>' + readFileSync(dist + 'style.css', 'utf8') + '</style><div id="target"></div>',
  );
  await page.addScriptTag({ content: readFileSync(dist + 'rrweb-player.umd.cjs', 'utf8') });
  await page.evaluate((events) => {
    new window.rrwebPlayer({
      target: document.getElementById('target'),
      props: { events, autoPlay: false },
    }).goto(2000, false);
  }, events);
  await page.waitForSelector('.rr-player__caption');
  const top = () =>
    page.evaluate(
      () =>
        document.querySelector('.rr-player__caption').getBoundingClientRect().top -
        document.querySelector('.rr-player__viewport').getBoundingClientRect().top,
    );
  const resting = await top();
  const panel = '.rr-custom-event__timeline-marker-panel';
  await page.hover('button.rr-custom-event[aria-haspopup="dialog"]');
  await page.waitForSelector(panel, { visible: true, timeout: 5000 });
  await page.waitForSelector('.rr-player__caption--raised', { timeout: 5000 });
  const open = await top();
  await page.keyboard.press('Escape');
  await page.waitForSelector(panel, { hidden: true, timeout: 5000 });
  const dismissed = await top();
  console.log(JSON.stringify({ resting, open, dismissed }));
} finally {
  await browser.close();
}
`;

it('moves a covered bottom caption to the top and keeps it there', async () => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['--input-type=module', '-e', script, dist, JSON.stringify(events)],
    { cwd: fileURLToPath(new URL('.', import.meta.url)) },
  );
  const { resting, open, dismissed } = JSON.parse(stdout);
  expect(resting).toBeGreaterThan(200);
  expect(open).toBe(24);
  expect(dismissed).toBe(24);
}, 30000);
