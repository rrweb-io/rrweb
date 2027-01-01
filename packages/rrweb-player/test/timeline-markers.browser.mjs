// Run against the built package so exports, styles and native keyboard behavior are exercised.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium, firefox, webkit } from 'playwright';
import { assertOnePopup } from './one-popup.mjs';
import { assertPopupSpacing } from './popup-spacing.mjs';
import { EventType } from '@rrweb/types';

const timedMarker = (name) => new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?: \\([^)]*\\))?\\. `);

const html = `<!doctype html><html><head><link rel="stylesheet" href="/style.css"></head>
<body><div id="player"></div><script type="module">
import Player from '/rrweb-player.js';
const start = 1700000000000;
window.events = [
 { type: 4, timestamp: start, data: {href:'https://example.com',width:800,height:400} },
 { type: ${EventType.Annotation}, timestamp: start+2000, data: {type:'timelineMarker',text:'Recorded'} },
 { type: 5, timestamp: start+10000, data: {tag:'end',payload:{}} },
];
window.original = JSON.stringify(events);
window.selections = [];
window.cancel = false;
window.player = new Player({target:document.querySelector('#player'),props:{events,width:800,height:400,autoPlay:false,skipInactive:false,features:{timeline:{markers:{onSelect(selection){
 selections.push({id:selection.id,source:selection.source,timeOffset:selection.timeOffset});
 if(cancel){selection.preventDefault();player.goto(Math.max(0,selection.timeOffset-300),true);}
}}}}}});
player.goto(0,false);
</script></body></html>`;
// A host that sets range markers and stacks of its own.
const rangesHtml = `<!doctype html><html><head><link rel="stylesheet" href="/style.css"></head>
<body><div id="player"></div><button id="elsewhere">Elsewhere</button><script type="module">
import Player from '/rrweb-player.js';
const start = 1700000000000;
const events = [
 { type: 4, timestamp: start, data: {href:'https://example.com',width:800,height:400} },
 { type: 5, timestamp: start+10000, data: {tag:'end',payload:{}} },
];
window.selections = [];
let items = [
 { id: 'a', timeOffset: 8000, text: 'A' },
 { id: 'b', timeOffset: 8000, text: 'B' },
];
window.player = new Player({target:document.querySelector('#player'),props:{events,width:800,height:400,autoPlay:false,skipInactive:false,features:{timeline:{seekPreview:true,markers:{items,
 onSelect(selection){ selections.push(selection.id); },
}}}}});
window.setItems = (next) => { items = next; player.setTimelineMarkers(items); };
window.getItems = () => items;
player.goto(0,false);
</script></body></html>`;
const chaptersHtml = `<!doctype html><html><head><link rel="stylesheet" href="/style.css"></head>
<body><div id="player"></div><script type="module">
import Player from '/rrweb-player.js';
const start = 1700000000000;
const clicks = Array.from({ length: 40 }, (_, i) => ({ type: 3, timestamp: start + 200 * i, data: { source: 2, type: 2, id: 1, x: 10, y: 10 } }));
const events = [
 { type: 4, timestamp: start, data: {href:'https://example.com',width:800,height:400} },
 ...clicks,
 { type: 5, timestamp: start+10000, data: {tag:'end',payload:{}} },
];
let items = [
 { id: 'c1', kind: 'chapter', timeOffset: 0, endOffset: 5000, text: 'Browse' },
 { id: 'c2', kind: 'chapter', timeOffset: 5000, endOffset: 10000, text: 'Checkout' },
];
window.player = new Player({target:document.querySelector('#player'),props:{events,width:800,height:400,autoPlay:false,skipInactive:false,features:{toolbar:true,timeline:{seekPreview:true,markers:{items,
 kinds:{ chapter:{ label:'Chapters', display:'chapter' } },
}}}}});
player.goto(0,false);
</script></body></html>`;
// One marker of each kind and a stack with a current marker, for checking
// how previews and lists are laid out.
const previewsHtml = `<!doctype html><html><head><link rel="stylesheet" href="/style.css"></head>
<body><div id="player"></div><script type="module">
import Player from '/rrweb-player.js';
const start = 1700000000000;
const events = [
 { type: 4, timestamp: start, data: {href:'https://example.com',width:800,height:400} },
 { type: ${EventType.Annotation}, timestamp: start+2000, data: {type:'timelineMarker',text:'Recorded note'} },
 { type: 5, timestamp: start+3000, data: {tag:'checkout',payload:{}} },
 { type: 5, timestamp: start+10000, data: {tag:'end',payload:{}} },
];
const items = window.items = [
 { id: 'c1', kind: 'chapter', timeOffset: 0, endOffset: 10000, text: 'Browse' },
 { id: 'p1', kind: 'pageview', timeOffset: 1000, text: '/invoices' },
 { id: 'n1', timeOffset: 4500, text: 'A long note that runs well past the width a preview may take, so it has to wrap onto several lines' },
 { id: 'r1', timeOffset: 6000, endOffset: 7000, text: 'Range' },
 { id: 's1', timeOffset: 8500, label: 'Step 1', text: 'Clicks the name field' },
 { id: 's2', timeOffset: 8500, label: 'Step 2', text: 'Saves the profile' },
];
window.player = new Player({target:document.querySelector('#player'),props:{events,width:800,height:400,autoPlay:false,skipInactive:false,features:{toolbar:true,timeline:{seekPreview:true,markers:{items,active:'s2',
 kinds:{ chapter:{ label:'Chapters', display:'chapter' }, pageview:{ label:'Page views', display:'dot', color:'#378add' } },
}}}}});
player.goto(0,false);
</script></body></html>`;
// A tick and a dot in each place: notes and clicks below the track, flags and
// page views on it, alerts and visits above it.
const placementsHtml = (dark) =>
  previewsHtml
    .replace("pageview:{ label:'Page views', display:'dot', color:'#378add' }", "pageview:{ label:'Page views', display:'dot', color:'#378add', placement:'track' }, flag:{ label:'Flags', color:'#1d9e75', placement:'track' }, alert:{ label:'Alerts', color:'#e24b4a', placement:'above' }, visit:{ label:'Visits', display:'dot', color:'#7f77dd', placement:'above' }, click:{ label:'Clicks', display:'dot', color:'#ba7517' }")
    .replace(" { id: 'p1', kind: 'pageview', timeOffset: 1000, text: '/invoices' },", " { id: 'p1', kind: 'pageview', timeOffset: 1000, text: '/invoices' },\n { id: 'f1', kind: 'flag', timeOffset: 2500, text: 'Rage click' },\n { id: 'v1', kind: 'visit', timeOffset: 3500, text: 'Returning' },\n { id: 'a1', kind: 'alert', timeOffset: 5500, text: 'Payment failed' },\n { id: 'k1', kind: 'click', timeOffset: 7500, text: 'Save' },")
    .replace('<div id="player">', dark ? '<div id="player" style="--rrweb-player-surface: #111; --rrweb-player-text: #eee">' : '<div id="player">');
// The chapters page with an alert placed above the track.
const chaptersAboveHtml = chaptersHtml
  .replace("kinds:{ chapter:{ label:'Chapters', display:'chapter' } }", "kinds:{ chapter:{ label:'Chapters', display:'chapter' }, alert:{ label:'Alerts', color:'#e24b4a', placement:'above' } }")
  .replace(" { id: 'c2', kind: 'chapter', timeOffset: 5000, endOffset: 10000, text: 'Checkout' },", " { id: 'c2', kind: 'chapter', timeOffset: 5000, endOffset: 10000, text: 'Checkout' },\n { id: 'a1', kind: 'alert', timeOffset: 2500, text: 'Payment failed' },");
// A narrow player with many short chapters and one long one.
const chaptersManyHtml = chaptersHtml
  .replace('props:{events,width:800,height:400', 'props:{events,width:360,height:240')
  .replace(" { id: 'c1', kind: 'chapter', timeOffset: 0, endOffset: 5000, text: 'Browse' },\n { id: 'c2', kind: 'chapter', timeOffset: 5000, endOffset: 10000, text: 'Checkout' },",
    Array.from({ length: 12 }, (_, i) => ` { id: 's${i}', kind: 'chapter', timeOffset: ${i * 250}, endOffset: ${(i + 1) * 250}, text: 'Step ${i + 1} of the onboarding' },`).join('\n') + "\n { id: 'long', kind: 'chapter', timeOffset: 3000, endOffset: 10000, text: 'Checkout, payment, shipping details and the confirmation email' },");
const server = createServer(async (request, response) => {
  const file = /^\/([\w.-]+\.js|style\.css)$/.exec(request.url)?.[1];
  response.setHeader(
    'Content-Type',
    file?.endsWith('.js') ? 'text/javascript' : file ? 'text/css' : 'text/html',
  );
  response.end(
    file
      ? await readFile(new URL(`../dist/${file}`, import.meta.url))
      : request.url === '/ranges'
      ? rangesHtml
      : request.url === '/chapters'
      ? chaptersHtml
      : request.url === '/previews'
      ? previewsHtml
      : request.url === '/placements' || request.url === '/placements-dark'
      ? placementsHtml(request.url.endsWith('dark'))
      : request.url === '/previews-dark'
      ? previewsHtml.replace('<div id="player">', '<div id="player" style="--rrweb-player-surface: #111; --rrweb-player-text: #eee">')
      : request.url === '/chapters-above'
      ? chaptersAboveHtml
      : request.url === '/chapters-many'
      ? chaptersManyHtml
      : request.url === '/chapters-narrow'
      ? chaptersHtml.replace('width:800,height:400,autoPlay', 'width:260,height:200,autoPlay')
      : request.url === '/chapters-dark'
      ? chaptersHtml.replace('<div id="player">', '<div id="player" style="--rrweb-player-surface: #111; --rrweb-player-text: #eee">')
      : html,
  );
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const engines = { chromium, firefox, webkit };
const only = process.env.ENGINES?.split(',') ?? Object.keys(engines);
try {
  for (const name of only) {
    const browser = await engines[name].launch({ headless: true });
    try {
      await markers(browser, name);
      await ranges(browser);
      await chapters(browser);
      await foldedChapters(browser);
      await trackRows(browser);
      console.log(`${name}: passed`);
    } finally {
      await browser.close();
    }
  }
} finally {
  await new Promise((resolve) => server.close(resolve));
}

async function markers(browser, name) {
  // Safari moves focus to buttons with Option-Tab unless set otherwise.
  const tab = name === 'webkit' ? 'Alt+Tab' : 'Tab';
  const page = await browser.newPage({
    viewport: { width: 1200, height: 800 },
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => !!window.player);
  const recorded = page.getByRole('button', {
    name: timedMarker('Timeline marker: Recorded'),
  });
  await recorded.focus();
  await page.keyboard.press('Enter');
  assert.equal(
    await page.evaluate(() => player.getReplayer().getCurrentTime()),
    2000,
  );
  assert.equal(
    await page.evaluate(() => player.getReplayer().service.state.value),
    'paused',
  );
  const tooltip = page.getByRole('tooltip');
  await tooltip.waitFor({ state: 'visible' });
  assert.ok(
    (await tooltip.evaluate((el) => el.getBoundingClientRect().bottom)) <
      (await page
        .locator('.rr-progress')
        .evaluate((el) => el.getBoundingClientRect().top)),
  );
  await page.keyboard.press('Escape');
  assert.equal(
    await recorded.evaluate((el) => el === document.activeElement),
    true,
  );
  assert.equal(await tooltip.count(), 0);

  // Point, range, and stacked markers share one chronological tab order.
  await page.evaluate(() => player.setTimelineMarkers([
    { id: 'later', timeOffset: 8000, text: 'Later point' },
    { id: 'range', timeOffset: 4000, endOffset: 6000, text: 'Middle range' },
    { id: 'stack-a', timeOffset: 3000, text: 'First stacked point' },
    { id: 'stack-b', timeOffset: 3000, text: 'Second stacked point' },
  ]));
  await page.getByRole('slider', { name: 'Playback position' }).focus();
  const focusedName = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
  await page.keyboard.press(tab);
  assert.match(await focusedName(), /Recorded\. At 00:02/);
  await page.keyboard.press(tab);
  assert.match(await focusedName(), /First stacked point\. At 00:03.*Second stacked point\. At 00:03/);
  await page.keyboard.press(tab);
  assert.match(await focusedName(), /Middle range\. From 00:04 to 00:06/);
  await page.keyboard.press(tab);
  assert.match(await focusedName(), /Later point\. At 00:08/);
  await page.keyboard.press(`Shift+${tab}`);
  assert.match(await focusedName(), /Middle range\. From 00:04 to 00:06/);

  // Regeneration can move a keyed node without disconnecting it.
  await page.evaluate(() =>
    player.setTimelineMarkers([
      { id: 'reorder-a', timeOffset: 1000, text: 'Reorder A' },
      { id: 'reorder-b', timeOffset: 4000, text: 'Reorder B' },
      { id: 'reorder-c', timeOffset: 7000, text: 'Reorder C' },
    ]),
  );
  const reordered = page.getByRole('button', {
    name: timedMarker('Timeline marker: Reorder A'),
  });
  await reordered.focus();
  await page.evaluate(() => {
    window.originalTrigger = document.activeElement;
    player.setTimelineMarkers([
      { id: 'reorder-a', timeOffset: 7000, text: 'Reorder A' },
      { id: 'reorder-b', timeOffset: 4000, text: 'Reorder B' },
      { id: 'reorder-c', timeOffset: 1000, text: 'Reorder C' },
    ]);
  });
  assert.equal(
    await reordered.evaluate(
      (el) => el === document.activeElement && el === window.originalTrigger,
    ),
    true,
  );
  assert.equal(
    await reordered.evaluate((el) => el.getBoundingClientRect().width),
    20,
  );
  // A new first member turns the focused marker into a stack; focus moves to
  // the stack, Enter opens its list at the first choice, and Escape returns.
  await page.evaluate(() =>
    player.setTimelineMarkers([
      { id: 'panel-first', timeOffset: 6990, text: 'Panel first' },
      { id: 'reorder-a', timeOffset: 7000, text: 'Reorder A' },
    ]),
  );
  assert.equal(
    await page.evaluate(() =>
      document.activeElement.getAttribute('aria-label'),
    ),
    '2 timeline markers: Panel first. At 00:06. Timeline marker: Reorder A. At 00:07',
  );
  await page.keyboard.press('Enter');
  await page.getByRole('dialog').waitFor({ state: 'visible' });
  assert.equal(
    await page.evaluate(() =>
      document.activeElement.getAttribute('aria-label'),
    ),
    'Timeline marker: Panel first. At 00:06',
  );
  await page.keyboard.press('Escape');
  assert.equal(
    await page.evaluate(() =>
      document.activeElement.getAttribute('aria-label'),
    ),
    '2 timeline markers: Panel first. At 00:06. Timeline marker: Reorder A. At 00:07',
  );

  await page.evaluate(() => {
    window.dense = [
      ...Array.from({ length: 100 }, (_, i) => ({
        id: `step:${i}`,
        timeOffset: 2000 + i * 50,
        text: `Step ${i}`,
        color: '#f59e0b',
      })),
      ...Array.from({ length: 5 }, (_, i) => ({
        id: `apart:${i}`,
        timeOffset: 8500 + i,
        text: `Apart ${i}`,
      })),
    ];
    player.setTimelineMarkers(dense);
    player.setActiveTimelineMarker('step:55');
  });
  await page.waitForFunction(
    () => document.querySelectorAll('.rr-custom-event').length > 10,
  );
  assert.deepEqual(
    await page
      .locator('.rr-custom-event:has(.rr-custom-event__more)')
      .first()
      .evaluate((button) =>
        [...button.querySelectorAll('.rr-custom-event__tick')].map(
          (tick) => tick.getBoundingClientRect().width,
        ),
      ),
    [3, 3],
  );
  // Without the toolbar the stack count keeps its dark color.
  assert.equal(
    await page.locator('.rr-custom-event__more').first().evaluate((count) => getComputedStyle(count).color),
    'rgb(17, 16, 62)',
  );
  // Stacks at the start and end stay inside the track and leave a neighbour
  // its own hit area.
  await page.evaluate(() =>
    player.setTimelineMarkers([
      { id: 'edge:start', timeOffset: 0, text: 'Start' },
      { id: 'edge:close', timeOffset: 250, text: 'Close to start' },
      { id: 'edge:near', timeOffset: 9500, text: 'Near end' },
      { id: 'edge:end', timeOffset: 10000, text: 'End' },
    ]),
  );
  await page.locator('.rr-custom-event--start').waitFor();
  const edges = await page.evaluate(() => {
    const track = document.querySelector('.rr-progress').getBoundingClientRect();
    const box = (start) =>
      document.querySelector(`.rr-custom-event[data-marker-start="${start}"]`).getBoundingClientRect();
    const tick = (start) => {
      const t = document
        .querySelector(`.rr-custom-event[data-marker-start="${start}"] .rr-custom-event__tick`)
        .getBoundingClientRect();
      return t.left + t.width / 2;
    };
    return {
      trackLeft: track.left,
      start: box(0).left,
      startTick: tick(0),
      startRight: box(0).right,
      closeLeft: box(250).left,
      nearRight: box(9500).right,
      endLeft: box(10000).left,
    };
  });
  assert.ok(Math.abs(edges.start - edges.trackLeft) <= 0.5, JSON.stringify(edges));
  assert.ok(Math.abs(edges.startTick - edges.trackLeft) <= 0.5, JSON.stringify(edges));
  assert.ok(edges.nearRight <= edges.endLeft + 0.5, JSON.stringify(edges));
  // Too close for the usual minimum, the edge stack gives way to its neighbour.
  assert.ok(edges.startRight <= edges.closeLeft + 0.5, JSON.stringify(edges));
  await page.evaluate(() => {
    player.setTimelineMarkers(dense);
    player.setActiveTimelineMarker('step:55');
  });
  await page.locator('.rr-custom-event--end').waitFor();
  const wideCount = await page.locator('.rr-custom-event').count();
  // A stack at the end keeps its hit area inside the track and centers its
  // tick on the track's end.
  const trackEnd = await page
    .locator('.rr-progress')
    .evaluate((track) => track.getBoundingClientRect().right);
  const endStack = await page
    .locator('.rr-custom-event--end')
    .evaluate((button) => {
      const tick = button.querySelector('.rr-custom-event__tick').getBoundingClientRect();
      return {
        right: button.getBoundingClientRect().right,
        tickCenter: tick.left + tick.width / 2,
      };
    });
  assert.ok(Math.abs(endStack.right - trackEnd) <= 0.5, JSON.stringify({ endStack, trackEnd }));
  assert.ok(Math.abs(endStack.tickCenter - trackEnd) <= 0.5, JSON.stringify({ endStack, trackEnd }));
  assert.equal(
    await page.locator('.rr-custom-event:not(.rr-custom-event--start, .rr-custom-event--end)').evaluateAll((buttons) =>
      buttons.every((button) => {
        const box = button.getBoundingClientRect();
        return [...button.children].every((child) => {
          const r = child.getBoundingClientRect();
          return r.left >= box.left - 0.5 && r.right <= box.right + 0.5;
        });
      }),
    ),
    true,
  );
  assert.ok(wideCount < 101);
  assert.equal(
    await page.locator('.rr-custom-event').evaluateAll((buttons) => {
      const bounds = buttons
        .map((button) => button.getBoundingClientRect())
        .sort((a, b) => a.left - b.left);
      return bounds.every(
        (bound, index) =>
          // Firefox lays out in 1/60px steps, so touching boxes can
          // appear to overlap by that much.
          index === 0 || bound.left >= bounds[index - 1].right - 0.02,
      );
    }),
    true,
  );

  const member = page.getByRole('button', {
    name: timedMarker('Timeline marker: Step 55'),
  });
  await page.locator('.rr-custom-event[aria-current="true"]').focus();
  await page.keyboard.press('Enter');
  await member.waitFor({ state: 'visible' });
  await member.focus();
  await page.keyboard.press('Space');
  assert.equal(await page.evaluate(() => selections.at(-1).id), 'step:55');
  assert.equal(
    await page.evaluate(() => player.getReplayer().getCurrentTime()),
    4750,
  );
  await page.keyboard.press('Escape');
  assert.equal(
    await page.evaluate(() =>
      document.activeElement.classList.contains('rr-custom-event'),
    ),
    true,
  );

  await page.evaluate(() => player.$set({ width: 320, height: 400 }));
  await page.waitForFunction(
    (count) => document.querySelectorAll('.rr-custom-event').length < count,
    wideCount,
  );
  for (let i = 0; i < 3; i++)
    await page.evaluate(() => player.setTimelineMarkers(dense));
  const narrowCount = await page.locator('.rr-custom-event').count();
  await page.evaluate(() => player.$set({ width: 800, height: 400 }));
  await page.waitForFunction(
    (count) => document.querySelectorAll('.rr-custom-event').length === count,
    wideCount,
  );
  await page.evaluate(() => {
    player.$set({ width: 1000, height: 400 });
    player.setTimelineMarkers([
      { id: 'merge-a', timeOffset: 4000, text: 'Merge A' },
      { id: 'merge-b', timeOffset: 4300, text: 'Merge B' },
    ]);
  });
  await page
    .getByRole('button', { name: timedMarker('Timeline marker: Merge B') })
    .focus();
  await page.evaluate(() => player.$set({ width: 320, height: 400 }));
  await page.waitForFunction(
    () => document.querySelectorAll('.rr-custom-event').length === 3,
  );
  assert.equal(
    await page.evaluate(() =>
      document.activeElement.getAttribute('aria-label'),
    ),
    '2 timeline markers: Merge A. At 00:04. Timeline marker: Merge B. At 00:04',
  );
  await page.keyboard.press('Enter');
  await page.getByRole('dialog').waitFor({ state: 'visible' });
  await page.keyboard.press(tab);
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => selections.at(-1).id), 'merge-b');
  await page.evaluate(() => {
    player.setTimelineMarkers([
      { id: 'zero', timeOffset: 100, text: 'Start' },
      { id: 'end', timeOffset: 20000, text: 'End' },
    ]);
    window.cancel = true;
  });
  await page
    .getByRole('button', { name: timedMarker('Timeline marker: Start') })
    .press('Enter');
  assert.equal(
    await page.evaluate(() => player.getReplayer().service.state.value),
    'playing',
  );
  assert.ok(
    (await page.evaluate(() => player.getReplayer().getCurrentTime())) < 300,
  );
  await page.evaluate(() => {
    player.pause();
    window.cancel = false;
  });
  await page
    .getByRole('button', { name: timedMarker('2 timeline markers: end') })
    .press('Enter');
  await page
    .getByRole('button', { name: timedMarker('Timeline marker: End') })
    .press('Space');
  assert.equal(
    await page.evaluate(() => player.getReplayer().getCurrentTime()),
    10000,
  );
  await page.evaluate(() => player.setTimelineMarkers([]));
  await recorded.waitFor();
  assert.equal(await page.locator('.rr-custom-event').count(), 2);
  assert.equal(
    await page.evaluate(
      () =>
        JSON.stringify(
          events.map(({ type, timestamp, data }) => ({
            type,
            timestamp,
            data,
          })),
        ) === original,
    ),
    true,
  );
  // The same recorded event object may be supplied again by a streaming caller.
  await page.evaluate(() => {
    selections.length = 0;
    player.addEvent(events[1]);
  });
  await page
    .getByRole('button', { name: timedMarker('2 timeline markers: Recorded') })
    .press('Enter');
  await page.waitForFunction(
    () =>
      document.querySelectorAll('button.rr-custom-event__choice').length === 2,
  );
  const repeatedChoices = page.locator('button.rr-custom-event__choice');
  await repeatedChoices.nth(0).press('Enter');
  await page.keyboard.press('Enter');
  await repeatedChoices.nth(1).press('Enter');
  assert.equal(
    await page.evaluate(
      () => new Set(selections.map((selection) => selection.id)).size,
    ),
    2,
  );
  assert.equal(
    await page.evaluate(() =>
      selections.every((selection) => selection.source === 'recorded'),
    ),
    true,
  );
  // A real mouse press on a choice keeps the list open long enough to pick:
  // the browser runs microtasks between listeners, which script dispatch
  // does not.
  await page
    .getByRole('button', { name: timedMarker('2 timeline markers: Recorded') })
    .click();
  await repeatedChoices.nth(1).click();
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.equal(await page.evaluate(() => selections.length), 3);

  await page.evaluate(() => {
    player.setTimelineMarkers([]);
    player.goto(3000, false);
    document.activeElement?.blur();
  });
  const handle = await page.locator('.rr-progress__handler').boundingBox();
  await page.mouse.click(handle.x + handle.width / 2, handle.y + 2);
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('role')),
    'slider',
    'a click on the playhead did not reach the track',
  );
  assert.ok(Math.abs((await page.evaluate(() => player.getReplayer().getCurrentTime())) - 3000) < 200);

  const trackBox = await page.locator('.rr-progress').boundingBox();
  const before = await page.evaluate(() => player.getReplayer().getCurrentTime());
  await page.mouse.click(trackBox.x + trackBox.width * 0.7, trackBox.y - 2);
  assert.equal(await page.evaluate(() => player.getReplayer().getCurrentTime()), before, 'a click above the track seeked');

  await page.evaluate(() => {
    player.setTimelineMarkers([{ id: 'under', timeOffset: 5000, text: 'Under the playhead' }]);
    player.goto(5000, false);
    selections.length = 0;
  });
  const under = page.getByRole('button', { name: timedMarker('Timeline marker: Under the playhead') });
  const underBox = await under.boundingBox();
  await page.mouse.click(underBox.x + underBox.width / 2, underBox.y + 2);
  assert.deepEqual(await page.evaluate(() => selections.map((selection) => selection.id)), ['under']);

  await page.evaluate(() =>
    player.setTimelineMarkers([
      { id: 'long', timeOffset: 7000, text: Array.from({ length: 40 }, (_, i) => `Line ${i + 1}`).join('\n') },
    ]),
  );
  await page.mouse.move(0, 0);
  await page.getByRole('button', { name: /^Timeline marker: Line 1\b/ }).focus();
  const tip = page.getByRole('tooltip');
  await tip.waitFor();
  const marker = page.getByRole('button', { name: /^Timeline marker: Line 1\b/ });
  for (const key of ['ArrowDown', 'PageDown', 'End']) {
    await page.keyboard.press('Home');
    await page.keyboard.press(key);
    assert.ok(await tip.evaluate((el) => el.scrollTop > 0), `${key} did not scroll the preview`);
  }
  await page.keyboard.press('ArrowUp');
  const afterUp = await tip.evaluate((el) => el.scrollTop);
  await page.keyboard.press('PageUp');
  assert.ok(await tip.evaluate((el, before) => el.scrollTop < before, afterUp), 'Page Up did not scroll the preview back');
  await page.keyboard.press('Home');
  assert.equal(await tip.evaluate((el) => el.scrollTop), 0);
  assert.equal(await tip.count(), 1);
  assert.equal(await marker.evaluate((el) => el === document.activeElement), true);
  assert.equal(
    await tip.evaluate((el) => [el, ...el.querySelectorAll('*')].filter((node) => node.tabIndex >= 0).length),
    0,
    'the preview has a tab stop',
  );
  await page.keyboard.press(tab);
  await page.getByRole('tooltip').filter({ hasText: 'Line 1' }).waitFor({ state: 'detached' });
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    'Custom event: end. At 00:10',
  );
  assert.deepEqual(errors, []);
  console.log(
    `  native Enter/Space/Tab/Escape, ${wideCount} dense groups -> ${narrowCount} on resize, regeneration, coexistence, selection override, seek boundaries, unchanged events.`,
  );
}

// Real pointer gestures: the browser's own event order, pointer capture and
// the click it sends after a press.
async function ranges(browser) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/ranges`);
  await page.waitForFunction(() => !!window.player);
  const track = await page
    .locator('.rr-progress')
    .evaluate((el) => {
      const { left, width, top, bottom } = el.getBoundingClientRect();
      return { left, width, top, bottom };
    });
  const x = (ms) => track.left + (track.width * ms) / 10000;
  const time = () => page.evaluate(() => player.getReplayer().getCurrentTime());
  const selected = () => page.evaluate(() => [...selections]);
  const near = (actual, expected) =>
    assert.ok(Math.abs(actual - expected) <= 60, `${actual} is not near ${expected}`);

  const timeBox = page.locator('.rr-progress > .rr-seek-preview .rr-seek-preview__box');
  for (const [at, edge] of [[2, 'left'], [track.width / 2, 'middle'], [track.width - 2, 'right']]) {
    await page.mouse.move(track.left + at, track.top + 6);
    const box = await timeBox.boundingBox();
    assert.ok(box.x >= track.left - 0.5 && box.x + box.width <= track.left + track.width + 0.5, `the time leaves the track at the ${edge}`);
    if (edge === 'middle') assert.ok(Math.abs(box.x + box.width / 2 - (track.left + at)) <= 1, 'the time is off its line');
  }
  await page.mouse.move(0, 0);

  await page.mouse.click(x(5000), track.top + 6);
  near(await time(), 5000);

  await page.evaluate(() =>
    setItems([...getItems(), { id: 'r1', timeOffset: 1000, endOffset: 3000, text: 'Range' }]),
  );
  const bar = page.getByRole('button', { name: timedMarker('Timeline marker: Range') });
  await bar.waitFor();
  // Ranges sit in a row below the track; this is the middle of the first.
  const barBox = await bar.boundingBox();
  const rowY = barBox.y + barBox.height / 2;
  const trackBottom = await page
    .locator('.rr-timeline-markers')
    .evaluate((el) => el.getBoundingClientRect().bottom);
  assert.ok(barBox.y > trackBottom, 'the range sits on the track');

  await page.mouse.click(x(2000), rowY);
  assert.deepEqual(await selected(), ['r1']);
  near(await time(), 1000);

  const stack = page.getByRole('button', { name: timedMarker('2 timeline markers: A') });
  const dialog = page.getByRole('dialog');
  await stack.click();
  await dialog.waitFor();
  await page.locator('#elsewhere').click();
  await dialog.waitFor({ state: 'detached' });
  if ((await page.evaluate(() => document.activeElement?.id)) !== 'elsewhere')
    // WebKit does not focus buttons on click; focus must not jump back.
    assert.equal(
      await page.evaluate(() => !!document.activeElement?.closest('.rr-timeline-markers')),
      false,
    );
  await stack.click();
  await dialog.waitFor();
  await stack.click();
  await dialog.waitFor({ state: 'detached' });
  await page.mouse.move(0, 0);
  await stack.hover();
  const choiceB = page.getByRole('button', { name: timedMarker('Timeline marker: B') });
  await choiceB.waitFor();
  const choiceBox = await choiceB.boundingBox();
  await page.mouse.move(choiceBox.x + choiceBox.width / 2, choiceBox.y + choiceBox.height / 2, { steps: 8 });
  await page.mouse.click(choiceBox.x + choiceBox.width / 2, choiceBox.y + choiceBox.height / 2);
  await dialog.waitFor({ state: 'detached' });
  assert.deepEqual(await selected(), ['r1', 'b']);
  near(await time(), 8000);

  await page.locator('#elsewhere').focus();
  await bar.hover();
  await page.getByRole('tooltip').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('tooltip').waitFor({ state: 'detached' });

  await page.evaluate(() => {
    selections.length = 0;
    setItems(['A', 'B', 'C', 'D'].map((text, index) => ({
      id: 'o' + text, timeOffset: 1000 + index * 500, endOffset: 8000, text: 'Overlap ' + text,
    })));
  });
  const overlap = (text) =>
    page.getByRole('button', { name: timedMarker(`Timeline marker: Overlap ${text}`) });
  const topmost = (text) =>
    overlap(text).evaluate((el) => {
      const r = el.getBoundingClientRect();
      const hit = el.getRootNode().elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return hit === el || el.contains(hit);
    });
  await overlap('D').waitFor();
  for (const text of ['A', 'B', 'C', 'D']) assert.ok(await topmost(text), `${text} is covered`);
  const dBox = await overlap('D').boundingBox();
  await page.mouse.click(dBox.x + 8, dBox.y + dBox.height / 2);
  assert.deepEqual(await selected(), ['oD']);

  assert.deepEqual(errors, []);
  console.log('  track click, range click, list dismissal, hover Escape, overlapping rows.');
  await page.close();
}

