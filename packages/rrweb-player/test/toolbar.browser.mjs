// Run against the built package: happy-dom applies neither the player's
// stylesheet nor color-mix(), so theme tokens and layout need a real browser.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium, firefox, webkit } from 'playwright';
import {
  assertNeverTwo,
  assertOnePopup,
  popupTrigger,
  shownPopups,
} from './one-popup.mjs';
import { assertPopupSpacing } from './popup-spacing.mjs';

const page = (
  props,
  style = '',
) => `<!doctype html><html><head><link rel="stylesheet" href="/style.css"></head>
<body><div id="player" style="${style}"></div><script type="module">
import Player from '/rrweb-player.js';
const start = 1700000000000;
const events = [
 { type: 4, timestamp: start, data: {href:'https://example.com',width:800,height:400} },
 { type: 2, timestamp: start+10, data: {node:{id:1,type:0,childNodes:[{id:2,type:2,tagName:'html',attributes:{},childNodes:[]}]},initialOffset:{top:0,left:0}} },
 { type: 3, timestamp: start+10000, data: {source:3,id:1,x:0,y:0} },
];
window.player = new Player({target:document.querySelector('#player'),props:{events,width:800,height:400,autoPlay:false,${props}}});
player.goto(5000,false);
</script></body></html>`;

// What each themed element paints with no token set, and what it paints with
// the token set. The defaults are the colors the toolbar painted before the
// tokens existed: #fff surface, #11103e text and #4950f6 accent.
const tokens = [
  {
    token: 'bar',
    selector: '.rr-controller',
    property: 'backgroundColor',
    unset: [255, 255, 255, 1],
    value: 'rgba(10, 19, 37, 0.92)',
  },
  {
    token: 'letterbox',
    selector: '.rr-player__frame',
    property: 'backgroundColor',
    unset: [0, 0, 0, 0],
    value: 'rgb(1, 2, 3)',
  },
  // 24% text over the surface.
  {
    token: 'track',
    selector: '.rr-progress',
    property: 'backgroundColor',
    unset: [197.88, 197.64, 208.68, 1],
    value: 'rgba(219, 226, 253, 0.14)',
  },
  // 55% accent over the surface.
  {
    token: 'played',
    selector: '.rr-progress__step',
    property: 'backgroundColor',
    unset: [154.9, 158.75, 250.05, 1],
    value: 'rgba(238, 194, 2, 0.4)',
  },
  {
    token: 'playhead-halo',
    selector: '.rr-progress__handler',
    property: 'boxShadow',
    unset: 'none',
    value: 'rgba(238, 194, 2, 0.18) 0px 0px 0px 4px',
  },
  // 28% accent over the surface.
  {
    token: 'control-selected',
    selector: '.rr-speed-presets [aria-pressed="true"]',
    property: 'backgroundColor',
    unset: [204.04, 206, 252.48, 1],
    value: 'rgb(255, 227, 115)',
  },
];

// The dashboard's dark theme: a transparent player, a translucent bar and
// letterbox bands of their own.
const dashboard = {
  surface: 'transparent',
  overlay: '#0a1325',
  text: '#e6ebff',
  accent: '#eec202',
  bar: 'rgb(10 19 37 / 0.92)',
  letterbox: '#0b1220',
  track: 'rgb(219 226 253 / 0.14)',
  played: 'rgb(238 194 2 / 0.4)',
  'playhead-halo': '0 0 0 4px rgb(238 194 2 / 0.18)',
  'control-selected': 'rgb(238 194 2 / 0.22)',
};
const styleOf = (values) =>
  Object.entries(values)
    .map(([name, value]) => `--rrweb-player-${name}: ${value}`)
    .join('; ');

