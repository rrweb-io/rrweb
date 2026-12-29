/**
 * WebKit (Safari engine) test for monkey-patched MutationObserver.
 *
 * When a framework hijacks MutationObserver before rrweb loads, the recorder
 * must fall back to an iframe to obtain the real native constructor.
 * This test verifies that DOM mutations are still captured as IncrementalSnapshot
 * events (source: MutationData) in WebKit under these conditions.
 *
 * Run with:  yarn test:webkit  (in packages/rrweb)
 *
 * Requires the playwright WebKit browser to be installed:
 *   npx playwright install webkit
 */
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import * as url from 'url';
import { chromium, webkit, Browser } from 'playwright';
const browserType = process.env.BROWSER === 'webkit' ? webkit : chromium;
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { EventType, IncrementalSource, eventWithTime } from '@rrweb/types';
import { getServerURL, startServer, waitForRAF } from '../utils';

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));

describe('WebKit: monkey-patched MutationObserver', () => {
  vi.setConfig({ testTimeout: 30_000 });

  let server: http.Server;
  let serverURL: string;
  let browser: Browser;
  let code: string;

  beforeAll(async () => {
    server = await startServer();
    serverURL = getServerURL(server);
    browser = await browserType.launch();
    code = fs.readFileSync(
      path.resolve(__dirname, '../../dist/rrweb.umd.cjs'),
      'utf-8',
    );
  });

  afterAll(async () => {
    await browser.close();
    await server.close();
  });

  it.each(['Node', 'Element', 'ShadowRoot'] as const)(
    'removes the %s iframe while keeping its prototype usable',
    async (key) => {
      const page = await browser.newPage();
      try {
        await page.addScriptTag({
          path: path.resolve(__dirname, '../../../utils/dist/utils.umd.cjs'),
        });
        const result = await page.evaluate((key) => {
          const { rrwebUtils: utils } = window as unknown as Window & {
            rrwebUtils: typeof import('../../../utils/src');
          };
          // Patching a tested API forces the clean-realm path.
          const patched = () => {
            throw new Error('Patched API must not be used');
          };
          if (key === 'Node') Node.prototype.contains = patched;
          else
            Object.defineProperty(
              window[key].prototype,
              key === 'Element' ? 'shadowRoot' : 'host',
              { configurable: true, get: patched },
            );
          const host = document.createElement('div');
          const child = document.createElement('span');
          host.appendChild(child);
          const root = host.attachShadow({ mode: 'open' });
          document.body.appendChild(host);

          const prototype = utils.getUntaintedPrototype(key);
          const usable =
            key === 'Node'
              ? utils.contains(host, child)
              : key === 'Element'
              ? utils.shadowRoot(host) === root
              : utils.host(root) === host;
          return {
            recovered: prototype !== globalThis[key].prototype,
            usable,
            iframes: document.querySelectorAll('iframe').length,
          };
        }, key);
        expect(result).toEqual({ recovered: true, usable: true, iframes: 0 });
      } finally {
        await page.close();
      }
    },
  );

  it.each(['parentNode', 'removeChild'] as const)(
    'removes the iframe when %s is patched',
    async (patchedApi) => {
      const page = await browser.newPage();
      try {
        await page.addScriptTag({
          path: path.resolve(__dirname, '../../../utils/dist/utils.umd.cjs'),
        });
        const result = await page.evaluate((patchedApi) => {
          const { rrwebUtils: utils } = window as unknown as Window & {
            rrwebUtils: typeof import('../../../utils/src');
          };
          if (patchedApi === 'parentNode')
            Object.defineProperty(Node.prototype, 'parentNode', {
              configurable: true,
              get: () => null,
            });
          else {
            Node.prototype.contains = () => false;
            Node.prototype.removeChild = () => {
              throw new Error('Patched removeChild');
            };
          }
          return {
            recovered: utils.getUntaintedPrototype('Node') !== Node.prototype,
            iframes: document.querySelectorAll('iframe').length,
          };
        }, patchedApi);
        expect(result).toEqual({ recovered: true, iframes: 0 });
      } finally {
        await page.close();
      }
    },
  );

  // WebKit keeps the target's name in a bound function's source, so this
  // replacement has exactly the same source as the native Proxy.
  it('recovers from a bound replacement of a function named Proxy', async () => {
    const page = await browser.newPage();
    try {
      await page.evaluate(() => {
        window.Proxy = function Proxy() {
          throw new Error('Bound replacement invoked');
        }.bind(null) as unknown as ProxyConstructor;
      });
      // The rrweb bundle creates a Proxy while loading.
      await page.addScriptTag({
        path: path.resolve(__dirname, '../../dist/rrweb.umd.cjs'),
      });
      await page.addScriptTag({
        path: path.resolve(__dirname, '../../../utils/dist/utils.umd.cjs'),
      });
      const result = await page.evaluate(() => {
        const { rrweb, rrwebUtils: utils } = window as unknown as Window & {
          rrweb?: typeof import('../../src');
          rrwebUtils: typeof import('../../../utils/src');
        };
        const ProxyCtor = utils.getUntaintedProxy();
        return {
          loaded: typeof rrweb?.record,
          recovered: ProxyCtor !== window.Proxy,
          iframes: document.querySelectorAll('iframe').length,
        };
      });
      expect(result).toEqual({
        loaded: 'function',
        recovered: true,
        iframes: 0,
      });
    } finally {
      await page.close();
    }
  });

  it('should record DOM mutations when MutationObserver is monkey-patched', async () => {
    const page = await browser.newPage();
    page.on('console', (msg) => console.log('[webkit]', msg.text()));
    page.on('pageerror', (err) => {
      throw new Error(`Uncaught page error: ${err.message}`);
    });

    await page.goto(`${serverURL}/html/monkey-patched-mutation.html`, {
      waitUntil: 'load',
    });
    await waitForRAF(page);

    // Verify MutationObserver is actually patched in this engine.
    const patchActive = await page.evaluate(`
      (() => {
        try { new MutationObserver(() => {}); return false; }
        catch(e) { return e.message.includes('hijacked'); }
      })()
    `);
    expect(patchActive).toBe(true);

    // Store events in window so they can be retrieved synchronously via evaluate.
    await page.evaluate(`
      ${code};
      window.__rrwebEvents = [];
      window.__rrwebStop = rrweb.record({ emit: (e) => window.__rrwebEvents.push(e) });
      console.log('[rrweb] record started, stop fn:', typeof window.__rrwebStop);
    `);
    await waitForRAF(page);

    // Trigger a DOM mutation.
    await page.evaluate(`
      const li = document.createElement('li');
      li.textContent = 'b';
      document.getElementById('list').appendChild(li);
      console.log('[rrweb] mutation triggered, events so far:', window.__rrwebEvents.length);
    `);

    await waitForRAF(page);
    await waitForRAF(page);
    await waitForRAF(page);

    const events = (await page.evaluate(
      `JSON.parse(JSON.stringify(window.__rrwebEvents))`,
    )) as eventWithTime[];
    console.log(
      '[test] total events:',
      events.length,
      events.map((e: eventWithTime) => e.type),
    );

    const mutationEvents = events.filter(
      (e) =>
        e.type === EventType.IncrementalSnapshot &&
        (e.data as { source: number }).source === IncrementalSource.Mutation,
    );

    expect(mutationEvents.length).toBeGreaterThan(0);

    await page.close();
  });
});
