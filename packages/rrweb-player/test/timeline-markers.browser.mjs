// Run against the built package so exports, styles and native keyboard behavior are exercised.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium, firefox, webkit } from 'playwright';
import { EventType } from '@rrweb/types';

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
const hostHtml = `<!doctype html><html><head><link rel="stylesheet" href="/style.css"></head>
<body><div id="player"></div><button id="elsewhere">Elsewhere</button><script type="module">
import Player from '/rrweb-player.js';
const start = 1700000000000;
const events = [
 { type: 4, timestamp: start, data: {href:'https://example.com',width:800,height:400} },
 { type: 5, timestamp: start+10000, data: {tag:'end',payload:{}} },
];
window.selections = [];
const items = [
 { id: 'a', timeOffset: 8000, text: 'A' },
 { id: 'b', timeOffset: 8000, text: 'B' },
 { id: 'c', timeOffset: 3000, text: 'C' },
];
window.player = new Player({target:document.querySelector('#player'),props:{events,width:800,height:400,autoPlay:false,skipInactive:false,features:{timeline:{markers:{items,
 onSelect(selection){ selections.push(selection.id); },
}}}}});
player.goto(0,false);
</script></body></html>`;
const server = createServer(async (request, response) => {
  const file =
    request.url === '/rrweb-player.js'
      ? 'rrweb-player.js'
      : request.url === '/style.css'
      ? 'style.css'
      : null;
  response.setHeader(
    'Content-Type',
    file?.endsWith('.js') ? 'text/javascript' : file ? 'text/css' : 'text/html',
  );
  response.end(
    file
      ? await readFile(new URL(`../dist/${file}`, import.meta.url))
      : request.url === '/host'
      ? hostHtml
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
      await stacks(browser);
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
    name: 'Timeline marker: Recorded',
    exact: true,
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

  // Regeneration can move a keyed node without disconnecting it.
  await page.evaluate(() =>
    player.setTimelineMarkers([
      { id: 'reorder-a', timeOffset: 1000, text: 'Reorder A' },
      { id: 'reorder-b', timeOffset: 4000, text: 'Reorder B' },
      { id: 'reorder-c', timeOffset: 7000, text: 'Reorder C' },
    ]),
  );
  const reordered = page.getByRole('button', {
    name: 'Timeline marker: Reorder A',
    exact: true,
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
    '2 timeline markers: Panel first',
  );
  await page.keyboard.press('Enter');
  await page.getByRole('dialog').waitFor({ state: 'visible' });
  assert.equal(
    await page.evaluate(() =>
      document.activeElement.getAttribute('aria-label'),
    ),
    'Timeline marker: Panel first',
  );
  await page.keyboard.press('Escape');
  assert.equal(
    await page.evaluate(() =>
      document.activeElement.getAttribute('aria-label'),
    ),
    '2 timeline markers: Panel first',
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
    name: 'Timeline marker: Step 55',
    exact: true,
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
    .getByRole('button', { name: 'Timeline marker: Merge B', exact: true })
    .focus();
  await page.evaluate(() => player.$set({ width: 320, height: 400 }));
  await page.waitForFunction(
    () => document.querySelectorAll('.rr-custom-event').length === 3,
  );
  assert.equal(
    await page.evaluate(() =>
      document.activeElement.getAttribute('aria-label'),
    ),
    '2 timeline markers: Merge A',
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
    .getByRole('button', { name: 'Timeline marker: Start', exact: true })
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
    .getByRole('button', { name: '2 timeline markers: end', exact: true })
    .press('Enter');
  await page
    .getByRole('button', { name: 'Timeline marker: End', exact: true })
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
    .getByRole('button', { name: '2 timeline markers: Recorded', exact: true })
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
    .getByRole('button', { name: '2 timeline markers: Recorded', exact: true })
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
  const under = page.getByRole('button', { name: 'Timeline marker: Under the playhead', exact: true });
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
    'Custom event: end',
  );
  assert.deepEqual(errors, []);
  console.log(
    `  native Enter/Space/Tab/Escape, ${wideCount} dense groups -> ${narrowCount} on resize, regeneration, coexistence, selection override, seek boundaries, unchanged events.`,
  );
}

// Real pointer use of a stack's list: the browser's own event order and focus.
async function stacks(browser) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/host`);
  await page.waitForFunction(() => !!window.player);
  const stack = page.getByRole('button', { name: '2 timeline markers: A', exact: true });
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
  const choiceB = page.getByRole('button', { name: 'Timeline marker: B', exact: true });
  await choiceB.waitFor();
  const choiceBox = await choiceB.boundingBox();
  await page.mouse.move(choiceBox.x + choiceBox.width / 2, choiceBox.y + choiceBox.height / 2, { steps: 8 });
  await page.mouse.click(choiceBox.x + choiceBox.width / 2, choiceBox.y + choiceBox.height / 2);
  await dialog.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => selections), ['b']);
  assert.equal(await page.evaluate(() => player.getReplayer().getCurrentTime()), 8000);

  await page.locator('#elsewhere').focus();
  await page.getByRole('button', { name: 'Timeline marker: C', exact: true }).hover();
  await page.getByRole('tooltip').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('tooltip').waitFor({ state: 'detached' });

  assert.deepEqual(errors, []);
  console.log('  list dismissal and toggling, hover to pick, hover Escape.');
  await page.close();
}