const routes = new Map([
  ['/', page('features:{toolbar:true}')],
  ...tokens.map(({ token, value }) => [
    `/${token}`,
    page('features:{toolbar:true}', styleOf({ [token]: value })),
  ]),
  [
    '/translucent',
    page('features:{toolbar:true}', styleOf({ surface: 'rgb(0 0 0 / 0.5)' })),
  ],
  [
    '/dashboard',
    page(
      'features:{toolbar:true},speedOption:[0.25,1,2,4,8]',
      styleOf(dashboard),
    ),
  ],
  ['/classic', page('', styleOf(dashboard))],
  ['/narrow', page('features:{toolbar:true,jump:{}},width:260,height:200')],
  ['/wide-zoom', page('features:{toolbar:true,jump:{},zoom:{}}')],
  [
    '/download',
    page(
      "features:{toolbar:true,download:{links:[{label:'Video (MP4)',href:'https://example.com/a.mp4',description:'1080p'},{label:'Audio',href:'https://example.com/a.mp3'}]}}",
    ),
  ],
  ['/all', page('features:{toolbar:true,jump:{},zoom:{},download:{}}')],
  [
    '/captions',
    page('features:{toolbar:true}').replace(
      ' { type: 3,',
      " { type: 8, timestamp: start+2000, data: {type:'caption',text:'Hello'} },\n { type: 3,",
    ),
  ],
  // Smaller than the 800x400 recording, so the Zoom panel offers True size.
  [
    '/true-size',
    page('features:{toolbar:true,jump:{},zoom:{}},width:600,height:300'),
  ],
  [
    '/narrow-download',
    page(
      "features:{toolbar:true,jump:{},download:{links:[1,2,3].map((n)=>({label:'Video '+n,href:'https://example.com/'+n}))}},width:260,height:200",
    ),
  ],
  [
    '/narrow-zoom',
    page('features:{toolbar:true,jump:{},zoom:{}},width:260,height:200'),
  ],
  ['/tiny', page('features:{toolbar:true,jump:{}},width:160,height:120')],
  // The toolbar sits about 100px from the top of the viewport.
  [
    '/mid',
    page('features:{toolbar:true}', 'position:absolute;top:-330px;left:0'),
  ],
  // The toolbar sits near the top of the viewport, with no room above it.
  [
    '/top',
    page('features:{toolbar:true}', 'position:absolute;top:-390px;left:0'),
  ],
]);
const server = createServer(async (request, response) => {
  const file = /^\/([\w.-]+\.js|style\.css)$/.exec(request.url)?.[1];
  response.setHeader(
    'Content-Type',
    file?.endsWith('.js') ? 'text/javascript' : file ? 'text/css' : 'text/html',
  );
  response.end(
    file
      ? await readFile(new URL(`../dist/${file}`, import.meta.url))
      : routes.get(request.url),
  );
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const engines = { chromium, firefox, webkit };
const only = process.env.ENGINES?.split(',') ?? Object.keys(engines);
try {
  for (const name of only) {
    const browser = await engines[name].launch({ headless: true });
    try {
      await themeTokens(browser);
      await controlOrder(browser);
      await speedPresets(browser);
      await popupRows(browser);
      await zoomChecks(browser);
      await onePopup(browser);
      await foldedTabOrder(browser);
      await touchKeepsNoHover(browser);
      await overflowMenu(browser);
      await foldedZoom(browser);
      await changedMarks(browser);
      await changedMarksAcrossResize(browser);
      await changedMarkInForcedColors(browser);
      await popupPlacement(browser);
      console.log(`${name}: passed`);
    } finally {
      await browser.close();
    }
  }
} finally {
  await new Promise((resolve) => server.close(resolve));
}

/** Reads rgb(), rgba() and color(srgb …) as 0–255 channels and an alpha. */
function parseColor(text) {
  const srgb =
    /^color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)(?: \/ ([\d.e-]+))?\)$/.exec(
      text,
    );
  if (srgb)
    return [
      ...srgb.slice(1, 4).map((channel) => Number(channel) * 255),
      Number(srgb[4] ?? 1),
    ];
  const rgb =
    /^rgba?\(([\d.]+),? ([\d.]+),? ([\d.]+)(?:,? \/? ?([\d.]+))?\)$/.exec(text);
  assert.ok(rgb, `unreadable color ${text}`);
  return [...rgb.slice(1, 4).map(Number), Number(rgb[4] ?? 1)];
}
function assertPaint(actual, expected, message) {
  // Shadows and keywords compare as written; lone colors compare by channel.
  if (
    typeof expected === 'string' &&
    !/^(rgb|color)[^ ]*\)$/.test(expected.replace(/, /g, ','))
  )
    return assert.equal(actual, expected, message);
  const want = typeof expected === 'string' ? parseColor(expected) : expected;
  const got = parseColor(actual);
  const close = got.every(
    (channel, i) => Math.abs(channel - want[i]) <= (i === 3 ? 0.01 : 1),
  );
  assert.ok(
    close,
    `${message}: painted ${actual}, expected ${JSON.stringify(expected)}`,
  );
}

async function open(browser, path) {
  const tab = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  await tab.goto(`http://127.0.0.1:${server.address().port}${path}`, {
    waitUntil: 'domcontentloaded',
  });
  await tab.locator('.rr-controller').waitFor();
  return tab;
}
async function paint(tab, selector, property) {
  if (selector.startsWith('.rr-speed-presets')) {
    await tab
      .locator('.rr-toolbar__control[aria-label="Playback speed"]')
      .click();
  }
  await tab.locator(selector).first().waitFor();
  return tab
    .locator(selector)
    .first()
    .evaluate(
      (element, property) => getComputedStyle(element)[property],
      property,
    );
}

