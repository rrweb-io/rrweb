import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright';
import { EventType, IncrementalSource, MouseInteractions } from '@rrweb/types';

const root = resolve(
  process.argv[2] ?? dirname(fileURLToPath(new URL('.', import.meta.url))),
);
const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
const entries = {
  toolbar: 'toolbar',
  activityGraph: 'activity-graph',
  markers: 'markers',
  zoom: 'zoom',
};
const supported = Object.keys(entries).filter(
  (key) => pkg.exports['./' + entries[key]],
);
const require = createRequire(resolve(root, 'package.json'));
for (const name of ['', ...supported.map((key) => '/' + entries[key])]) {
  const request = 'rrweb-player' + name;
  const esm = await import(
    pathToFileURL(resolve(root, pkg.exports['.' + name].import.default))
  );
  assert.deepEqual(
    Object.keys(esm).sort(),
    Object.keys(require(request)).sort(),
    request,
  );
}
const combinations = supported.reduce(
  (sets, key) => sets.concat(sets.map((set) => [...set, key])),
  [[]],
);
const configs = combinations.flatMap((flags) => [
  { flags, download: false },
  ...(supported.includes('toolbar') ? [{ flags, download: true }] : []),
]);

const html = (available) => `<!doctype html>
<link rel="stylesheet" href="/style.css">
<div id="player"></div><div id="second"></div>
<script type="module">
import Player from '/rrweb-player-core.js';
${available
  .map((key) => `import * as ${key} from '/${entries[key]}.js';`)
  .join('\n')}
const imports = { ${available.join(', ')} };
const modules = Object.fromEntries(Object.entries(imports).map(([key, mod]) => [key, mod[key]]));
const start = 1700000000000;
const events = [
  { type: ${
    EventType.Meta
  }, timestamp: start, data: { href: 'https://example.com', width: 800, height: 400 } },
  { type: ${EventType.IncrementalSnapshot}, timestamp: start+1000, data: {
    source: ${IncrementalSource.MouseInteraction}, type: ${
  MouseInteractions.Click
}, id: 1, x: 10, y: 10,
  } },
  { type: ${
    EventType.Annotation
  }, timestamp: start+2000, data: { type: 'timelineMarker', text: 'Recorded note' } },
  { type: ${
    EventType.Annotation
  }, timestamp: start+3000, data: { type: 'caption', text: 'Recorded caption' } },
  { type: ${
    EventType.Custom
  }, timestamp: start+10000, data: { tag: 'end', payload: {} } },
];
window.mount = ({ features = {}, showController = true, installed = modules, target = '#player', legacy = false } = {}) => {
  const props = { events: events.map(event => ({ ...event })), autoPlay: false, clickToPlay: true, showController, features };
  const instance = new Player({
    target: document.querySelector(target), modules: installed,
    ...(legacy ? { data: props } : { props }),
  });
  instance.goto(0, false);
  return instance;
};
window.update = (features) => player.$set({ features });
window.featuresFor = ({ flags, download, overview = false }) => ({
  toolbar: flags.includes('toolbar'),
  download,
  zoom: flags.includes('zoom') ? {} : undefined,
  timeline: {
    activityGraph: flags.includes('activityGraph') && (overview && imports.activityGraph?.createActivityOverview
      ? { overview: imports.activityGraph.createActivityOverview(events) }
      : true),
    markers: flags.includes('markers') ? { items: [] } : undefined,
    seekPreview: true,
    compressInactive: true,
  },
});
</script>`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/') {
    const features = url.searchParams.getAll('module');
    res.setHeader('content-type', 'text/html');
    return res.end(html(features));
  }
  const asset = /^\/([\w.-]+\.(?:js|css))$/.exec(url.pathname)?.[1];
  if (!asset) return res.writeHead(404).end();
  try {
    const data = await readFile(resolve(root, 'dist', asset));
    res.setHeader(
      'content-type',
      asset.endsWith('.js') ? 'text/javascript' : 'text/css',
    );
    res.end(data);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const engines = { chromium, firefox, webkit };

try {
  for (const name of process.env.ENGINES?.split(',') ?? Object.keys(engines)) {
    const browser = await engines[name].launch({ headless: true });
    try {
      for (const available of combinations) await verify(browser, available);
      console.log(
        `${name}: ${combinations.length} install combinations × ${configs.length} configurations`,
      );
    } finally {
      await browser.close();
    }
  }
} finally {
  await new Promise((resolve) => server.close(resolve));
}

async function verify(browser, available) {
  const page = await browser.newPage({
    viewport: { width: 1366, height: 900 },
  });
  const errors = [];
  const scripts = new Set();
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.origin === origin && request.resourceType() === 'script')
      scripts.add(url.pathname);
  });
  try {
    const url = new URL(origin);
    for (const key of available) url.searchParams.append('module', key);
    await page.goto(url.href);
    await page.waitForFunction(() => !!window.mount);
    const replay = page.locator('#player');
    const toolbar = replay.locator('.rr-toolbar');
    const graph = replay.locator('.rr-activity');
    const note = replay.getByRole('button', { name: /Recorded note/ });
    const slider = replay.getByRole('slider', { name: 'Playback position' });

    for (const config of configs) {
      const required = config.download
        ? [...config.flags, 'toolbar']
        : config.flags;
      const missing = required.filter((key) => !available.includes(key));
      const context = `installed=${available.join(
        ',',
      )} requested=${config.flags.join(',')} download=${config.download}`;
      const startupError = await page.evaluate((config) => {
        try {
          window.player = mount({ features: featuresFor(config) });
          window.player.$destroy();
          window.player = undefined;
          return null;
        } catch (error) {
          return error.message;
        }
      }, config);
      if (missing.length) {
        assert.ok(
          missing.some((name) =>
            startupError?.includes('rrweb-player/' + entries[name]),
          ),
          context,
        );
        assert.equal(await replay.locator('.rr-player').count(), 0, context);
      } else {
        assert.equal(startupError, null, context);
      }

      await page.evaluate((flags) => {
        window.player = mount({
          legacy: true,
          features: featuresFor({ flags, download: flags.includes('toolbar') }),
        });
      }, available);
      await slider.waitFor();
      const updateError = await page.evaluate((config) => {
        try {
          player.$set({ width: 750, features: featuresFor(config) });
          return null;
        } catch (error) {
          return error.message;
        }
      }, config);
      if (missing.length) {
        assert.ok(
          missing.some((name) =>
            updateError?.includes('rrweb-player/' + entries[name]),
          ),
          context,
        );
        assert.equal(
          await toolbar.count(),
          Number(available.includes('toolbar')),
          context,
        );
        assert.equal(
          await graph.count(),
          Number(available.includes('activityGraph')),
          context,
        );
        assert.equal(
          await replay.locator('.rr-player').evaluate((el) => el.style.width),
          '1024px',
          context,
        );
      } else {
        assert.equal(updateError, null, context);
        assert.equal(
          await toolbar.count(),
          Number(config.flags.includes('toolbar')),
          context,
        );
        assert.equal(
          await graph.count(),
          Number(config.flags.includes('activityGraph')),
          context,
        );
        assert.equal(
          await replay
            .getByRole('button', { name: 'Download', exact: true })
            .count(),
          Number(config.download && config.flags.includes('toolbar')),
          context,
        );
        if (config.flags.includes('zoom')) {
          await page.evaluate(() => player.setZoom(2));
          await page.waitForFunction(
            () =>
              document.querySelector('#player .replayer-wrapper').style
                .scale === '2',
          );
          await page.evaluate(() => player.fit());
          await page.waitForFunction(
            () =>
              document.querySelector('#player .replayer-wrapper').style
                .scale === '',
          );
          await page.evaluate(() => player.setZoom(2));
          await page.waitForFunction(
            () =>
              document.querySelector('#player .replayer-wrapper').style
                .scale === '2',
          );
          await page.evaluate(
            (config) =>
              update(
                featuresFor({
                  ...config,
                  flags: config.flags.filter((flag) => flag !== 'zoom'),
                }),
              ),
            config,
          );
          await page.waitForFunction(
            () =>
              document.querySelector('#player .replayer-wrapper').style
                .scale === '',
          );
          assert.equal(
            await graph.count(),
            Number(config.flags.includes('activityGraph')),
            context,
          );
        }
      }

      await note.waitFor();
      await note.click();
      assert.equal(
        await page.evaluate(() => player.getReplayer().getCurrentTime()),
        2000,
        context,
      );
      await page.evaluate(() => player.goto(3500, false));
      await replay.getByText('Recorded caption', { exact: true }).waitFor();
      if (!missing.length) {
        await page.evaluate(() => update({}));
        assert.equal(await toolbar.count(), 0, context);
        assert.equal(await graph.count(), 0, context);
        assert.equal(await note.count(), 1, context);
        await page.evaluate(
          (config) => update(featuresFor({ ...config, overview: true })),
          config,
        );
        assert.equal(
          await toolbar.count(),
          Number(config.flags.includes('toolbar')),
          context,
        );
        assert.equal(
          await graph.count(),
          Number(config.flags.includes('activityGraph')),
          context,
        );
      }
      await page.evaluate(() => {
        player.$destroy();
        window.player = undefined;
      });
    }

    if (available.includes('toolbar')) {
      await page.evaluate((flags) => {
        const features = featuresFor({ flags, download: true });
        if (flags.includes('markers'))
          features.timeline.markers = {
            items: [
              {
                id: 'chapter',
                kind: 'chapter',
                text: 'Start',
                timeOffset: 0,
                endOffset: 6000,
              },
            ],
            kinds: { chapter: { label: 'Chapters', display: 'chapter' } },
          };
        window.player = mount({ features });
      }, available);
      await toolbar.waitFor();
      const controller = replay.locator('.rr-controller');
      const height = () =>
        controller.evaluate((el) => el.getBoundingClientRect().height);
      const fullHeight = await height();
      const hidden = Object.fromEntries(
        [
          'play',
          'jump',
          'time',
          'speed',
          'settings',
          'activityGraph',
          'download',
          'fullscreen',
          'zoom',
        ].map((name) => [name, false]),
      );
      await page.evaluate((controls) => player.$set({ controls }), hidden);
      await toolbar.waitFor({ state: 'detached' });
      await slider.waitFor();
      assert.equal(fullHeight - (await height()), 44);
      assert.equal(
        await graph.count(),
        Number(available.includes('activityGraph')),
      );
      assert.equal(
        await replay
          .getByRole('button', {
            name: /Activity graph|Timeline activity|Chapters/,
          })
          .count(),
        0,
      );
      await page.evaluate((controls) => player.$set({ controls }), {
        ...hidden,
        play: true,
      });
      await toolbar
        .getByRole('button', { name: 'Play', exact: true })
        .waitFor();
      assert.equal(await height(), fullHeight);
      await page.evaluate(() => player.$destroy());
    }

    const hasTracks = await page.evaluate((flags) => {
      window.player = mount();
      if (!flags.includes('markers')) return false;
      window.created = [];
      const features = featuresFor({ flags });
      features.timeline.selectionTracks = [
        {
          id: 'errors',
          label: 'Errors',
          items: [{ id: 'error', text: 'Checkout failed', timeOffset: 5500 }],
        },
        {
          id: 'notes',
          label: 'Notes',
          onCreate: (selection) => created.push(selection),
        },
      ];
      update(features);
      player.setTimelineMarkers([
        { id: 'external', text: 'Host marker', timeOffset: 7000 },
      ]);
      return true;
    }, available);
    if (hasTracks) {
      assert.deepEqual(
        await replay.locator('.rr-timeline__selection-label').allTextContents(),
        ['Errors', 'Notes'],
      );
      await replay.getByRole('button', { name: /Checkout failed/ }).click();
      assert.equal(
        await page.evaluate(() => player.getReplayer().getCurrentTime()),
        5500,
      );
      await replay.getByRole('button', { name: /Host marker/ }).click();
      assert.equal(
        await page.evaluate(() => player.getReplayer().getCurrentTime()),
        7000,
      );
      const notes = replay.locator(
        '[data-rr-selection-track="notes"] .rr-timeline-markers__rows-content',
      );
      await notes.click({ position: { x: 120, y: 7 } });
      assert.equal(await page.evaluate(() => created.length), 1);
      const scrubber = await slider.boundingBox();
      const lane = await notes.boundingBox();
      assert.ok(
        Math.abs(scrubber.x - lane.x) < 1 &&
          Math.abs(scrubber.width - lane.width) < 1,
      );
    }
    await page.evaluate(() => player.$destroy());

    await page.evaluate((flags) => {
      window.player = mount({
        features: featuresFor({ flags }),
        showController: false,
      });
      window.other = mount({ installed: {}, target: '#second' });
    }, available);
    assert.equal(await toolbar.count(), 0);
    assert.equal(await graph.count(), 0);
    assert.equal(await slider.count(), 0);
    await page.evaluate(() => player.goto(3500, false));
    await replay.getByText('Recorded caption', { exact: true }).waitFor();
    if (available.includes('zoom')) {
      await page.evaluate(() => player.setZoom(2));
      await page.waitForFunction(
        () =>
          document.querySelector('#player .replayer-wrapper').style.scale ===
          '2',
      );
    }
    for (const name of available) {
      const error = await page.evaluate((flag) => {
        try {
          other.$set({ features: featuresFor({ flags: [flag] }) });
          return null;
        } catch (error) {
          return error.message;
        }
      }, name);
      assert.ok(error?.includes('rrweb-player/' + entries[name]));
    }
    await page
      .locator('#second')
      .getByRole('button', { name: /Recorded note/ })
      .waitFor();
    await page.evaluate(() => {
      player.$destroy();
      other.$destroy();
    });
    for (const name of supported) {
      assert.equal(
        scripts.has('/' + entries[name] + '.js'),
        available.includes(name),
      );
    }
    const sources = await Promise.all(
      [...scripts].map(
        async (file) =>
          JSON.parse(
            await readFile(
              resolve(root, 'dist', file.slice(1) + '.map'),
              'utf8',
            ),
          ).sources,
      ),
    );
    const implementation = {
      toolbar: 'PlayerToolbar.svelte',
      activityGraph: 'TimelineActivity.svelte',
      markers: 'TimelineMarkers.svelte',
      zoom: 'cursor-camera.ts',
    };
    for (const name of supported) {
      assert.equal(
        sources
          .flat()
          .some((source) => source.endsWith('/' + implementation[name])),
        available.includes(name),
        `${name} implementation with ${
          available.join(', ') || 'no modules'
        } installed`,
      );
    }
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}