// WCAG relative luminance and contrast of CSS rgb() colors, with an alpha
// color composited over the one beneath it.
function parseColor(css) {
  // color-mix() computes to color(srgb r g b / a), with channels from 0 to 1.
  const scale = css.startsWith('color(srgb') ? 255 : 1;
  const [r, g, b, a = 1] = css.match(/[\d.]+/g).map(Number);
  return { r: r * scale, g: g * scale, b: b * scale, a };
}
function over(top, bottom) {
  const mix = (key) => top[key] * top.a + bottom[key] * (1 - top.a);
  return { r: mix('r'), g: mix('g'), b: mix('b'), a: 1 };
}
function luminance({ r, g, b }) {
  const channel = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
// On the default light theme and a dark one, the hovered chapter stands out
// from the track and the seek preview's chapter title is readable.
async function chapterTheme(browser, path) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  await page.goto(`http://127.0.0.1:${server.address().port}${path}`);
  await page.locator('.rr-timeline-markers__chapter').first().waitFor();
  const titles = await page.evaluate(() => {
    const step = document.querySelector('.rr-progress__step').getBoundingClientRect();
    const surface = getComputedStyle(document.querySelector('.rr-controller')).backgroundColor;
    return [...document.querySelectorAll('.rr-timeline-markers__chapter-title')].map((title) => {
      const box = title.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return { text: title.textContent, current: title.classList.contains('current'), aboveTrack: box.bottom <= step.top, takesPointer: hit === title, color: getComputedStyle(title).color, surface, weight: getComputedStyle(title).fontWeight, underline: getComputedStyle(title).textDecorationLine };
    });
  });
  assert.deepEqual(titles.map(({ text, current }) => [text, current]), [['Browse', true], ['Checkout', false]], `${path}: chapter titles`);
  for (const title of titles) {
    assert.ok(title.aboveTrack, `${path}: the ${title.text} title overlaps the track`);
    assert.ok(!title.takesPointer, `${path}: the ${title.text} title takes the pointer`);
    assert.ok(contrast(parseColor(title.color), parseColor(title.surface)) >= 4.5, `${path}: the ${title.text} title is hard to read (${title.color} on ${title.surface})`);
  }
  assert.ok(Number(titles[0].weight) >= 600, `${path}: the current title is not bold`);
  assert.ok(Number(titles[1].weight) < 600, `${path}: another title looks current`);
  assert.ok(titles.every((title) => title.underline === 'none'), `${path}: a chapter title is underlined`);
  const track = await page.locator('.rr-progress').boundingBox();
  await page.mouse.move(track.x + track.width * 0.75, track.y + track.height / 2);
  await page.locator('.rr-timeline-markers__chapter--hovered').waitFor();
  const colors = await page.evaluate(() => {
    const style = (selector, prop) => getComputedStyle(document.querySelector(selector))[prop];
    return {
      track: style('.rr-progress', 'backgroundColor'),
      hovered: style('.rr-timeline-markers__chapter--hovered', 'backgroundColor'),
      box: style('.rr-progress > .rr-seek-preview .rr-seek-preview__box', 'backgroundColor'),
      title: style('.rr-progress > .rr-seek-preview .rr-seek-preview__title', 'color'),
    };
  });
  const trackColor = parseColor(colors.track);
  const hovered = over(parseColor(colors.hovered), trackColor);
  assert.ok(contrast(hovered, trackColor) >= 1.5, `${path}: hovered chapter ${colors.hovered} barely differs from the track ${colors.track}`);
  assert.ok(contrast(parseColor(colors.title), parseColor(colors.box)) >= 4.5, `${path}: chapter title ${colors.title} on ${colors.box} is hard to read`);
  await page.close();
}
// On a dark toolbar the stack count takes the text color, so it stays readable.
async function stackCountTheme(browser) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  await page.goto(`http://127.0.0.1:${server.address().port}/chapters-dark`);
  await page.locator('.rr-timeline-markers__chapter').first().waitFor();
  await page.evaluate(() => player.setTimelineMarkers(['a', 'b', 'c', 'd'].map((id) => ({ id, timeOffset: 7000, text: id }))));
  assert.equal(
    await page.locator('.rr-custom-event__more').evaluate((count) => getComputedStyle(count).color),
    'rgb(238, 238, 238)',
  );
  await page.close();
}
function rowLayout(panel, match) {
  const box = panel.getBoundingClientRect();
  const rows = [...panel.querySelectorAll('.rr-custom-event__row')];
  const row = rows.find((candidate) => match && candidate.textContent.includes(match)) ?? rows[0];
  const part = (selector) => row.querySelector(selector)?.getBoundingClientRect();
  const tick = part('.rr-custom-event__choice-tick');
  const title = part('strong');
  const text = part('.rr-custom-event__text');
  const pill = part('.rr-custom-event__current');
  const middle = (rect) => rect && (rect.top + rect.bottom) / 2;
  const choice = row.querySelector('.rr-custom-event__choice');
  return {
    rows: panel.querySelectorAll('.rr-custom-event__row').length,
    tick: tick && Math.round(tick.left - box.left),
    text: Math.round(text.left - box.left),
    underTitle: title ? Math.round(text.top - title.bottom) : null,
    pillOffTitle: pill ? Math.abs(middle(pill) - middle(title)) : null,
    textFromTitle: title ? Math.round(text.left - title.left) : null,
    padding: choice ? `${getComputedStyle(choice).paddingTop} ${getComputedStyle(choice).paddingLeft}` : null,
  };
}
function assertHeaderLine(layout, where) {
  assert.equal(layout.textFromTitle, 0, `${where}: the text starts ${layout.textFromTitle}px from the title`);
  if (layout.pillOffTitle !== null)
    assert.ok(layout.pillOffTitle <= 1, `${where}: the Current pill is ${layout.pillOffTitle}px off the title line`);
}
function layoutOf(locator, match) {
  return locator.evaluate(new Function('panel', 'match', `return (${rowLayout})(panel, match)`), match);
}
async function previews(browser, path) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}${path}`);
  await page.locator('.rr-timeline-markers').waitFor();
  const panel = page.locator('.rr-custom-event__timeline-marker-panel');
  const panelWidth = () => panel.evaluate((element) => element.getBoundingClientRect().width);
  const singleLayouts = [];
  for (const label of ['Page views: /invoices', 'Timeline marker: Recorded note', 'Custom event: checkout', 'Timeline marker: Range']) {
    await page.getByLabel(timedMarker(label)).hover();
    await panel.waitFor();
    const width = await panelWidth();
    assert.ok(width < 200, `${path}: the preview for ${label} is ${width}px wide`);
    const layout = await layoutOf(panel);
    assert.equal(layout.rows, 1, `${path}: the preview for ${label} is not one row`);
    assert.equal(layout.tick, 12, `${path}: the row for ${label} starts ${layout.tick}px in`);
    assertHeaderLine(layout, `${path}: ${label}`);
    singleLayouts.push(layout);
    await page.mouse.move(0, 0);
    await panel.waitFor({ state: 'detached' });
  }
  await page.getByLabel(/^Timeline marker: A long note/).hover();
  await panel.waitFor();
  assert.equal(Math.round(await panelWidth()), 280, `${path}: a long preview does not wrap at the limit`);
  await page.mouse.move(0, 0);
  await panel.waitFor({ state: 'detached' });
  const track = await page.locator('.rr-progress').boundingBox();
  await page.mouse.move(track.x + track.width * 0.3, track.y + track.height / 2);
  const seekBox = await page.locator('.rr-progress > .rr-seek-preview .rr-seek-preview__box').boundingBox();
  assert.ok(seekBox.width < 120, `${path}: the seek preview is ${seekBox.width}px wide`);
  await page.mouse.move(0, 0);
  await page.getByLabel(/^2 timeline markers/).hover();
  const rows = page.locator('.rr-custom-event__row');
  await rows.first().waitFor();
  const layout = await page.evaluate(() => {
    const listPanel = document.querySelector('.rr-custom-event__timeline-marker-panel');
    const inner = listPanel.getBoundingClientRect().right - parseFloat(getComputedStyle(listPanel).paddingRight);
    return [...listPanel.querySelectorAll('.rr-custom-event__row')].map((row) => {
      const box = row.getBoundingClientRect();
      return {
        inset: Math.round(row.querySelector('.rr-custom-event__choice-tick').getBoundingClientRect().left - listPanel.getBoundingClientRect().left),
        current: row.querySelector('[aria-current="true"]') !== null,
        spans: Math.abs(box.right - inner) <= 1,
        rowFill: getComputedStyle(row).backgroundColor,
        choiceFill: getComputedStyle(row.querySelector('.rr-custom-event__choice')).backgroundColor,
      };
    });
  });
  assert.equal(layout.length, 2);
  for (const row of layout) {
    assert.ok(row.spans, `${path}: a list row stops short of the list's edge`);
    assert.equal(row.inset, 12, `${path}: a list row starts ${row.inset}px in`);
  }
  const current = layout.find((row) => row.current);
  assert.ok(!/rgba\(0, 0, 0, 0\)|transparent/.test(current.rowFill), `${path}: the current row has no fill of its own (${current.rowFill})`);
  assert.match(current.choiceFill, /rgba\(0, 0, 0, 0\)|transparent/, `${path}: the current row's choice paints its own box (${current.choiceFill})`);
  // A surviving marker keeps its row appearance when its stack becomes a single marker.
  const listPanel = page.locator('.rr-custom-event__timeline-marker-panel');
  assert.equal(await listPanel.getAttribute('aria-label'), '2 timeline markers');
  const inStack = await layoutOf(listPanel, 'Step 2');
  assertHeaderLine(inStack, `${path}: Step 2 in the stack`);
  assert.notEqual(inStack.pillOffTitle, null, `${path}: Step 2 shows no Current pill`);
  assertHeaderLine(await layoutOf(listPanel, 'Step 1'), `${path}: Step 1 in the stack`);
  await page.evaluate(() => player.setTimelineMarkers(items.filter((item) => item.id !== 's1')));
  await page.mouse.move(0, 0);
  await listPanel.waitFor({ state: 'detached' });
  await page.getByLabel(timedMarker('Step 2: Saves the profile')).hover();
  await listPanel.waitFor();
  assert.equal(await listPanel.getAttribute('aria-label'), 'Step 2');
  const alone = await layoutOf(listPanel, 'Step 2');
  assert.deepEqual({ ...alone, rows: 2 }, inStack, `${path}: Step 2 alone ${JSON.stringify(alone)} differs from Step 2 in the stack ${JSON.stringify(inStack)}`);
  for (const layout of singleLayouts) {
    assert.deepEqual(
      { tick: layout.tick, text: layout.text, padding: layout.padding },
      { tick: inStack.tick, text: inStack.text, padding: inStack.padding },
      `${path}: a single preview's row ${JSON.stringify(layout)} differs from a stack row ${JSON.stringify(inStack)}`,
    );
  }
  assert.deepEqual(errors, []);
  await page.close();
}
async function placements(browser, path) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}${path}`);
  const onTrack = page.getByLabel(timedMarker('Flags: Rage click'));
  const above = page.getByLabel(timedMarker('Alerts: Payment failed'));
  await above.waitFor();
  const geometry = await page.evaluate(() => {
    const rect = (element) => element.getBoundingClientRect();
    // The played bar spans the visible track; the track's box adds borders.
    const track = rect(document.querySelector('.rr-progress__step'));
    const box = (label) => rect(document.querySelector(`[aria-label^="${label}. "] .rr-custom-event__tick`));
    return {
      track: { top: track.top, bottom: track.bottom, middle: (track.top + track.bottom) / 2 },
      titles: parseFloat(getComputedStyle(document.querySelector('.rr-timeline-markers')).getPropertyValue('--rr-chapter-titles')) || 0,
      controller: rect(document.querySelector('.rr-controller')),
      marks: {
        'below tick': box('Timeline marker: A long note that runs well past the width a preview may take, so it has to wrap onto several lines'),
        'below dot': box('Clicks: Save'),
        'track tick': box('Flags: Rage click'),
        'track dot': box('Page views: /invoices'),
        'above tick': box('Alerts: Payment failed'),
        'above dot': box('Visits: Returning'),
      },
      aboveHit: rect(document.querySelector('[aria-label^="Alerts: Payment failed. "]')),
    };
  });
  const { track, controller, marks, titles } = geometry;
  assert.equal(titles, 16, `${path}: no row for the chapter titles`);
  for (const [name, mark] of Object.entries(marks)) {
    const where = `${path}: the ${name}`;
    if (name.startsWith('below'))
      assert.ok(mark.top >= track.bottom && mark.top - track.bottom <= 3, `${where} starts ${mark.top - track.bottom}px under the track`);
    else if (name.startsWith('track'))
      assert.ok(Math.abs((mark.top + mark.bottom) / 2 - track.middle) <= 1, `${where} is ${(mark.top + mark.bottom) / 2 - track.middle}px off the track line`);
    else
      assert.ok(mark.bottom <= track.top - titles && track.top - titles - mark.bottom <= 3, `${where} ends ${track.top - mark.bottom}px above the track, with ${titles}px of titles`);
    assert.ok(mark.top >= controller.top && mark.bottom <= controller.bottom, `${where} is outside the controller`);
  }
  await above.hover();
  const panel = page.locator('.rr-custom-event__timeline-marker-panel');
  await panel.waitFor();
  const panelBottom = (await panel.boundingBox()).y + (await panel.boundingBox()).height;
  assert.ok(panelBottom <= geometry.aboveHit.top, `${path}: the alert's preview covers it by ${panelBottom - geometry.aboveHit.top}px`);
  await page.mouse.move(0, 0);
  await onTrack.hover();
  await panel.waitFor();
  assert.deepEqual(errors, []);
  await page.close();
}
// Markers above the track sit under the seek preview, so it covers them
// wherever the two meet.
async function previewOverAboveMarkers(browser) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  await page.goto(`http://127.0.0.1:${server.address().port}/chapters-above`);
  await page.getByLabel(timedMarker('Alerts: Payment failed')).waitFor();
  const track = await page.locator('.rr-progress').boundingBox();
  await page.mouse.move(track.x + track.width * 0.25, track.y + track.height / 2);
  await page.locator('.rr-progress > .rr-seek-preview .rr-seek-preview__title').waitFor();
  const order = await page.evaluate(() => {
    const z = (selector) => Number(getComputedStyle(document.querySelector(selector)).zIndex) || 0;
    return { above: z('.rr-custom-event-container--above'), preview: z('.rr-progress > .rr-seek-preview') };
  });
  assert.ok(order.preview > order.above, `the seek preview (${order.preview}) is not over the markers above the track (${order.above})`);
  await page.close();
}
async function manyChapters(browser) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  await page.goto(`http://127.0.0.1:${server.address().port}/chapters-many`);
  await page.locator('.rr-timeline-markers__chapter').first().waitFor();
  const shown = await page.evaluate(() =>
    [...document.querySelectorAll('.rr-timeline-markers__chapter-title')].map((title) => {
      const box = title.getBoundingClientRect();
      return { text: title.textContent, left: box.left, right: box.right, width: box.width, cut: title.scrollWidth > title.clientWidth };
    }),
  );
  assert.equal(await page.locator('.rr-timeline-markers__chapter').count(), 13);
  assert.deepEqual(shown.map(({ text }) => text), ['Checkout, payment, shipping details and the confirmation email']);
  assert.ok(shown[0].cut, 'the long title is not cut short');
  for (const [a, b] of shown.slice(1).map((title, i) => [shown[i], title])) assert.ok(a.right <= b.left, `${a.text} overlaps ${b.text}`);
  // The seek preview cuts it short too, within the track and with its time.
  const track = await page.locator('.rr-progress').boundingBox();
  const preview = page.locator('.rr-progress > .rr-seek-preview .rr-seek-preview__box');
  for (const at of [0.35, 0.6, 0.99]) {
    await page.mouse.move(track.x + track.width * at, track.y + track.height / 2);
    const box = await preview.boundingBox();
    assert.ok(box.x >= track.x - 0.5 && box.x + box.width <= track.x + track.width + 0.5, `the long title leaves the track at ${at}`);
    const time = await preview.locator('.rr-seek-preview__time').boundingBox();
    assert.ok(time.width > 20 && time.x + time.width <= box.x + box.width, `the time is cut off at ${at}`);
  }
  await page.close();
}
async function chapters(browser) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/chapters`);
  const current = page.locator('.rr-toolbar button[aria-label^="Chapters"]');
  await current.waitFor();
  assert.equal(await current.getAttribute('aria-label'), 'Chapters, current: Browse');
  const track = await page.locator('.rr-progress').boundingBox();
  await page.mouse.move(track.x + track.width * 0.75, track.y + track.height / 2);
  await page.locator('.rr-progress > .rr-seek-preview .rr-seek-preview__title').waitFor();
  assert.equal(await page.locator('.rr-timeline-markers__chapter button').count(), 0);
  assert.equal(await page.locator('.rr-progress > .rr-seek-preview .rr-seek-preview__title').textContent(), 'Checkout');
  assert.equal(await page.locator('.rr-timeline-markers__chapter--hovered').count(), 1);
  await current.click();
  await page.locator('.rr-chapter', { hasText: 'Checkout' }).click();
  await page.waitForFunction(() => player.getReplayer().getCurrentTime() === 5000);
  assert.equal(await current.getAttribute('aria-label'), 'Chapters, current: Checkout');
  await page.mouse.click(track.x + track.width * 0.2, track.y + track.height / 2);
  await page.waitForFunction(() => document.querySelector('.rr-toolbar button[aria-label^="Chapters"]').getAttribute('aria-label') === 'Chapters, current: Browse');
  assert.deepEqual(errors, []);
  console.log('  chapters: segments on the track, the current one in the toolbar, and its list.');
  await chapterTheme(browser, '/chapters');
  await chapterTheme(browser, '/chapters-dark');
  await stackCountTheme(browser);
  await manyChapters(browser);
  await previewOverAboveMarkers(browser);
  console.log('  chapters readable on the light and dark themes; titles above the track, short ones left out.');
  await previews(browser, '/previews');
  await previews(browser, '/previews-dark');
  await placements(browser, '/placements');
  await placements(browser, '/placements-dark');
  console.log('  previews fit their content; list rows match single previews, on light and dark.');
  await page.close();
}

// On a toolbar too narrow for its controls, chapters and timeline tracks
// reach the More menu, and a chapter picked there still seeks.
async function foldedChapters(browser) {
  const page = await browser.newPage({ viewport: { width: 600, height: 500 } });
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/chapters-narrow`);
    await page.waitForFunction(() => !!window.player);
    const more = page.locator('button[data-rr-panel="more"]');
    await more.waitFor();
    await more.click();
    await page.locator('[data-rr-overflow-panel="tracks"]').waitFor();
    await page.locator('[data-rr-overflow-panel="chapters"]').click();
    const panel = page.locator('.rr-control-panel[data-rr-panel="chapters"]');
    await panel.waitFor();
    await panel.getByRole('button', { name: /Checkout/ }).click();
    await page.waitForFunction(
      () => window.player.getReplayer().getCurrentTime() === 5000,
    );
    const focused = await page.evaluate(() =>
      document.activeElement?.getAttribute('data-rr-panel'),
    );
    if (focused !== 'more')
      throw new Error(`picking a folded chapter focused ${focused}`);
  } finally {
    await page.close();
  }
}