async function themeTokens(browser) {
  for (const { token, selector, property, unset, value } of tokens) {
    let tab = await open(browser, '/');
    assertPaint(await paint(tab, selector, property), unset, `${token} unset`);
    await tab.close();
    tab = await open(browser, `/${token}`);
    assertPaint(
      await paint(tab, selector, property),
      value,
      `--rrweb-player-${token}`,
    );
    await tab.close();
  }

  // A translucent surface is painted once, on the player. The frame stays
  // clear, so the area around the page is not darker than the player.
  let tab = await open(browser, '/translucent');
  assertPaint(
    await paint(tab, '.rr-player', 'backgroundColor'),
    [0, 0, 0, 0.5],
    'translucent surface',
  );
  assertPaint(
    await paint(tab, '.rr-player__frame', 'backgroundColor'),
    [0, 0, 0, 0],
    'frame over a translucent surface',
  );
  await tab.close();

  tab = await open(browser, '/dashboard');
  const expected = [
    ['.rr-player', 'backgroundColor', [0, 0, 0, 0]],
    ['.rr-controller', 'backgroundColor', [10, 19, 37, 0.92]],
    ['.rr-player__frame', 'backgroundColor', [11, 18, 32, 1]],
    ['.rr-progress', 'backgroundColor', [219, 226, 253, 0.14]],
    ['.rr-progress__step', 'backgroundColor', [238, 194, 2, 0.4]],
    ['.rr-progress__handler', 'backgroundColor', [238, 194, 2, 1]],
    [
      '.rr-progress__handler',
      'boxShadow',
      'rgba(238, 194, 2, 0.18) 0px 0px 0px 4px',
    ],
    [
      '.rr-speed-presets [aria-pressed="true"]',
      'backgroundColor',
      [238, 194, 2, 0.22],
    ],
  ];
  for (const [selector, property, value] of expected) {
    assertPaint(
      await paint(tab, selector, property),
      value,
      `dashboard theme: ${selector} ${property}`,
    );
  }
  await tab.close();

  // Without the toolbar, the player keeps its classic look whatever is set.
  tab = await open(browser, '/classic');
  const classic = [
    ['.rr-controller', 'backgroundColor', [255, 255, 255, 1]],
    ['.rr-player__frame', 'backgroundColor', [0, 0, 0, 0]],
    ['.rr-progress', 'backgroundColor', [238, 238, 238, 1]],
    ['.rr-progress__step', 'backgroundColor', [224, 225, 254, 1]],
    ['.rr-progress__handler', 'backgroundColor', [73, 80, 246, 1]],
    ['.rr-progress__handler', 'boxShadow', 'none'],
  ];
  for (const [selector, property, value] of classic) {
    assertPaint(
      await paint(tab, selector, property),
      value,
      `classic player: ${selector} ${property}`,
    );
  }
  await tab.close();
}

// Speed sits with the playback controls, right after the jumps and before
// the time.
async function controlOrder(browser) {
  const tab = await open(browser, '/wide-zoom');
  const order = await tab.locator('.rr-toolbar').evaluate((toolbar) =>
    [...toolbar.children]
      .filter((el) => el.getBoundingClientRect().width > 0)
      .slice(0, 5)
      .map((el) =>
        el.classList.contains('rr-time-pill')
          ? 'time'
          : el.getAttribute('aria-label') ??
            el.querySelector('[aria-label]')?.getAttribute('aria-label'),
      ),
  );
  assert.deepEqual(
    order.map((label) => label?.replace(/ \d+ seconds?$/, '')),
    ['Play', 'Back', 'Forward', 'Playback speed', 'time'],
    JSON.stringify(order),
  );
  await tab.close();
}

