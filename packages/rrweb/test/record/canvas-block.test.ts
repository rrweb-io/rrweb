import * as path from 'path';
import type * as puppeteer from 'puppeteer';
import { vi } from 'vitest';
import type { recordOptions } from '../../src/types';
import {
  type listenerHandler,
  type eventWithTime,
  EventType,
  IncrementalSource,
  type canvasMutationCommand,
} from '@rrweb/types';
import { launchPuppeteer, waitForRAF } from '../utils';

interface IWindow extends Window {
  rrweb: {
    record: ((
      options: recordOptions<eventWithTime>,
    ) => listenerHandler | undefined) & {
      mirror: { getId(n: Node): number };
    };
  };
  emit: (e: eventWithTime) => undefined;
}

describe('record canvas with blocked elements', function () {
  vi.setConfig({ testTimeout: 100_000 });

  let browser: puppeteer.Browser;
  let page: puppeteer.Page;
  let events: eventWithTime[];

  beforeAll(async () => {
    browser = await launchPuppeteer();
  });

  beforeEach(async () => {
    page = await browser.newPage();
    await page.goto('about:blank');
    await page.setContent(`
      <!DOCTYPE html>
      <html>
        <body>
          <canvas id="open"></canvas>
          <canvas id="by-class" class="rr-block"></canvas>
          <canvas id="by-selector"></canvas>
        </body>
      </html>
    `);
    await page.addScriptTag({
      path: path.resolve(__dirname, '../../dist/rrweb.umd.cjs'),
    });
    events = [];
    await page.exposeFunction('emit', (e: eventWithTime) => {
      events.push(e);
    });
    await page.evaluate(() => {
      const { record } = (window as unknown as IWindow).rrweb;
      record({
        recordCanvas: true,
        blockSelector: '#by-selector',
        emit: (window as unknown as IWindow).emit,
      });
    });
  });

  afterEach(async () => {
    await page.close();
  });

  afterAll(async () => {
    await browser.close();
  });

  const canvasIds = () =>
    page.evaluate(() => {
      const { mirror } = (window as unknown as IWindow).rrweb.record;
      const ids: Record<string, number> = {};
      document.querySelectorAll('canvas').forEach((canvas) => {
        ids[canvas.id] = mirror.getId(canvas);
      });
      return ids;
    });

  const commandsFor = (id: number) =>
    events.flatMap((e) =>
      e.type === EventType.IncrementalSnapshot &&
      e.data.source === IncrementalSource.CanvasMutation &&
      e.data.id === id
        ? 'commands' in e.data
          ? e.data.commands
          : [e.data as canvasMutationCommand]
        : [],
    );

  const waitForFlush = async () => {
    await page.waitForTimeout(50);
    await waitForRAF(page);
  };

  it('does not record 2d property setters on blocked canvases', async () => {
    await page.evaluate(() => {
      document.querySelectorAll('canvas').forEach((canvas) => {
        const ctx = canvas.getContext('2d')!;
        ctx.fillStyle = '#123456';
        ctx.font = '12px secret-font';
        ctx.fillText('secret text', 0, 10);
      });
    });
    await waitForFlush();

    const ids = await canvasIds();
    for (const id of Object.values(ids)) {
      expect(id).toBeGreaterThan(0);
    }

    const open = commandsFor(ids['open']);
    expect(open).toContainEqual(
      expect.objectContaining({
        property: 'fillStyle',
        args: ['#123456'],
        setter: true,
      }),
    );
    expect(open).toContainEqual(
      expect.objectContaining({ property: 'fillText' }),
    );

    expect(commandsFor(ids['by-class'])).toEqual([]);
    expect(commandsFor(ids['by-selector'])).toEqual([]);
  });

  it('does not record webgl property setters on blocked canvases', async () => {
    const hasSetter = await page.evaluate(
      () =>
        !!Object.getOwnPropertyDescriptor(
          WebGLRenderingContext.prototype,
          'drawingBufferColorSpace',
        )?.set,
    );
    expect(hasSetter).toBe(true);

    await page.evaluate(() => {
      document.querySelectorAll('canvas').forEach((canvas) => {
        const gl = canvas.getContext('webgl')!;
        gl.drawingBufferColorSpace = 'display-p3';
        gl.clear(gl.COLOR_BUFFER_BIT);
      });
    });
    await waitForFlush();

    const ids = await canvasIds();

    const open = commandsFor(ids['open']);
    expect(open).toContainEqual(
      expect.objectContaining({
        property: 'drawingBufferColorSpace',
        args: ['display-p3'],
        setter: true,
      }),
    );
    expect(open).toContainEqual(expect.objectContaining({ property: 'clear' }));

    expect(commandsFor(ids['by-class'])).toEqual([]);
    expect(commandsFor(ids['by-selector'])).toEqual([]);
  });
});
