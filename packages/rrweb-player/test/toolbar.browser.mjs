// Run against the built package: happy-dom applies neither the player's
// stylesheet nor color-mix(), so theme tokens and layout need a real browser.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium, firefox, webkit } from 'playwright';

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
      await speedPresets(browser);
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

// However many presets the host passes, they share one row of equal widths.
async function speedPresets(browser) {
  const tab = await open(browser, '/dashboard');
  await tab
    .locator('.rr-toolbar__control[aria-label="Playback speed"]')
    .click();
  const boxes = await tab
    .locator('.rr-speed-presets button')
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const { top, width } = button.getBoundingClientRect();
        return { text: button.textContent.trim(), top, width };
      }),
    );
  assert.deepEqual(
    boxes.map(({ text }) => text.split(/\s/)[0]),
    ['0.25×', '1×', '2×', '4×', '8×'],
  );
  assert.ok(
    boxes.every(({ top }) => Math.abs(top - boxes[0].top) < 1),
    `presets wrap: ${JSON.stringify(boxes)}`,
  );
  assert.ok(
    boxes.every(({ width }) => Math.abs(width - boxes[0].width) < 1),
    `presets differ in width: ${JSON.stringify(boxes)}`,
  );
  await tab.close();
}