// The presets are full-width rows under the slider, in the host's order. The
// chosen one shows a check, so it does not rely on its tint.
async function speedPresets(browser) {
  const tab = await open(browser, '/dashboard');
  await tab
    .locator('.rr-toolbar__control[aria-label="Playback speed"]')
    .click();
  const list = await tab.locator('.rr-speed-presets').boundingBox();
  const slider = await tab
    .locator('.rr-control-panel .rr-control-range')
    .boundingBox();
  assert.ok(
    list.y >= slider.y + slider.height,
    `presets are not under the slider: ${JSON.stringify({ list, slider })}`,
  );
  const rows = await tab
    .locator('.rr-speed-presets button')
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const { top, bottom, width } = button.getBoundingClientRect();
        const check = button.querySelector('.rr-option__check');
        return {
          text: button.textContent.trim(),
          top,
          bottom,
          width,
          pressed: button.getAttribute('aria-pressed'),
          checked:
            check.checkVisibility({ visibilityProperty: true }) &&
            check.getBoundingClientRect().width > 0,
        };
      }),
    );
  assert.deepEqual(
    rows.map(({ text }) => text.match(/^[\d.]+×/)?.[0]),
    ['0.25×', '1×', '2×', '4×', '8×'],
  );
  assert.ok(
    rows.every(({ width }) => Math.abs(width - slider.width) < 1),
    `presets are not full width: ${JSON.stringify({ slider, rows })}`,
  );
  assert.ok(
    rows.every((row, i) => {
      const gap = i === 0 ? 2 : row.top - rows[i - 1].bottom;
      return gap >= 1 && gap <= 2.5;
    }),
    `presets are not 1 to 2px apart: ${JSON.stringify(rows)}`,
  );
  assert.deepEqual(
    rows.map(({ pressed, checked }) => [pressed, checked]),
    rows.map(({ text }) =>
      text.startsWith('1×') ? ['true', true] : ['false', false],
    ),
  );
  // Choosing another speed moves the check to it.
  await tab.locator('.rr-speed-presets button[aria-label="2× speed"]').click();
  assert.deepEqual(
    await tab
      .locator('.rr-speed-presets button')
      .evaluateAll((buttons) =>
        buttons
          .filter((button) =>
            button
              .querySelector('.rr-option__check')
              .checkVisibility({ visibilityProperty: true }),
          )
          .map((button) => [
            button.getAttribute('aria-label'),
            button.getAttribute('aria-pressed'),
          ]),
      ),
    [['2× speed', 'true']],
  );
  // Hovering a row is neutral, and the chosen row keeps its own tint.
  const tintOnHover = async (label) => {
    const row = tab.locator(`.rr-speed-presets button[aria-label="${label}"]`);
    await row.hover();
    return row.evaluate((button) => {
      const probe = document.createElement('i');
      button.append(probe);
      const resolve = (token) => {
        probe.style.background = `var(${token})`;
        return getComputedStyle(probe).backgroundColor;
      };
      const tint = getComputedStyle(button).backgroundColor;
      const result = {
        neutral: tint === resolve('--rr-subtle'),
        selected: tint === resolve('--rr-accent-soft'),
      };
      probe.remove();
      return result;
    });
  };
  assert.deepEqual(await tintOnHover('4× speed'), {
    neutral: true,
    selected: false,
  });
  assert.deepEqual(await tintOnHover('2× speed'), {
    neutral: false,
    selected: true,
  });
  await tab.close();
}

// A toolbar too narrow for its controls folds them into one menu. Play, time
// and fullscreen stay in the row, the replay switches sit on the menu, and
// each folded control opens its own panel with a way back.
async function overflowMenu(browser) {
  const wide = await open(browser, '/');
  assert.equal(await wide.locator('button[data-rr-panel="more"]').count(), 0);
  assert.ok(
    await wide
      .locator('.rr-toolbar__control[aria-label="Playback speed"]')
      .isVisible(),
  );
  await wide.close();

  const tab = await open(browser, '/narrow');
  const more = tab.locator('button[data-rr-panel="more"]');
  await more.waitFor();
  assert.ok(await tab.locator('button[data-rr-play]').isVisible());
  assert.ok(await tab.locator('.rr-time-pill').isVisible());
  assert.equal(
    await tab
      .locator('.rr-toolbar__control[aria-label="Playback speed"]')
      .isVisible(),
    false,
  );
  const toolbar = await tab.locator('.rr-toolbar').evaluate((row) => ({
    scroll: row.scrollWidth,
    client: row.clientWidth,
  }));
  assert.ok(
    toolbar.scroll <= toolbar.client,
    `still overflows: ${JSON.stringify(toolbar)}`,
  );

  await more.click();
  const menu = tab.getByRole('dialog', { name: 'More replay controls' });
  await menu.waitFor();
  await menu
    .getByRole('switch', { name: 'Skip inactive' })
    .or(menu.getByLabel('Skip inactive'))
    .first()
    .waitFor();
  await menu.getByRole('button', { name: 'Playback speed' }).click();
  const speed = tab.getByRole('dialog', { name: 'Playback speed' });
  await speed.waitFor();
  assert.equal(await menu.count(), 0);
  await speed.getByRole('button', { name: 'Back to replay controls' }).click();
  await menu.waitFor();
  assert.equal(
    await tab.evaluate(() =>
      document.activeElement?.getAttribute('data-rr-overflow-panel'),
    ),
    'speed',
  );
  // Focus leaving the menu's button closes a panel opened from the menu.
  await menu.getByRole('button', { name: 'Playback speed' }).click();
  await speed.waitFor();
  await more.focus();
  assert.equal(await speed.count(), 1);
  await tab.keyboard.press('Shift+Tab');
  await tab.waitForTimeout(50);
  assert.equal(await speed.count(), 0);
  await more.click();
  await menu.waitFor();
  // Escape from a folded panel returns to the menu's button.
  await menu.getByRole('button', { name: 'Playback speed' }).click();
  await speed.waitFor();
  await tab.keyboard.press('Escape');
  assert.equal(await speed.count(), 0);
  assert.equal(
    await tab.evaluate(() =>
      document.activeElement?.getAttribute('data-rr-panel'),
    ),
    'more',
  );
  await tab.close();

  // Too narrow even for the collapsed row, the toolbar still scrolls.
  const tiny = await open(browser, '/tiny');
  await tiny.locator('button[data-rr-panel="more"]').waitFor();
  const row = await tiny.locator('.rr-toolbar').evaluate((element) => ({
    overflowX: getComputedStyle(element).overflowX,
    scroll: element.scrollWidth,
    client: element.clientWidth,
  }));
  assert.ok(
    row.scroll <= row.client || row.overflowX === 'auto',
    JSON.stringify(row),
  );
  assert.equal(row.overflowX, 'auto', JSON.stringify(row));
  await tiny.close();
}

