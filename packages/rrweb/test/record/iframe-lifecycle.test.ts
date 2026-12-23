import * as fs from 'fs';
import * as path from 'path';
import type * as puppeteer from 'puppeteer';
import { vi } from 'vitest';
import type { recordOptions } from '../../src/types';
import {
  EventType,
  IncrementalSource,
  type eventWithTime,
  type listenerHandler,
} from '@rrweb/types';
import { launchPuppeteer, waitForRAF } from '../utils';

interface ISuite {
  code: string;
  browser: puppeteer.Browser;
  page: puppeteer.Page;
  events: eventWithTime[];
}

interface IWindow extends Window {
  rrweb: {
    record: ((
      options: recordOptions<eventWithTime>,
    ) => listenerHandler | undefined) & {
      takeFullSnapshot: (isCheckout?: boolean) => void;
    };
  };
  emit: (e: eventWithTime) => undefined;
  iframeDocument: Document;
}

describe('same-origin iframe observers', function (this: ISuite) {
  vi.setConfig({ testTimeout: 100_000 });

  const ctx = {} as ISuite;

  beforeAll(async () => {
    ctx.browser = await launchPuppeteer();
    const bundlePath = path.resolve(__dirname, '../../dist/rrweb.umd.cjs');
    ctx.code = fs.readFileSync(bundlePath, 'utf8');
  });

  beforeEach(async () => {
    ctx.page = await ctx.browser.newPage();
    await ctx.page.goto('about:blank');
    await ctx.page.setContent(`
      <!DOCTYPE html>
      <html>
        <body>
          <iframe src="about:blank#1" sandbox="allow-same-origin" srcdoc="<p>in iframe</p><p class='rr-mask'>secret</p>"></iframe>
        </body>
      </html>
    `);
    await ctx.page.evaluate(ctx.code);
    ctx.events = [];
    await ctx.page.exposeFunction('emit', (e: eventWithTime) => {
      if (e.type === EventType.DomContentLoaded || e.type === EventType.Load) {
        return;
      }
      ctx.events.push(e);
    });
    await ctx.page.evaluate(() => {
      const win = window as unknown as IWindow;
      win.iframeDocument = document.querySelector('iframe')!.contentDocument!;
      win.rrweb.record({
        emit: win.emit,
        keepIframeSrcFn: (src) => src.startsWith('about:'),
      });
    });
    await waitForRAF(ctx.page);
  });

  afterEach(async () => {
    await ctx.page.close();
  });

  afterAll(async () => {
    await ctx.browser.close();
  });

  const attributeMutations = () =>
    ctx.events.filter(
      (e) =>
        e.type === EventType.IncrementalSnapshot &&
        e.data.source === IncrementalSource.Mutation &&
        e.data.attributes.length > 0,
    );

  const mutateIframeDocument = async () => {
    ctx.events = [];
    await ctx.page.evaluate(() => {
      const win = window as unknown as IWindow;
      win.iframeDocument.body.setAttribute('data-changed', 'true');
    });
    await waitForRAF(ctx.page);
  };

  it('records an iframe mutation once after repeated full snapshots', async () => {
    await ctx.page.evaluate(() => {
      const { record } = (window as unknown as IWindow).rrweb;
      record.takeFullSnapshot(true);
      record.takeFullSnapshot(true);
      record.takeFullSnapshot(true);
    });
    await waitForRAF(ctx.page);

    await mutateIframeDocument();

    expect(attributeMutations()).toHaveLength(1);
  });

  it('stops observing the document of a removed iframe', async () => {
    await ctx.page.evaluate(() => {
      document.querySelector('iframe')!.remove();
    });
    await waitForRAF(ctx.page);

    await mutateIframeDocument();

    expect(attributeMutations()).toHaveLength(0);
  });

  it('stops observing the previous document when an iframe navigates', async () => {
    await ctx.page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const iframe = document.querySelector('iframe')!;
          iframe.addEventListener('load', () => resolve(), { once: true });
          iframe.srcdoc = '<p>navigated</p>';
        }),
    );
    await waitForRAF(ctx.page);

    await mutateIframeDocument();
    expect(attributeMutations()).toHaveLength(0);

    // The new document is observed instead.
    ctx.events = [];
    await ctx.page.evaluate(() => {
      document
        .querySelector('iframe')!
        .contentDocument!.body.setAttribute('data-changed', 'true');
    });
    await waitForRAF(ctx.page);
    expect(attributeMutations()).toHaveLength(1);
  });

  it('only records srcdoc and its src when it cannot see into the iframe', async () => {
    await ctx.page.evaluate(() => {
      const iframe = document.createElement('iframe');
      document.body.append(iframe);
      // we can still see into the empty page it has now, but not into srcdoc
      iframe.setAttribute('sandbox', '');
      iframe.srcdoc = 'sandboxed';
    });
    await waitForRAF(ctx.page);
    await ctx.page.evaluate(() =>
      Promise.all(
        Array.from(document.querySelectorAll('iframe'), (iframe) => {
          iframe.src = `about:blank#${iframe.sandbox}`;
          iframe.srcdoc += ' changed';
          return new Promise((resolve) => (iframe.onload = resolve));
        }),
      ),
    );
    await waitForRAF(ctx.page);
    await ctx.page.evaluate(() =>
      document.querySelectorAll('iframe').forEach((iframe) => {
        // keepIframeSrcFn should get the full url, which has a lowercase about:
        iframe.src = 'ABOUT:blank#used';
        iframe.removeAttribute('srcdoc');
      }),
    );
    await waitForRAF(ctx.page);
    await ctx.page.evaluate(() => {
      const iframe = document.querySelector('iframe')!;
      iframe.setAttribute('sandbox', '');
      iframe.srcdoc = 'now sandboxed';
    });
    await waitForRAF(ctx.page);

    const events = JSON.stringify(ctx.events);
    expect(events.match(/"srcdoc":(null|"[^"]*")/g)).toEqual([
      '"srcdoc":"sandboxed"',
      '"srcdoc":"sandboxed changed"',
      '"srcdoc":null',
      '"srcdoc":"now sandboxed"',
    ]);
    expect(events.match(/"src":"[^"]*"/g)).toEqual([
      '"src":"about:blank#"',
      // of the readable one, once its srcdoc is removed
      '"src":"about:blank#used"',
    ]);
    expect(events).not.toContain('secret');
    expect(events.match(/in iframe/g)).toHaveLength(2);
    expect(events).toContain('"textContent":" changed"');
  });
});
