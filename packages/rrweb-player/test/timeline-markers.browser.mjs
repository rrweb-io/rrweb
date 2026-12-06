// Run against the built package so exports, styles and native keyboard behavior are exercised.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium, firefox, webkit } from 'playwright';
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
// A host that keeps range markers itself and applies what the player reports.
const rangesHtml = `<!doctype html><html><head><link rel="stylesheet" href="/style.css"></head>
<body><div id="player"></div><button id="elsewhere">Elsewhere</button><script type="module">
import Player from '/rrweb-player.js';
const start = 1700000000000;
const events = [
 { type: 4, timestamp: start, data: {href:'https://example.com',width:800,height:400} },
 { type: 5, timestamp: start+10000, data: {tag:'end',payload:{}} },
];
window.changes = [];
window.selections = [];
window.removals = [];
let items = [
 { id: 'a', timeOffset: 8000, text: 'A' },
 { id: 'b', timeOffset: 8000, text: 'B' },
];
window.player = new Player({target:document.querySelector('#player'),props:{events,width:800,height:400,autoPlay:false,skipInactive:false,features:{timeline:{seekPreview:true,markers:{items,
 onSelect(selection){ selections.push(selection.id); },
 onRemove({ id }){ removals.push(id); items = items.filter((item) => item.id !== id); player.setTimelineMarkers(items); },
 onMarkerChange(change){
  changes.push(change);
  items = items.map((item) => item.id === change.id ? { ...item, timeOffset: change.timeOffset, endOffset: change.endOffset } : item);
  player.setTimelineMarkers(items);
 },
},
selection:{ onCreate(selection){
  // Logged with the changes, so the steps read in order.
  changes.push({ type: 'create', ...selection });
  items = [...items, { id: (selection.endOffset === undefined ? 'p' : 'r') + changes.length, timeOffset: selection.timeOffset, endOffset: selection.endOffset, text: selection.endOffset === undefined ? 'Point' : 'Range' }];
  player.setTimelineMarkers(items);
} },
}}}});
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
window.removals = [];
let items = [
 { id: 'c1', kind: 'chapter', timeOffset: 0, endOffset: 5000, text: 'Browse' },
 { id: 'c2', kind: 'chapter', timeOffset: 5000, endOffset: 10000, text: 'Checkout' },
];
window.player = new Player({target:document.querySelector('#player'),props:{events,width:800,height:400,autoPlay:false,skipInactive:false,features:{toolbar:true,timeline:{seekPreview:true,activityGraph:true,markers:{items,
 kinds:{ chapter:{ label:'Chapters', display:'chapter' } },
 onRemove({ id }){ removals.push(id); items = items.filter((item) => item.id !== id); player.setTimelineMarkers(items); },
}}}}});
player.goto(0,false);
</script></body></html>`;
// One marker of each kind, a stack with a current marker, and removal, for
// checking how previews and lists are laid out.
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
let items = [
 { id: 'c1', kind: 'chapter', timeOffset: 0, endOffset: 10000, text: 'Browse' },
 { id: 'p1', kind: 'pageview', timeOffset: 1000, text: '/invoices' },
 { id: 'n1', timeOffset: 4500, text: 'A long note that runs well past the width a preview may take, so it has to wrap onto several lines' },
 { id: 'r1', timeOffset: 6000, endOffset: 7000, text: 'Range' },
 { id: 's1', timeOffset: 8500, label: 'Step 1', text: 'Clicks the name field' },
 { id: 's2', timeOffset: 8500, label: 'Step 2', text: 'Saves the profile' },
];
window.player = new Player({target:document.querySelector('#player'),props:{events,width:800,height:400,autoPlay:false,skipInactive:false,features:{toolbar:true,timeline:{seekPreview:true,markers:{items,active:'s2',
 kinds:{ chapter:{ label:'Chapters', display:'chapter' }, pageview:{ label:'Page views', display:'dot', color:'#378add' } },
 onRemove({ id }){ items = items.filter((item) => item.id !== id); player.setTimelineMarkers(items); },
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
// The chapters page with an alert placed above the track, under the graph.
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
      await namedTracks(browser);
      await ranges(browser);
      await chapters(browser);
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
  const wideCount = await page.locator('.rr-custom-event').count();
  assert.equal(
    await page.locator('.rr-custom-event').evaluateAll((buttons) =>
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
async function dragHorizontally(page, target, delta) {
  const { x, y, width, height } = await target.boundingBox();
  const midX = x + width / 2;
  const midY = y + height / 2;
  await page.mouse.move(midX, midY);
  await page.mouse.down();
  await page.mouse.move(midX + delta, midY, { steps: 4 });
  await page.mouse.up();
}

async function namedTracks(browser) {
  const page = await browser.newPage({ viewport: { width: 420, height: 650 } });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => !!window.player);
  await page.evaluate(() => {
    player.getReplayer().setConfig({ inactivePeriodThreshold: 2000 });
    player.addEvent({
      type: 3,
      timestamp: events[0].timestamp + 1000,
      data: { source: 2, type: 2, id: 1, x: 10, y: 10 },
    });
  });
  const progress = page.locator('.rr-progress');
  const row = (id) => page.locator(`[data-rr-selection-track="${id}"]`);
  for (const toolbar of [true, false]) {
    await page.evaluate((toolbar) => player.$set({ width: 360, features: { toolbar } }), toolbar);
    const before = await progress.boundingBox();
    await page.evaluate((toolbar) => {
      const notes = { id: 'notes', label: 'Notes', items: [
        { id: 'short', timeOffset: 9999, endOffset: 10000, text: 'Short note' },
      ],
        onCreate(selection) {
          notes.items = [...notes.items, { ...selection, id: 'new', text: 'New note' }];
          configure();
        },
        onChange(change) {
          window.lastNoteChange = change;
          notes.items = notes.items.map((item) => item.id === change.id ? { ...item, ...change } : item);
          configure();
        },
      };
      function configure() {
        player.$set({ features: { toolbar, timeline: {
          compressInactive: true,
          seekPreview: true,
          selectionTracks: [
            { id: 'pages', label: 'Page views', items: [
              { id: 'same', timeOffset: 3000, endOffset: 5000, text: 'Cart' },
              { id: 'short', timeOffset: 7000, endOffset: 7001, text: 'Confirmation' },
            ] },
            { id: 'errors', label: 'Errors', items: [{ id: 'same', timeOffset: 3000, text: 'Timeout' }] },
            notes,
          ],
        } } });
      }
      configure();
    }, toolbar);
    const after = await progress.boundingBox();
    assert.ok(after.x > before.x && after.width >= 100, 'the scrubber shifts to make room for the label column');
    for (const id of ['pages', 'errors', 'notes']) {
      const label = await row(id).locator('.rr-timeline__selection-label').boundingBox();
      const plot = await row(id).locator('.rr-timeline-markers__rows-content').boundingBox();
      assert.ok(label.x + label.width <= plot.x + 1);
      assert.ok(Math.abs(plot.x - after.x) <= 1 && Math.abs(plot.width - after.width) <= 1);
    }
    const cart = await row('pages').locator('[data-marker-key]').first().boundingBox();
    const timeout = await row('errors').locator('.rr-custom-event__tick').boundingBox();
    assert.ok(Math.abs((cart.x - after.x) / after.width - 0.3) > 0.05, 'the fixture has a compressed interval');
    assert.ok(Math.abs(cart.x - (timeout.x + timeout.width / 2)) <= 1, 'the same timestamp aligns across rows');
    for (const id of ['pages', 'errors', 'notes']) {
      const hovered = await row(id).boundingBox();
      await page.mouse.move(after.x + after.width * 0.7, hovered.y + hovered.height / 2);
      const line = await page.locator('.rr-progress > .rr-seek-preview').boundingBox();
      const rows = await page.locator('.rr-timeline__selection-tracks').boundingBox();
      assert.ok(Math.abs(line.x - (after.x + after.width * 0.7)) <= 1, `the seek line follows the pointer over ${id}`);
      assert.ok(Math.abs(line.y + line.height - (rows.y + rows.height)) <= 1, 'the seek line runs through every row');
    }
    const setScale = (scale) =>
      page.evaluate((scale) => { document.querySelector('.rr-player').style.transform = scale; }, scale);
    await setScale('scale(0.5)');
    await page.mouse.move(0, 0);
    await row('notes').locator('.rr-timeline-markers__rows-content').hover();
    const [line, rows] = await Promise.all(
      ['.rr-progress > .rr-seek-preview', '.rr-timeline__selection-tracks'].map((part) => page.locator(part).boundingBox()),
    );
    assert.ok(Math.abs(line.y + line.height - (rows.y + rows.height)) <= 1, 'the seek line runs through every row of a scaled player');
    await setScale('');
    await page.mouse.move(0, 0);
    await row('notes').locator('.rr-timeline-markers__rows-content').hover();
    const time = page.locator('.rr-progress > .rr-seek-preview > .rr-seek-preview__box');
    assert.equal(await time.isVisible(), true);
    await row('pages').getByRole('button', { name: /^Page views: Cart/ }).hover();
    assert.equal(await page.locator('.rr-progress > .rr-seek-preview').count(), 1);
    assert.equal(await time.isVisible(), false, "an item's panel takes the place of the time");
    // A click seeks to the line's time, beside the items of a read-only row.
    const empty = await row('errors').locator('.rr-timeline-markers__rows-content').boundingBox();
    await page.mouse.move(after.x + after.width * 0.55, empty.y + empty.height - 2);
    const shown = await time.textContent();
    await page.mouse.down();
    await page.mouse.up();
    const sought = await page.evaluate(() => player.getReplayer().getCurrentTime());
    assert.equal(`00:${String(Math.floor(sought / 1000)).padStart(2, '0')}`, shown.trim().slice(0, 5), 'a click on a row seeks to the time the line shows');
    const confirmation = row('pages').getByRole('button', { name: /^Page views: Confirmation/ });
    assert.ok((await confirmation.boundingBox()).width <= 9, 'a read-only range keeps its compact bar');
    assert.equal(await row('pages').locator('.rr-custom-event__edge, .rr-custom-event__stretch').count(), 0);
    const errorMark = row('errors').getByRole('button', { name: /^Errors: Timeout/ });
    await errorMark.click();
    assert.equal(await page.evaluate(() => player.getReplayer().getCurrentTime()), 3000);
    await errorMark.press('Delete');
    assert.equal(await errorMark.count(), 1);

    const lane = row('notes').getByRole('group', { name: 'Notes' });
    const box = await lane.boundingBox();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    const note = lane.getByRole('button', { name: /^Notes: New note/ });
    await note.waitFor();
    const noteBox = await note.boundingBox();
    await dragHorizontally(page, note, -12);
    assert.ok((await note.boundingBox()).x < noteBox.x, 'the host applies the range edit in the same row');

    // The note moved up a row, which can leave the pointer over a toolbar menu.
    await page.mouse.move(after.x + after.width / 2, 5);
    const shortNote = lane.getByRole('button', { name: /^Notes: Short note/ });
    const startHandle = shortNote.locator('..').locator('.rr-custom-event__stretch--start');
    assert.equal(await startHandle.count(), 1);
    await dragHorizontally(page, startHandle, -20);
    const { id, timeOffset, endOffset } = await page.evaluate(() => window.lastNoteChange);
    assert.equal(id, 'short');
    assert.ok(timeOffset < 9999);
    assert.equal(endOffset, 10000, 'the end of the range stays at the end of the recording');
  }
  await page.close();
}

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
  const laneY = track.bottom + 8;
  const time = () => page.evaluate(() => player.getReplayer().getCurrentTime());
  const state = () => page.evaluate(() => ({ changes: [...changes], selections: [...selections] }));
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

  assert.equal(
    await page.evaluate(([cx, cy]) => getComputedStyle(document.elementFromPoint(cx, cy)).cursor, [x(5000), laneY + 6]),
    'crosshair',
  );

  await page.mouse.click(x(5000), track.top + 6);
  near(await time(), 5000);
  assert.deepEqual((await state()).changes, []);

  await page.mouse.click(x(6000), laneY);
  await page.locator('[role="slider"]').focus();
  await page.keyboard.press('m');
  assert.deepEqual(
    (await state()).changes.map(({ type, timeOffset, endOffset }) => [type, endOffset === undefined, timeOffset]),
    [['create', true, (await state()).changes[0].timeOffset], ['create', true, await time()]],
  );
  near((await state()).changes[0].timeOffset, 6000);
  await page.evaluate(() => {
    changes.length = 0;
    setItems(getItems().filter((item) => item.endOffset !== undefined || ['a', 'b'].includes(item.id)));
  });
  // Back to where the steps below expect the playhead.
  await page.waitForTimeout(600);
  await page.mouse.click(x(5000), track.top + 6);
  near(await time(), 5000);

  await page.mouse.move(x(1000), laneY);
  await page.mouse.down();
  await page.mouse.move(x(2000), laneY, { steps: 4 });
  // Past the track's end, still followed.
  await page.mouse.move(x(3000), track.top - 40, { steps: 4 });
  await page.mouse.up();
  let { changes } = await state();
  assert.equal(changes.length, 1);
  assert.equal(changes[0].type, 'create');
  near(changes[0].timeOffset, 1000);
  near(changes[0].endOffset, 3000);
  near(await time(), 5000);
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
  assert.deepEqual((await state()).selections, ['r1']);
  near(await time(), changes[0].timeOffset);

  const before = await time();
  await page.mouse.move(x(2000), rowY);
  await page.mouse.down();
  await page.mouse.move(x(4000), rowY, { steps: 4 });
  const guides = page.locator('.rr-timeline-markers .rr-seek-preview');
  assert.equal(await guides.count(), 2);
  const cursorAt = (px, py) =>
    page.evaluate(([cx, cy]) => getComputedStyle(document.elementFromPoint(cx, cy)).cursor, [px, py]);
  assert.equal(await cursorAt(x(4000), rowY), 'grabbing');
  assert.equal(await cursorAt(x(5000), track.top + 6), 'grabbing');
  assert.ok((await bar.boundingBox()).x > barBox.x + x(1500) - x(0), 'the bar stayed put');
  for (const offset of await guides.evaluateAll((lines) =>
    lines.map((line) => {
      const box = line.querySelector('.rr-seek-preview__box').getBoundingClientRect();
      return box.left + box.width / 2 - line.getBoundingClientRect().left;
    }),
  ))
    assert.ok(Math.abs(offset) <= 1, `a time is ${offset}px off its line`);
  const guideTop = (await guides.first().boundingBox()).y;
  assert.ok(guideTop <= track.top + 4, 'the guide does not reach the track');
  await page.mouse.up();
  assert.equal(await guides.count(), 0);
  ({ changes } = await state());
  assert.equal(changes.length, 2);
  assert.equal(changes[1].type, 'adjust');
  near(changes[1].endOffset - changes[1].timeOffset, changes[0].endOffset - changes[0].timeOffset);
  near(changes[1].timeOffset, changes[0].timeOffset + 2000);
  assert.deepEqual((await state()).selections, ['r1']);
  assert.equal(await time(), before);

  // A drag on its end resizes it; the handle sits just inside the end.
  const end = changes[1].endOffset;
  await page.mouse.move(x(end) - 3, rowY);
  await page.mouse.down();
  await page.mouse.move(x(end + 2000) - 3, rowY, { steps: 4 });
  await page.mouse.up();
  ({ changes } = await state());
  assert.equal(changes.length, 3);
  near(changes[2].timeOffset, changes[1].timeOffset);
  near(changes[2].endOffset, end + 2000);

  const middle = (changes[2].timeOffset + changes[2].endOffset) / 2;
  await page.mouse.move(x(middle), rowY);
  await page.mouse.down();
  await page.mouse.move(x(middle + 1000), rowY, { steps: 4 });
  await page.mouse.move(x(middle), rowY, { steps: 4 });
  await page.mouse.up();
  assert.deepEqual((await state()).selections, ['r1']);
  assert.equal(await time(), before);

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
  assert.deepEqual((await state()).selections, ['r1', 'b']);
  near(await time(), 8000);

  await page.locator('#elsewhere').focus();
  await bar.hover();
  await page.getByRole('tooltip').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('tooltip').waitFor({ state: 'detached' });

  // Ranges that meet share a row; each one's end handles sit inside it, so
  // the first one's end is still there to grab.
  await page.evaluate(() => {
    changes.length = 0;
    setItems([
      { id: 'meetA', timeOffset: 1000, endOffset: 5000, text: 'Meet A' },
      { id: 'meetB', timeOffset: 5000, endOffset: 9000, text: 'Meet B' },
    ]);
  });
  const meetA = await page.getByRole('button', { name: timedMarker('Timeline marker: Meet A') }).boundingBox();
  await page.mouse.move(meetA.x + meetA.width - 2, meetA.y + meetA.height / 2);
  await page.mouse.down();
  await page.mouse.move(meetA.x + meetA.width - 2 - (x(1000) - x(0)), meetA.y + meetA.height / 2, { steps: 4 });
  await page.mouse.up();
  ({ changes } = await state());
  assert.equal(changes.length, 1);
  assert.equal(changes[0].id, 'meetA');
  near(changes[0].endOffset, 4000);

  // Narrow the in-bar handles first, then switch to point handles when the
  // bar reaches its minimum width. Dragging an end keeps the start time.
  await page.evaluate(() => {
    changes.length = 0;
    setItems([{ id: 'short', timeOffset: 5000, endOffset: 6000, text: 'Short' }]);
  });
  const short = page.getByRole('button', { name: timedMarker('Timeline marker: Short') });
  const shortRange = short.locator('..');
  const insideEnd = shortRange.locator('.rr-custom-event__edge--end');
  const outsideEnd = shortRange.locator('.rr-custom-event__stretch--end');
  await dragHorizontally(page, insideEnd, x(5000) + 16 - x(6000));
  assert.ok((await insideEnd.boundingBox()).width < 8, 'in-bar handles narrow with the range');
  assert.equal(await outsideEnd.count(), 0);
  await dragHorizontally(page, insideEnd, -13);
  const shrunk = (await state()).changes[1];
  assert.equal(shrunk.timeOffset, 5000);
  assert.ok(shrunk.endOffset > shrunk.timeOffset);
  assert.ok((await short.boundingBox()).width <= 9, 'a tiny range keeps its compact bar');
  assert.equal(await insideEnd.count(), 0);
  await short.hover();
  assert.equal(await short.evaluate((el) => getComputedStyle(el).cursor), 'grab');
  assert.equal(await outsideEnd.evaluate((el) => getComputedStyle(el).opacity), '1');
  const rangeBox = await short.boundingBox();
  assert.ok((await outsideEnd.boundingBox()).x >= rangeBox.x + rangeBox.width - 0.5);
  await dragHorizontally(page, outsideEnd, x(7000) - x(shrunk.endOffset));
  const expanded = (await state()).changes[2];
  assert.equal(expanded.timeOffset, 5000);
  near(expanded.endOffset, 7000);
  assert.equal(await insideEnd.count(), 1, 'the wider range uses its in-bar handles again');

  await page.evaluate(() => {
    selections.length = 0;
    changes.length = 0;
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
  const firstBox = await overlap('A').boundingBox();
  const laneBox = await page.locator('.rr-timeline-markers__lane').boundingBox();
  assert.ok(firstBox.y >= laneBox.y + laneBox.height, 'a range sits above the point markers');
  const dBox = await overlap('D').boundingBox();
  await page.mouse.click(dBox.x + 8, dBox.y + dBox.height / 2);
  assert.deepEqual((await state()).selections, ['oD']);
  await page.mouse.move(dBox.x + 8, dBox.y + dBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(dBox.x + 8 - x(1000) + x(0), dBox.y + dBox.height / 2, { steps: 4 });
  await page.mouse.up();
  ({ changes } = await state());
  assert.equal(changes.length, 1);
  assert.equal(changes[0].id, 'oD');
  near(changes[0].timeOffset, 1500);

  // Removing: the pointer moves from a range up to its preview's Remove
  // button; Delete removes a focused one. Leave the last range's hover
  // corridor before entering the first range again.
  await page.mouse.move(0, 0);
  const remove = page.getByRole('button', { name: 'Remove Timeline marker: Overlap A', exact: true });
  await overlap('A').hover();
  await remove.waitFor();
  const removeBox = await remove.boundingBox();
  const textBox = await page.getByRole('tooltip').locator('.rr-custom-event__text').boundingBox();
  assert.ok(removeBox.x >= textBox.x + textBox.width - 1, 'trash can wrapped below the text');
  assert.ok(removeBox.y < textBox.y + 16, 'trash can is below the first line');
  await page.mouse.move(removeBox.x + removeBox.width / 2, removeBox.y + removeBox.height / 2, { steps: 8 });
  await page.mouse.click(removeBox.x + removeBox.width / 2, removeBox.y + removeBox.height / 2);
  await overlap('A').waitFor({ state: 'detached' });
  await overlap('B').focus();
  await page.keyboard.press('Delete');
  await overlap('B').waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => removals), ['oA', 'oB']);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('role')), 'slider');

  assert.deepEqual(errors, []);
  console.log('  lane click and drag, bar click and move, end resize, return-to-start drag, list dismissal, hover Escape, overlapping rows and scrolling, removing.');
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
  const trash = part('.rr-custom-event__remove');
  const pill = part('.rr-custom-event__current');
  const middle = (rect) => rect && (rect.top + rect.bottom) / 2;
  const choice = row.querySelector('.rr-custom-event__choice');
  return {
    rows: panel.querySelectorAll('.rr-custom-event__row').length,
    tick: tick && Math.round(tick.left - box.left),
    text: Math.round(text.left - box.left),
    underTitle: title ? Math.round(text.top - title.bottom) : null,
    trashFromEdge: trash ? Math.round(box.right - trash.right) : null,
    pillOffTitle: pill ? Math.abs(middle(pill) - middle(title)) : null,
    trashOffTitle: trash ? Math.abs(middle(trash) - middle(title)) : null,
    textFromTitle: title ? Math.round(text.left - title.left) : null,
    pillToTrash: pill && trash ? Math.round(trash.left - pill.right) : null,
    padding: choice ? `${getComputedStyle(choice).paddingTop} ${getComputedStyle(choice).paddingLeft}` : null,
  };
}
function assertHeaderLine(layout, where) {
  assert.equal(layout.textFromTitle, 0, `${where}: the text starts ${layout.textFromTitle}px from the title`);
  if (layout.trashOffTitle !== null)
    assert.ok(layout.trashOffTitle <= 1, `${where}: the trash can is ${layout.trashOffTitle}px off the title line`);
  if (layout.pillOffTitle !== null)
    assert.ok(layout.pillOffTitle <= 1, `${where}: the Current pill is ${layout.pillOffTitle}px off the title line`);
  if (layout.pillToTrash !== null)
    assert.ok(Math.abs(layout.pillToTrash - 6) <= 1, `${where}: the pill is ${layout.pillToTrash}px from the trash can`);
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
  if (process.env.DEBUG) console.log(await page.evaluate(() => [...document.querySelectorAll('.rr-timeline-markers [aria-label]')].map((e) => e.getAttribute('aria-label'))));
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
      const trash = row.querySelector('.rr-custom-event__remove').getBoundingClientRect();
      return {
        inset: Math.round(row.querySelector('.rr-custom-event__choice-tick').getBoundingClientRect().left - listPanel.getBoundingClientRect().left),
        current: row.querySelector('[aria-current="true"]') !== null,
        spans: Math.abs(box.right - inner) <= 1,
        trashInside: trash.left >= box.left && trash.right <= box.right && trash.top >= box.top && trash.bottom <= box.bottom,
        rowFill: getComputedStyle(row).backgroundColor,
        choiceFill: getComputedStyle(row.querySelector('.rr-custom-event__choice')).backgroundColor,
      };
    });
  });
  assert.equal(layout.length, 2);
  for (const row of layout) {
    assert.ok(row.spans, `${path}: a list row stops short of the list's edge`);
    assert.ok(row.trashInside, `${path}: a row's trash can sits outside the row`);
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
  assert.notEqual(inStack.pillToTrash, null, `${path}: Step 2 shows no Current pill beside its trash can`);
  assertHeaderLine(await layoutOf(listPanel, 'Step 1'), `${path}: Step 1 in the stack`);
  await page.getByLabel('Remove Step 1: Clicks the name field').click();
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
async function graphOverAboveMarkers(browser) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  await page.goto(`http://127.0.0.1:${server.address().port}/chapters-above`);
  const alert = page.getByLabel(timedMarker('Alerts: Payment failed'));
  await alert.waitFor();
  const track = await page.locator('.rr-progress').boundingBox();
  await page.mouse.move(track.x + track.width * 0.75, track.y + track.height / 2);
  await page.locator('.rr-activity.shown').waitFor();
  const atAlert = await alert.evaluate((button) => {
    const box = button.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.bottom - 2);
    return { onAlert: button.contains(hit), onGraph: !!hit?.closest('.rr-activity') };
  });
  assert.deepEqual(atAlert, { onAlert: false, onGraph: true }, 'the alert sits over the shown activity graph');
  const order = await page.evaluate(() => {
    const z = (selector) => Number(getComputedStyle(document.querySelector(selector)).zIndex) || 0;
    return { graph: z('.rr-activity'), preview: z('.rr-progress > .rr-seek-preview') };
  });
  assert.ok(order.preview > order.graph, `the seek preview (${order.preview}) is not over the graph (${order.graph})`);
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
  await page.locator('.rr-activity.shown').waitFor();
  assert.equal(await page.locator('.rr-timeline-markers__chapter button').count(), 0);
  assert.equal(await page.locator('.rr-progress > .rr-seek-preview .rr-seek-preview__title').textContent(), 'Checkout');
  assert.equal(await page.locator('.rr-timeline-markers__chapter--hovered').count(), 1);
  await current.click();
  await page.locator('.rr-chapter', { hasText: 'Checkout' }).click();
  await page.waitForFunction(() => player.getReplayer().getCurrentTime() === 5000);
  assert.equal(await current.getAttribute('aria-label'), 'Chapters, current: Checkout');
  await page.mouse.click(track.x + track.width * 0.2, track.y + track.height / 2);
  await page.waitForFunction(() => document.querySelector('.rr-toolbar button[aria-label^="Chapters"]').getAttribute('aria-label') === 'Chapters, current: Browse');
  await current.click();
  const checkout = page.locator('.rr-chapter', { hasText: 'Checkout' });
  await checkout.focus();
  await page.keyboard.press('Delete');
  await checkout.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => removals), ['c2']);
  assert.deepEqual(errors, []);
  console.log('  chapters: segments under the graph, the current one in the toolbar, its list, Delete.');
  await chapterTheme(browser, '/chapters');
  await chapterTheme(browser, '/chapters-dark');
  await stackCountTheme(browser);
  await manyChapters(browser);
  await graphOverAboveMarkers(browser);
  console.log('  chapters readable on the light and dark themes; titles above the track, short ones left out.');
  await previews(browser, '/previews');
  await previews(browser, '/previews-dark');
  await placements(browser, '/placements');
  await placements(browser, '/placements-dark');
  console.log('  previews fit their content; list rows hold their trash can, on light and dark.');
  await page.close();
}