// A panel opens above its button, or below it when the viewport leaves too
// little room above, and never taller than the room it opens into.
async function popupPlacement(browser) {
  for (const [path, side] of [
    ['/', 'above'],
    ['/top', 'below'],
  ]) {
    const tab = await open(browser, path);
    const trigger = tab.locator(
      '.rr-toolbar__control[aria-label="Playback speed"]',
    );
    await trigger.click();
    const panel = tab.getByRole('dialog', { name: 'Playback speed' });
    await panel.waitFor();
    const button = await trigger.boundingBox();
    const box = await panel.boundingBox();
    if (side === 'above')
      assert.ok(
        box.y + box.height <= button.y,
        `${path}: ${JSON.stringify({ box, button })}`,
      );
    else
      assert.ok(
        box.y >= button.y + button.height,
        `${path}: ${JSON.stringify({ box, button })}`,
      );
    assert.ok(
      box.y >= 0 && box.y + box.height <= 700,
      `${path} leaves the viewport: ${JSON.stringify(box)}`,
    );
    await tab.close();
  }
  // The recording-start popup flips the same way, and needs its whole
  // height above before it opens there.
  for (const path of ['/top', '/mid']) {
    const tab = await open(browser, path);
    const time = tab.locator('.rr-time-pill');
    await time.focus();
    const tooltip = tab.getByRole('tooltip');
    await tooltip.waitFor();
    const pill = await time.boundingBox();
    const box = await tooltip.boundingBox();
    assert.ok(
      box.y >= 0 && box.y + box.height <= 700,
      `${path} start popup leaves the viewport: ${JSON.stringify({
        box,
        pill,
      })}`,
    );
    if (path === '/top')
      assert.ok(
        box.y >= pill.y + pill.height,
        `start popup: ${JSON.stringify({ box, pill })}`,
      );
    await tab.close();
  }
  // In a short viewport the panel shrinks to the room below and scrolls.
  const tab = await open(browser, '/top');
  await tab.setViewportSize({ width: 1000, height: 160 });
  await tab
    .locator('.rr-toolbar__control[aria-label="Playback speed"]')
    .click();
  const panel = tab.getByRole('dialog', { name: 'Playback speed' });
  await panel.waitFor();
  const fit = await panel.evaluate((element) => ({
    bottom: element.getBoundingClientRect().bottom,
    scrolls: element.scrollHeight > element.clientHeight,
  }));
  assert.ok(
    fit.bottom <= 160 && fit.scrolls,
    `short viewport: ${JSON.stringify(fit)}`,
  );
  await tab.close();
}

// Folded into the More menu, zoom opens from it, and its keyboard shortcut
// lights the More button since the zoom button is hidden.
async function foldedZoom(browser) {
  const tab = await open(browser, '/narrow-zoom');
  const more = tab.locator('button[data-rr-panel="more"]');
  await more.waitFor();
  await tab.locator('.rr-player').focus();
  await tab.keyboard.press('=');
  assert.ok(
    await more.evaluate((button) => button.getAnimations().length > 0),
    'the zoom shortcut did not light the More button',
  );
  await more.click();
  await tab
    .getByRole('dialog', { name: 'More replay controls' })
    .getByRole('button', { name: 'Zoom' })
    .click();
  await tab.getByRole('dialog', { name: 'Zoom' }).waitFor();
  // The zoom key above left Fit, so More and the zoom row are marked.
  assert.equal(
    await more.evaluate(
      (button) => getComputedStyle(button, '::after').content,
    ),
    '""',
  );
  await more.click();
  assert.match(
    await tab.locator('[data-rr-overflow-panel="zoom"]').innerText(),
    /Zoom\s*119%/,
  );
  await tab.close();
}