// A row in the Timeline tracks panel lights across its full width on hover,
// and a click away from the switch still flips it.
async function trackRows(browser) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/chapters`);
    await page.waitForFunction(() => !!window.player);
    await assertOnePopup(page, [
      'speed',
      'time',
      'chapters',
      'settings',
      'tracks',
    ]);
    await page.locator('.rr-toolbar__control[data-rr-panel="chapters"]').click();
    await assertPopupSpacing(
      page.locator('.rr-control-panel[data-rr-panel="chapters"]'),
      'chapters',
      { rows: 2 },
    );
    const chapter = page.locator('.rr-chapter').nth(1);
    await chapter.hover();
    assert.ok(
      await chapter.evaluate((el) => {
        const probe = document.createElement('i');
        probe.style.background = 'var(--rr-subtle)';
        el.append(probe);
        const same =
          getComputedStyle(el).backgroundColor ===
          getComputedStyle(probe).backgroundColor;
        probe.remove();
        return same;
      }),
      'a chapter row does not use the neutral hover',
    );
    await page.locator('.rr-toolbar__control[data-rr-panel="tracks"]').click();
    const panel = page.locator('.rr-control-panel[data-rr-panel="tracks"]');
    await assertPopupSpacing(panel, 'tracks', { rows: 3 });
    for (const selector of ['.rr-layer-row', '.rr-track-toggle']) {
      const row = panel.locator(selector).first();
      const tint = () =>
        row.evaluate((el) => getComputedStyle(el).backgroundColor);
      const resting = await tint();
      const { width, height } = await row.boundingBox();
      const position = { x: width / 2, y: height / 2 };
      await row.hover({ position });
      assert.notEqual(await tint(), resting, `${selector} is not lit on hover`);
      assert.equal(
        await tint(),
        await row.evaluate((el) => {
          const probe = document.createElement('i');
          probe.style.background = 'var(--rr-subtle)';
          el.append(probe);
          const color = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return color;
        }),
        `${selector} does not use the neutral hover`,
      );
      const input = row.locator('input');
      const before = await input.isChecked();
      await row.click({ position });
      assert.equal(await input.isChecked(), !before, `${selector} did not flip`);
    }
  } finally {
    await page.close();
  }
}
