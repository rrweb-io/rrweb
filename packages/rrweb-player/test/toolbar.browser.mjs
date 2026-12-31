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
  ['/wide', page('features:{toolbar:true,jump:{}}')],
  [
    '/download',
    page(
      "features:{toolbar:true,download:{links:[{label:'Video (MP4)',href:'https://example.com/a.mp4',description:'1080p'},{label:'Audio',href:'https://example.com/a.mp3'}]}}",
    ),
  ],
  ['/all', page('features:{toolbar:true,jump:{},download:{}}')],
  [
    '/captions',
    page('features:{toolbar:true}').replace(
      ' { type: 3,',
      " { type: 8, timestamp: start+2000, data: {type:'caption',text:'Hello'} },\n { type: 3,",
    ),
  ],
  [
    '/narrow-download',
    page(
      "features:{toolbar:true,jump:{},download:{links:[1,2,3].map((n)=>({label:'Video '+n,href:'https://example.com/'+n}))}},width:260,height:200",
    ),
  ],
  [
    '/quirks',
    page('features:{toolbar:true},width:320,height:200').replace(
      '<!doctype html><html><head>',
      '<html><head><style>html, body { overflow-x: hidden }</style>',
    ),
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
      await onePopup(browser);
      await foldedTabOrder(browser);
      await touchKeepsNoHover(browser);
      await overflowMenu(browser);
      await changedMarks(browser);
      await changedMarkInForcedColors(browser);
      await popupPlacement(browser);
      await fillsWindow(browser);
      await fillsQuirksWindow(browser);
      await opensFullscreen(browser);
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
  const tab = await open(browser, '/wide');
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

async function phone(browser) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 700 },
    hasTouch: true,
  });
  await context.addInitScript(() => {
    for (const name of [
      'requestFullscreen',
      'webkitRequestFullscreen',
      'webkitRequestFullScreen',
      'mozRequestFullScreen',
    ])
      delete Element.prototype[name];
  });
  return context;
}

// A page without a doctype can scroll while none of its elements says so.
async function fillsQuirksWindow(browser) {
  const context = await phone(browser);
  const tab = await open(context, '/quirks');
  await tab.evaluate(() => {
    document.querySelector('#player').style.marginTop = '900px';
    document.body.style.width = '800px';
    scrollTo(100, 99999);
  });
  const position = () => tab.evaluate(() => [scrollX, scrollY]);
  const before = await position();
  assert.ok(before[0] && before[1], 'the quirks page does not scroll');
  await tab.getByRole('button', { name: 'Fullscreen', exact: true }).tap();
  const leave = tab.getByRole('button', { name: 'Exit fullscreen' });
  await leave.waitFor();
  // Turning the phone, or an older iPhone, can move the page.
  await tab.evaluate(() => scrollTo(0, 0));
  await leave.tap();
  await leave.waitFor({ state: 'detached' });
  const settle = () =>
    tab.evaluate(async () => {
      for (let frame = 0; frame < 3; frame += 1)
        await new Promise(requestAnimationFrame);
    });
  await settle();
  assert.deepEqual(await position(), before, 'the quirks page');

  // Also when it was at the top.
  await tab.evaluate(() => {
    scrollTo(0, 0);
    window.player.toggleFullscreen();
    scrollTo(50, 100);
    window.player.toggleFullscreen();
  });
  await settle();
  assert.deepEqual(await position(), [0, 0], 'the top of the page');

  // A popup that opened below its button follows the player to the top layer,
  // also when the player already had the size of the window.
  await tab.evaluate(async () => {
    window.player.$set({ width: 390, height: 620 });
    document.body.style.margin = '0';
    for (let frame = 0; frame < 3; frame += 1)
      await new Promise(requestAnimationFrame);
    const { bottom } = document
      .querySelector('.rr-player')
      .getBoundingClientRect();
    document.body.style.paddingBottom = '900px';
    scrollTo(0, scrollY + bottom - 90);
  });
  await tab.locator('button[data-rr-panel="settings"]').click();
  const panel = tab.locator('.rr-control-panel');
  const button = tab.locator('button[data-rr-panel="settings"]');
  assert.ok(
    (await panel.boundingBox()).y > (await button.boundingBox()).y,
    'the Settings popup does not open below',
  );
  await tab.evaluate(() => window.player.toggleFullscreen());
  await settle();
  const moved = await panel.boundingBox();
  assert.ok(
    moved.y >= 0 && moved.y + moved.height <= (await button.boundingBox()).y,
    'the Settings popup stays behind',
  );
  await context.close();
}