// A speed away from 1× marks its button with the accent and a dot, and
// once speed folds into the More menu, the More button and its row.
async function changedMarks(browser) {
  const mark = (button) =>
    button.evaluate((element) => ({
      color: getComputedStyle(element).color,
      dot: getComputedStyle(element, '::after').content,
    }));
  const wide = await open(browser, '/');
  const speed = wide.locator('.rr-toolbar__control[data-rr-panel="speed"]');
  const plain = await mark(speed);
  assert.equal(plain.dot, 'none');
  await wide.evaluate(() => window.player.setSpeed(2));
  const marked = await mark(speed);
  assert.notEqual(marked.color, plain.color);
  assert.equal(marked.dot, '""');
  await wide.evaluate(() => window.player.setSpeed(1));
  assert.deepEqual(await mark(speed), plain);
  await wide.close();

  const tab = await open(browser, '/narrow');
  const more = tab.locator('button[data-rr-panel="more"]');
  await more.waitFor();
  assert.equal((await mark(more)).dot, 'none');
  await tab.evaluate(() => window.player.setSpeed(2));
  assert.equal((await mark(more)).dot, '""');
  await more.click();
  const row = tab.locator('[data-rr-overflow-panel="speed"]');
  assert.match(await row.innerText(), /Playback speed\s*2×/);
  await tab.close();
}

// One player keeps its marks as the toolbar folds and unfolds: More stays
// marked while any folded setting is away from its default.
async function changedMarksAcrossResize(browser) {
  const tab = await open(browser, '/wide-zoom');
  const marked = (selector) =>
    tab
      .locator(selector)
      .evaluate((element) => element.hasAttribute('data-rr-changed'));
  const speed = '.rr-toolbar__control[data-rr-panel="speed"]';
  const zoom = '.rr-toolbar__control[data-rr-panel="zoom"]';
  const more = 'button[data-rr-panel="more"]';
  await tab.evaluate(() => {
    window.player.setSpeed(2);
    window.player.setZoom(1.5);
  });
  assert.ok(await marked(speed));
  assert.ok(await marked(zoom));
  await tab.evaluate(() => window.player.$set({ width: 260, height: 200 }));
  await tab.locator(more).waitFor();
  assert.ok(await marked(more));
  await tab.evaluate(() => window.player.setSpeed(1));
  assert.ok(
    await marked(more),
    'More lost its mark while zoom is still changed',
  );
  await tab.evaluate(() => window.player.trueSize());
  await tab.locator(more).click();
  assert.match(
    await tab.locator('[data-rr-overflow-panel="zoom"]').innerText(),
    /Zoom\s*True size · \d+%/,
  );
  await tab.keyboard.press('Escape');
  await tab.evaluate(() => window.player.fit());
  await tab.waitForFunction(
    (selector) =>
      !document.querySelector(selector)?.hasAttribute('data-rr-changed'),
    more,
  );
  await tab.evaluate(() => {
    window.player.setSpeed(2);
    window.player.setZoom(1.5);
  });
  await tab.evaluate(() => window.player.$set({ width: 800, height: 400 }));
  await tab.locator(more).waitFor({ state: 'detached' });
  assert.ok(await marked(speed));
  assert.ok(await marked(zoom), 'zoom lost its mark when the toolbar unfolded');
  assert.equal(
    await tab
      .locator(zoom)
      .evaluate(
        (button) =>
          button
            .getRootNode()
            .getElementById(button.getAttribute('aria-describedby'))
            ?.textContent,
      ),
    '150%',
  );
  await tab.close();
}

// Forced colors drop backgrounds, so the dot is drawn with a border.
async function changedMarkInForcedColors(browser) {
  const tab = await open(browser, '/');
  await tab.emulateMedia({ forcedColors: 'active' });
  await tab.evaluate(() => window.player.setSpeed(2));
  const dot = await tab
    .locator('.rr-toolbar__control[data-rr-panel="speed"]')
    .evaluate((element) => {
      const style = getComputedStyle(element, '::after');
      return { style: style.borderTopStyle, width: style.borderTopWidth };
    });
  assert.deepEqual(dot, { style: 'solid', width: '3px' });
  await tab.close();
}

// Rows look the same in every popup: spaced alike and lit with the neutral tint on hover.
async function popupRows(browser) {
  const check = async (path, name, rows, dividers = 0) => {
    const tab = await open(browser, path);
    // A page's own link style must not reach the download rows.
    await tab.addStyleTag({
      content: 'a { font: 16px/24px serif; border: 2px solid }',
    });
    await tab.locator(`button[data-rr-panel="${name}"]`).click();
    const panel = tab.locator(`.rr-control-panel[data-rr-panel="${name}"]`);
    await panel.waitFor();
    await assertPopupSpacing(panel, name, { rows, dividers });
    for (const row of await panel.locator('.rr-row').all()) {
      await row.hover();
      const [tint, neutral, selected] = await row.evaluate((element) => {
        const probe = document.createElement('i');
        probe.style.background = 'var(--rr-subtle)';
        element.append(probe);
        const paint = (node) => getComputedStyle(node).backgroundColor;
        const colors = [paint(element), paint(probe)];
        probe.style.background = 'var(--rr-accent-soft)';
        colors.push(paint(probe));
        probe.remove();
        return colors;
      });
      const pressed = (await row.getAttribute('aria-pressed')) === 'true';
      assert.equal(tint, pressed ? selected : neutral, `${name} row hover`);
    }
    await tab.close();
  };
  await check('/dashboard', 'speed', 5);
  await check('/captions', 'settings', 2);
  await check('/true-size', 'zoom', 3, 1);
  await check('/download', 'download', 3);
  await check('/narrow-zoom', 'more', 3, 1);
}

// The visible check follows the chosen zoom row.
async function zoomChecks(browser) {
  const tab = await open(browser, '/true-size');
  await tab.locator('button[data-rr-panel="zoom"]').click();
  const checked = () =>
    tab
      .locator('.rr-option')
      .evaluateAll((rows) =>
        rows
          .filter((row) =>
            row
              .querySelector('.rr-option__check')
              .checkVisibility({ visibilityProperty: true }),
          )
          .map((row) => row.textContent.trim()),
      );
  assert.deepEqual(await checked(), ['Fit to screen']);
  const slider = await tab
    .locator('.rr-control-panel .rr-control-range')
    .boundingBox();
  const list = await tab.locator('.rr-options').boundingBox();
  assert.ok(
    list.y >= slider.y + slider.height,
    'the zoom rows are not under the slider',
  );
  await tab.getByRole('button', { name: /^True size \d+%$/ }).click();
  assert.match((await checked()).join(), /^True size \d+%$/);
  await tab.getByRole('button', { name: 'Fit to screen' }).click();
  assert.deepEqual(await checked(), ['Fit to screen']);
  await tab.close();
}

// The toolbar shows one popup at a time. Moving the pointer to the next control
// swaps a popup the pointer opened, and leaves one opened on purpose alone.
async function onePopup(browser) {
  const tab = await open(browser, '/all');
  await assertOnePopup(tab, ['speed', 'time', 'zoom', 'settings', 'download']);
  const trigger = (name) => popupTrigger(tab, name);
  const shown = () => shownPopups(tab);
  // Clicked open, a panel stays while the pointer visits the time.
  await trigger('speed').click();
  await trigger('time').hover();
  assert.deepEqual(
    await shown(),
    ['speed'],
    'the time replaced a pinned panel',
  );
  // Focus moves the popup on, and a focused time stays while visiting speed.
  await trigger('time').focus();
  assert.deepEqual(await shown(), ['time'], 'focusing the time');
  assert.ok(
    await trigger('time').evaluate((element) =>
      document
        .getElementById(element.getAttribute('aria-describedby'))
        ?.matches('.rr-start-tooltip'),
    ),
    'a focused time is not described by its popup',
  );
  await trigger('speed').hover();
  assert.deepEqual(await shown(), ['time'], 'speed replaced a focused time');
  await trigger('speed').click();
  assert.deepEqual(await shown(), ['speed'], 'clicking speed');
  await tab.keyboard.press('Escape');
  assert.deepEqual(await shown(), [], 'Escape');
  await trigger('time').focus();
  assert.deepEqual(await shown(), ['time'], 'focusing the time again');
  await tab.keyboard.press('Escape');
  assert.deepEqual(await shown(), [], 'Escape on the time');
  // Under the mouse, a time closed with Escape stays closed when focus leaves.
  await trigger('time').hover();
  await trigger('time').focus();
  await tab.keyboard.press('Escape');
  await trigger('time').evaluate((element) => element.blur());
  assert.deepEqual(await shown(), [], 'losing focus after Escape');
  await assertNeverTwo(tab);
  // Folded into the More menu, the toolbar still has the time and its popup.
  await tab.mouse.move(1, 1);
  await tab.evaluate(() => window.player.$set({ width: 260, height: 200 }));
  await trigger('more').waitFor();
  await trigger('time').focus();
  assert.deepEqual(await shown(), ['time'], 'focusing the time while folded');
  await trigger('more').click();
  assert.deepEqual(await shown(), ['more'], 'opening the More menu');
  await assertNeverTwo(tab);
  await tab.close();
}