// A browser with fullscreen uses it.
async function opensFullscreen(browser) {
  const tab = await open(browser, '/');
  assert.deepEqual(
    await tab.evaluate(() => {
      let requested;
      for (const name of [
        'webkitRequestFullscreen',
        'webkitRequestFullScreen',
        'mozRequestFullScreen',
      ])
        delete Element.prototype[name];
      Element.prototype.requestFullscreen = function () {
        requested = this;
        return Promise.resolve();
      };
      window.player.toggleFullscreen();
      const root = document.querySelector('.rr-player');
      return [requested === root, root.hasAttribute('popover')];
    }),
    [true, false],
  );
  await tab.close();
}

// iPhones cannot make the player fullscreen, so it fills the window instead,
// above a page that clips, moves and covers the element holding it.
async function fillsWindow(browser) {
  const context = await phone(browser);
  const tab = await open(context, '/');
  // At the end of the page, which gets shorter without the player in it.
  await tab.evaluate(() => {
    window.player.$set({ width: 320, height: 200 });
    document.querySelector('#player').style.cssText =
      'display:flow-root;margin-top:900px;overflow:hidden;width:330px;transform:translate(10px,10px)';
    // Reachable as document.host.
    document.body.appendChild(document.createElement('form')).name = 'host';
    // Reachable as document.documentElement.
    document.body.appendChild(document.createElement('iframe')).name = 'head';
    // Reachable as document.scrollLeft.
    document.body.appendChild(document.createElement('img')).name =
      'scrollLeft';
    const header = document.body.appendChild(document.createElement('header'));
    header.style.cssText =
      'position:fixed;inset:0 0 auto;height:60px;z-index:99999';
  });
  const layout = () =>
    tab.evaluate(async () => {
      await new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      );
      const box = (selector) => {
        const element = document.querySelector(selector);
        if (!element) return null;
        const { x, y, width, height } = element.getBoundingClientRect();
        return [x, y, width, height].map(Math.round);
      };
      return {
        player: box('.rr-player'),
        viewport: box('.rr-player__viewport'),
        frame: box('.rr-player__frame'),
        controller: box('.rr-controller'),
        replay: box('.replayer-wrapper')[2],
        players: document.querySelectorAll('.rr-player').length,
        page: getComputedStyle(document.documentElement).overflowY,
        pageStyle: document.documentElement.getAttribute('style'),
        scroll: [scrollY, document.documentElement.scrollHeight],
      };
    });
  // The page's own styles stay as they are, and a form around the player has
  // an input that hides its scrollTo.
  await tab.evaluate(() => {
    const host = document.querySelector('#player');
    const form = document.createElement('form');
    form.style.display = 'contents';
    form.innerHTML = '<input type="hidden" name="scrollTo">';
    host.before(form);
    form.append(host);
    document.documentElement.style.overflowX = 'clip';
    scrollTo(0, 99999);
  });
  const embedded = await layout();
  assert.ok(embedded.scroll[0] > 0, 'the page does not scroll');
  const filled = async (width, height) => {
    const now = await layout();
    assert.deepEqual(now.player, [0, 0, width, height], 'player');
    const middle = await tab.evaluate(() =>
      ['.rr-player__viewport', '.replayer-wrapper'].map((selector) => {
        const { x, y, width, height } = document
          .querySelector(selector)
          .getBoundingClientRect();
        return [Math.round(x + width / 2), Math.round(y + height / 2)];
      }),
    );
    assert.deepEqual(middle[1], middle[0], 'the replay is off centre');
    assert.equal(
      await tab.evaluate(
        () =>
          getComputedStyle(document.querySelector('.rr-player'), '::backdrop')
            .backgroundColor,
      ),
      'rgb(0, 0, 0)',
      'the page shows through',
    );
    assert.deepEqual(now.viewport.slice(0, 3), [0, 0, width], 'replay');
    assert.deepEqual(now.frame, now.viewport, 'the replay is cropped');
    assert.equal(now.controller[1], now.viewport[3], 'controls');
    assert.equal(now.viewport[3] + now.controller[3], height, 'heights');
    assert.equal(
      now.replay,
      Math.round(Math.min(width / 800, now.viewport[3] / 400) * 800),
      'replay scale',
    );
    assert.equal(now.page, 'hidden', 'the page scrolls behind the player');
    assert.ok(
      await tab.evaluate(() =>
        [
          [5, 5],
          [innerWidth - 5, 5],
          [5, innerHeight - 5],
          [innerWidth - 5, innerHeight - 5],
        ].every(([x, y]) =>
          document.elementFromPoint(x, y)?.closest('.rr-player'),
        ),
      ),
      'the page shows over the player',
    );
  };
  const enter = async () => {
    await tab.getByRole('button', { name: 'Fullscreen', exact: true }).click();
    await filled(390, 700);
  };
  const leave = () =>
    tab.getByRole('button', { name: 'Exit fullscreen' }).click();

  // The replay's own page survives going there and back.
  const replayed = () =>
    tab.evaluate(
      () =>
        document.querySelector('.rr-player iframe').contentDocument.body
          .textContent,
    );
  await tab.evaluate(() =>
    document
      .querySelector('.rr-player iframe')
      .contentDocument.body.append('still here'),
  );
  await enter();
  assert.match(await replayed(), /still here/, 'filling lost the replay');
  // An automatic popover would close the ones the page has open.
  assert.equal(
    await tab.evaluate(() => document.querySelector('.rr-player').popover),
    'manual',
  );
  await leave();
  await layout();
  assert.match(await replayed(), /still here/, 'leaving lost the replay');

  // Also a player that is wider than the window.
  await tab.evaluate(() => {
    window.player.$set({ width: 1024, height: 576 });
    window.player.toggleFullscreen();
  });
  await filled(390, 700);
  await leave();
  assert.deepEqual((await layout()).viewport.slice(2), [1024, 576]);
  await tab.evaluate(() => {
    window.player.$set({ width: 320, height: 200 });
  });
  await layout();
  await tab.evaluate(() => scrollTo(0, 99999));
  assert.deepEqual(await layout(), embedded);

  await enter();
  await tab.setViewportSize({ width: 700, height: 390 });
  await filled(700, 390);
  await tab.setViewportSize({ width: 700, height: 340 });
  await filled(700, 340);
  // Safari's address bar changes only the height.
  await tab.setViewportSize({ width: 390, height: 600 });
  await filled(390, 600);
  await tab.setViewportSize({ width: 390, height: 700 });
  await filled(390, 700);
  await tab.locator('button[data-rr-panel="settings"]').click();
  const box = await tab.locator('.rr-control-panel').boundingBox();
  assert.ok(
    box.x >= 0 &&
      box.y >= 0 &&
      box.x + box.width <= 390 &&
      box.y + box.height <= 700,
    'the Settings popup leaves the window',
  );
  await tab.keyboard.press('Escape');
  await filled(390, 700);
  await leave();
  // A popup that was already open follows the controls when the phone turns.
  await tab.locator('button[data-rr-panel="settings"]').click();
  await tab.evaluate(() => window.player.toggleFullscreen());
  await filled(390, 700);
  await tab.setViewportSize({ width: 700, height: 390 });
  await filled(700, 390);
  const turned = await tab.locator('.rr-control-panel').boundingBox();
  assert.ok(
    turned.y >= 0 && turned.y + turned.height <= 390,
    'the open Settings popup leaves the turned window',
  );
  const settings = await tab
    .locator('button[data-rr-panel="settings"]')
    .boundingBox();
  const middle = settings.x + settings.width / 2;
  assert.ok(
    turned.x < middle && middle < turned.x + turned.width,
    'the open Settings popup leaves its button',
  );
  assert.ok(
    turned.y + turned.height <= settings.y,
    'the open Settings popup covers the controls',
  );
  await tab.keyboard.press('Escape');
  await tab.setViewportSize({ width: 390, height: 700 });
  await filled(390, 700);
  // Older iPhones can scroll a locked page.
  await tab.evaluate(() => scrollTo(0, 100));
  await leave();
  assert.deepEqual(await layout(), embedded, 'leaving changed the page');

  // Page styles that place and size the player do not move the button away.
  await tab.evaluate(() =>
    document.documentElement.insertAdjacentHTML(
      'beforeend',
      '<style id="placed">#player > div { position: relative; min-width: 500px; min-height: 900px; max-width: 300px; margin: 20px; padding-top: 56px; border-top: 56px solid; transform: translateY(50px); translate: 0 56px; scale: 1.5; rotate: 10deg }</style>',
    ),
  );
  await enter();
  await leave();
  await tab.evaluate(() => {
    document.querySelector('#placed').remove();
    scrollTo(0, 99999);
  });
  assert.deepEqual(await layout(), embedded);

  // Nor does a page with vertical text.
  await tab.evaluate(() => {
    document.querySelector('#player').style.writingMode = 'vertical-rl';
    window.player.toggleFullscreen();
  });
  await filled(390, 700);
  await leave();
  await tab.evaluate(() => {
    document.querySelector('#player').style.writingMode = '';
  });
  await layout();
  await tab.evaluate(() => scrollTo(0, 99999));
  assert.deepEqual(await layout(), embedded);

  // A size the host sets meanwhile applies once the player is back.
  await enter();
  await tab.evaluate(() => window.player.$set({ width: 300 }));
  await filled(390, 700);
  await tab.evaluate(() => window.player.$set({ height: 180 }));
  await filled(390, 700);
  await leave();
  const resized = await layout();
  assert.deepEqual(
    [...resized.player.slice(2), ...resized.viewport.slice(2), resized.replay],
    [300, 180 + resized.controller[3], 300, 180, 300],
    'lost the size the host set',
  );
  await tab.evaluate(() => window.player.$set({ width: 320, height: 200 }));
  await layout();
  await tab.evaluate(() => scrollTo(0, 99999));

  // Without the button to leave it, the player neither stays nor fills.
  for (const [without, back] of [
    [{ controls: { fullscreen: false } }, { controls: { fullscreen: true } }],
    [{ showController: false }, { showController: true }],
  ]) {
    await enter();
    await tab.evaluate((props) => {
      scrollTo(0, 100);
      window.player.$set({ width: 300 });
      window.player.$set(props);
    }, without);
    const stopped = await layout();
    assert.equal(stopped.page, embedded.page, 'stayed, no way out');
    assert.deepEqual(stopped.viewport.slice(2), [300, 200], 'kept its size');
    // As far down as the page still goes, without the controls.
    assert.equal(
      stopped.scroll[0],
      Math.min(embedded.scroll[0], stopped.scroll[1] - 700),
      'lost the page position',
    );
    assert.equal(
      await tab.evaluate(() => {
        window.player.toggleFullscreen();
        return document.querySelector('.rr-player').hasAttribute('popover');
      }),
      false,
      'filled with no way out',
    );
    await tab.evaluate(
      (props) => window.player.$set({ ...props, width: 320 }),
      back,
    );
    const ended = await layout();
    if (without.controls)
      assert.deepEqual(ended.scroll, embedded.scroll, 'lost the page position');
    await tab.evaluate(() => scrollTo(0, 99999));
    assert.deepEqual(await layout(), embedded);
  }

  // Moving the player ends it, and so does destroying it.
  await enter();
  await tab.evaluate(() => {
    const host = document.querySelector('#player');
    host.parentElement.insertBefore(host, host.nextSibling);
  });
  // Firefox scrolls the page up when its host moves the player, filled or not.
  await layout();
  await tab.evaluate(() => scrollTo(0, 99999));
  assert.deepEqual(await layout(), embedded, 'moving the player');
  // Also where the page's styles would keep a closed popover in sight, at the
  // size it had.
  await enter();
  await tab.evaluate(() => {
    document.documentElement.insertAdjacentHTML(
      'beforeend',
      '<style id="shown">#player > div { display: block }</style>',
    );
    const host = document.querySelector('#player');
    host.style.transform = 'none';
    host.parentElement.insertBefore(host, host.nextSibling);
  });
  assert.equal(
    (await layout()).page,
    embedded.page,
    'moving a player kept in sight',
  );
  await tab.evaluate(() => {
    document.querySelector('#shown').remove();
    document.querySelector('#player').style.transform = 'translate(10px,10px)';
    scrollTo(0, 99999);
  });
  assert.deepEqual(await layout(), embedded);
  // Inputs can hide more of the form's properties. Playwright needs those too,
  // so they are only there within the page.
  assert.equal(
    await tab.evaluate(() => {
      const form = document.querySelector('#player').parentElement;
      const inputs = ['parentElement', 'matches'].map((name) => {
        const input = document.createElement('input');
        input.type = 'hidden';
        input.name = name;
        return input;
      });
      form.append(...inputs);
      window.player.toggleFullscreen();
      inputs.forEach((input) => input.remove());
      return document.querySelector('.rr-player').matches(':popover-open');
    }),
    true,
    'inputs of a form around the player',
  );
  await filled(390, 700);
  await leave();
  assert.deepEqual(await layout(), embedded);
  // So does keeping it out of the page for a while.
  await enter();
  await tab.evaluate(() => {
    const host = document.querySelector('#player');
    window.kept = { host, form: host.parentElement };
    document.createDocumentFragment().append(host);
  });
  await tab.waitForFunction(
    (page) => getComputedStyle(document.documentElement).overflowY === page,
    embedded.page,
    { timeout: 2000 },
  );
  await tab.evaluate(() => {
    window.kept.form.append(window.kept.host);
    scrollTo(0, 99999);
  });
  assert.deepEqual(await layout(), embedded, 'taking the player out');
  // So does hiding it, before a move that brings it back.
  await enter();
  await tab.evaluate(() => {
    document.querySelector('#player').style.display = 'none';
  });
  assert.equal((await layout()).page, embedded.page, 'hiding the player');
  await tab.evaluate(() => {
    const host = document.querySelector('#player');
    host.parentElement.insertBefore(host, host.nextSibling);
    host.style.display = 'flow-root';
    scrollTo(0, 99999);
  });
  assert.deepEqual(await layout(), embedded, 'hiding and moving the player');
  // A scrolling column, whose items shrink to fit, keeps its place.
  await tab.evaluate(() => {
    const host = document.querySelector('#player');
    host.style.cssText =
      'display:flex;flex-direction:column;height:100dvh;overflow:auto';
    const before = document.createElement('div');
    before.style.cssText = 'flex:none;height:900px;width:500px';
    host.prepend(before);
    host.scrollTo(100, 99999);
  });
  const column = () =>
    tab.evaluate(() => {
      const { scrollTop, scrollLeft, scrollHeight } =
        document.querySelector('#player');
      return [scrollTop, scrollLeft, scrollHeight];
    });
  await layout();
  const scrolled = await column();
  assert.ok(scrolled[0] > 0 && scrolled[1] > 0, 'the column does not scroll');
  await enter();
  // Turning the phone and back makes the column taller for a while.
  await tab.setViewportSize({ width: 390, height: 900 });
  await filled(390, 900);
  assert.ok((await column())[0] < scrolled[0], 'the column did not move');
  // On its side the column is wide enough to need no scrolling across.
  await tab.setViewportSize({ width: 700, height: 390 });
  await filled(700, 390);
  assert.equal((await column())[1], 0, 'the column still scrolls across');
  await tab.setViewportSize({ width: 390, height: 700 });
  await filled(390, 700);
  await leave();
  await layout();
  assert.deepEqual(await column(), scrolled, 'the column lost its place');
  // Also when the player is taller than the window it filled.
  await tab.setViewportSize({ width: 700, height: 390 });
  await tab.evaluate(() => window.player.$set({ width: 600, height: 400 }));
  await layout();
  await tab.evaluate(() => {
    document.querySelector('#player').scrollTop = 99999;
  });
  const tall = await column();
  await tab.getByRole('button', { name: 'Fullscreen', exact: true }).click();
  await filled(700, 390);
  await leave();
  await layout();
  assert.deepEqual(await column(), tall, 'the column lost a tall player');
  await tab.evaluate(() => window.player.$set({ width: 320, height: 200 }));
  await tab.setViewportSize({ width: 390, height: 700 });
  // Zoom on the page around it neither crops the player nor bares the page.
  for (const zoom of ['1.25', '0.8']) {
    await tab.evaluate((zoom) => {
      document.querySelector('#player').style.zoom = zoom;
    }, zoom);
    await tab.getByRole('button', { name: 'Fullscreen', exact: true }).click();
    for (const [width, height] of [
      [390, 700],
      [700, 390],
    ]) {
      await tab.setViewportSize({ width, height });
      await layout();
      assert.deepEqual(
        await tab.evaluate(() => {
          const at = (x, y) => document.elementFromPoint(x, y);
          return [
            Boolean(at(5, 5)?.closest('.rr-player')),
            Boolean(
              at(innerWidth - 5, innerHeight - 5)?.closest('.rr-controller'),
            ),
            Boolean(at(5, innerHeight - 5)?.closest('.rr-controller')),
          ];
        }),
        [true, true, true],
        `zoom ${zoom} at ${width}`,
      );
    }
    await leave();
    await tab.setViewportSize({ width: 390, height: 700 });
  }
  await tab.evaluate(() => {
    document.querySelector('#player').style.zoom = '';
  });
  // The scrolling column can be around the slot the player is in, and a form
  // whose input hides its scrollTop.
  await tab.evaluate(() => {
    const host = document.querySelector('#player');
    host.style.cssText = '';
    // Parsed inside the other form, a form tag is dropped. Scripts can also use
    // an element made in another window.
    const form = document
      .querySelector('iframe[name="head"]')
      .contentDocument.createElement('form');
    form.style.cssText = 'height:80dvh;overflow:auto';
    form.innerHTML =
      '<input type="hidden" name="scrollTop"><div style="height:900px"></div><slot></slot>';
    // In a panel that scrolls as well.
    const panel = document.createElement('div');
    panel.style.cssText = 'height:100dvh;overflow:auto';
    panel.innerHTML = '<div style="height:900px"></div>';
    panel.append(form);
    host.attachShadow({ mode: 'open' }).append(panel);
    form.scrollTo(0, 99999);
    panel.scrollTo(0, 99999);
  });
  const slotted = () =>
    tab.evaluate(() => {
      const panel = document.querySelector('#player').shadowRoot.firstChild;
      return [panel, panel.lastChild].map((element) =>
        Reflect.get(Element.prototype, 'scrollTop', element),
      );
    });
  await layout();
  const inSlot = await slotted();
  await enter();
  await tab.setViewportSize({ width: 390, height: 900 });
  await filled(390, 900);
  const during = await slotted();
  assert.ok(
    during[0] < inSlot[0] && during[1] < inSlot[1],
    'the slotted columns did not move',
  );
  await tab.setViewportSize({ width: 390, height: 700 });
  await filled(390, 700);
  await leave();
  await layout();
  assert.deepEqual(await slotted(), inSlot, 'a slotted column lost its place');
  // A button to leave that would not work is never shown.
  assert.deepEqual(
    await tab.evaluate(() => {
      const root = document.querySelector('.rr-player');
      const host = document.querySelector('#player');
      const column = host.shadowRoot.firstChild;
      const fills = () => {
        window.player.toggleFullscreen();
        return root.matches(':popover-open');
      };
      column.inert = true;
      const inert = fills();
      column.inert = false;
      const fieldset = document.createElement('fieldset');
      fieldset.disabled = true;
      host.before(fieldset);
      fieldset.append(host);
      const disabled = fills();
      fieldset.replaceWith(host);
      return { inert, disabled };
    }),
    { inert: false, disabled: false },
    'a player that takes no taps filled the window',
  );
  // Taps that are off around the player are on again while it fills the window.
  await tab.evaluate(() => {
    document.querySelector('#player').style.pointerEvents = 'none';
    window.player.toggleFullscreen();
  });
  await filled(390, 700);
  await leave();
  await tab.evaluate(() => {
    document.querySelector('#player').style.pointerEvents = '';
  });
  // The player can also be inside the shadow root itself, with its styles.
  assert.deepEqual(
    await tab.evaluate(async () => {
      const root = document.querySelector('.rr-player');
      const mount = root.parentElement;
      const styles = document.querySelector('link').cloneNode();
      const loaded = new Promise((resolve) => (styles.onload = resolve));
      const inside = document.querySelector('#player').shadowRoot.firstChild;
      inside.append(styles, root);
      await loaded;
      window.player.toggleFullscreen();
      const { x, y, width, height } = root.getBoundingClientRect();
      window.player.toggleFullscreen();
      mount.append(root);
      styles.remove();
      return [x, y, width, height];
    }),
    [0, 0, 390, 700],
    'a player in a shadow root does not fill the window',
  );
  // Moving only the player takes nothing of the page with it.
  await enter();
  await tab.evaluate(() => {
    const root = document.querySelector('.rr-player');
    window.mount = root.parentElement;
    const aside = document.body.appendChild(document.createElement('aside'));
    aside.append(root, document.createElement('b'));
  });
  await tab.waitForFunction(
    (page) => getComputedStyle(document.documentElement).overflowY === page,
    embedded.page,
    { timeout: 2000 },
  );
  assert.deepEqual(
    await tab.evaluate(() => {
      const aside = document.querySelector('aside');
      const left = [
        document.querySelectorAll('.rr-player').length,
        aside.querySelectorAll('b').length,
      ];
      window.mount.append(document.querySelector('.rr-player'));
      aside.remove();
      return left;
    }),
    [1, 1],
    'moving only the player',
  );
  // A host can show the player in a popover of its own.
  assert.deepEqual(
    await tab.evaluate(() => {
      const root =
        document.querySelector('.rr-player') ??
        document
          .querySelector('#player')
          .shadowRoot.querySelector('.rr-player');
      root.popover = 'auto';
      root.showPopover();
      window.player.toggleFullscreen();
      const { width } = root.getBoundingClientRect();
      const kept = root.popover === 'auto' && root.matches(':popover-open');
      root.hidePopover();
      root.removeAttribute('popover');
      return kept && width < innerWidth;
    }),
    true,
    'a popover of the host did not stay as it was',
  );
  await enter();
  const errors = [];
  tab.on('pageerror', (error) => errors.push(error.message));
  await tab.evaluate(async () => {
    window.player.$destroy();
    for (let frame = 0; frame < 3; frame += 1)
      await new Promise(requestAnimationFrame);
  });
  assert.deepEqual(errors, [], 'the destroyed player still reacted');
  assert.deepEqual(
    await tab.evaluate(() => [
      document.querySelectorAll('.rr-player').length,
      getComputedStyle(document.documentElement).overflowY,
    ]),
    [0, embedded.page],
    'destroying the player left something behind',
  );
  await context.close();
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
  await check('/download', 'download', 3);
  await check('/narrow', 'more', 2, 1);
}

// The toolbar shows one popup at a time. Moving the pointer to the next control
// swaps a popup the pointer opened, and leaves one opened on purpose alone.
async function onePopup(browser) {
  const tab = await open(browser, '/all');
  await assertOnePopup(tab, ['speed', 'time', 'settings', 'download']);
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
    // The speed panel comes before the More button in the page, download after.
    ['/narrow', 'speed', '.rr-option'],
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
  const tab = await open(context, '/wide');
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