// Tab leaves a panel opened from the More menu as if it followed the More
// button, and closes it so that focus does not loop back in.
async function foldedTabOrder(browser) {
  // Safari's Tab skips buttons unless Option is held.
  const key = browser.browserType().name() === 'webkit' ? 'Alt+Tab' : 'Tab';
  for (const [path, icon, last] of [
    // The speed panel comes before the More button in the page, the rest after.
    ['/narrow', 'speed', '.rr-option'],
    ['/narrow-zoom', 'zoom', 'input[type="checkbox"]'],
    ['/narrow-download', 'download', 'a'],
  ]) {
    const tab = await open(browser, path);
    const more = tab.locator('button[data-rr-panel="more"]');
    const panel = tab.locator(`.rr-control-panel[data-rr-panel="${icon}"]`);
    const focused = (name) =>
      tab.evaluate(
        (attribute) => document.activeElement?.getAttribute(attribute),
        name,
      );
    const openFolded = async () => {
      await more.click();
      await tab.locator(`[data-rr-overflow-panel="${icon}"]`).click();
    };
    await openFolded();
    await panel
      .getByRole('button', { name: 'Back to replay controls' })
      .focus();
    await tab.keyboard.press(`Shift+${key}`);
    assert.equal(await focused('data-rr-panel'), 'more', `${icon}: Shift+Tab`);
    assert.equal(
      await panel.count(),
      0,
      `${icon}: Shift+Tab left the panel open`,
    );
    await openFolded();
    // Tab visits every control in the panel, in order.
    const at = () =>
      panel.evaluate((element) => {
        const stops = [
          ...element.querySelectorAll(
            'button:not(:disabled), input:not(:disabled), a[href]',
          ),
        ];
        return {
          index: stops.indexOf(document.activeElement),
          count: stops.length,
        };
      });
    const { count } = await at();
    assert.ok(count > 3);
    for (let index = 0; index < count; index++) {
      await tab.keyboard.press(key);
      assert.deepEqual(
        await at(),
        { index, count },
        `${icon}: Tab ${index + 1}`,
      );
    }
    // Ctrl+Tab belongs to the browser.
    await panel.locator(last).last().focus();
    await panel
      .locator(last)
      .last()
      .dispatchEvent('keydown', { key: 'Tab', ctrlKey: true, bubbles: true });
    assert.ok(await panel.isVisible(), `${icon}: Ctrl+Tab closed the panel`);
    await tab.keyboard.press(key);
    assert.equal(await focused('aria-label'), 'Fullscreen', `${icon}: Tab`);
    assert.equal(await panel.count(), 0, `${icon}: Tab left the panel open`);
    await openFolded();
    await tab.evaluate(() =>
      document.addEventListener(
        'keydown',
        (event) => event.key === 'Tab' && event.preventDefault(),
        { capture: true },
      ),
    );
    await panel.locator(last).last().focus();
    await tab.keyboard.press(key);
    assert.ok(
      await panel.isVisible(),
      `${icon}: a Tab the page handled moved focus`,
    );
    await tab.close();
  }
}

// A tap leaves :hover behind on a touch screen, which must not light a row or
// a button as if it were chosen.
async function touchKeepsNoHover(browser) {
  if (browser.browserType().name() === 'firefox') return; // No touch emulation.
  const context = await browser.newContext({
    viewport: { width: 1000, height: 700 },
    hasTouch: true,
    isMobile: true,
  });
  const tab = await open(context, '/wide-zoom');
  assert.ok(await tab.evaluate(() => matchMedia('(hover: none)').matches));
  const background = (target) =>
    target.evaluate((element) => getComputedStyle(element).backgroundColor);
  const clear = 'rgba(0, 0, 0, 0)';
  const settings = tab.locator('button[data-rr-panel="settings"]');
  await settings.tap();
  const row = tab.locator('.rr-setting').first();
  await row.tap();
  assert.ok(
    await row.evaluate((element) => element.matches(':hover')),
    'the tap left no hover to test',
  );
  assert.equal(await background(row), clear, 'a tapped row stays lit');
  await tab.locator('button[aria-label^="Forward"]').tap();
  assert.equal(
    await background(tab.locator('button[aria-label^="Forward"]')),
    clear,
    'a tapped button stays lit',
  );
  await context.close();
}
