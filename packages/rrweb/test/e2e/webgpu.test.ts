import * as fs from 'fs';
import * as path from 'path';
import {
  startServer,
  launchPuppeteer,
  getServerURL,
  replaceLast,
  ISuite,
  fakeGoto,
} from '../utils';
import { EventType, IncrementalSource } from '@rrweb/types';

// Each scenario runs in the page and draws red, then green. `recorded(color)` resolves once
// a frame with that color has been recorded.
const scenarios: Record<
  string,
  { configureBeforeRecording?: boolean; run: string }
> = {
  'a continuous render loop': {
    run: `
      let color = 'red';
      const loop = () => { draw(color); requestAnimationFrame(loop); };
      requestAnimationFrame(loop);
      await recorded('red');
      color = 'green';
    `,
  },
  'a context configured before recording, render loop started afterwards': {
    configureBeforeRecording: true,
    run: `
      let color = 'red';
      const loop = () => { draw(color); requestAnimationFrame(loop); };
      requestAnimationFrame(loop);
      await recorded('red');
      color = 'green';
    `,
  },
  'a single draw per change, from an animation frame': {
    run: `
      requestAnimationFrame(() => draw('red'));
      await recorded('red');
      requestAnimationFrame(() => draw('green'));
    `,
  },
  'a single draw per change, from a task': {
    run: `
      setTimeout(() => draw('red'));
      await recorded('red');
      setTimeout(() => draw('green'));
    `,
  },
  'a single draw per change, from a ResizeObserver': {
    run: `
      const canvas = document.getElementById('myCanvas');
      let color = 'red';
      new ResizeObserver(() => draw(color)).observe(canvas);
      await recorded('red');
      color = 'green';
      canvas.style.width = '80px';
    `,
  },
  'a draw that is submitted after awaiting a promise': {
    run: `
      requestAnimationFrame(() => draw('red', Promise.resolve()));
      await recorded('red');
      requestAnimationFrame(() => draw('green', Promise.resolve()));
    `,
  },
  'a last draw that follows sooner than the sampling interval': {
    run: `
      requestAnimationFrame(() => draw('red'));
      await recorded('red');
      // the first of these is due right away, the last one is not
      for (let i = 0; i < 6; i++) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        draw(i < 5 ? 'red' : 'green');
      }
    `,
  },
};

describe('e2e webgpu', () => {
  let code: ISuite['code'];
  let page: ISuite['page'];
  let browser: ISuite['browser'];
  let server: ISuite['server'];
  let serverURL: ISuite['serverURL'];

  beforeAll(async () => {
    server = await startServer();
    serverURL = getServerURL(server);
    browser = await launchPuppeteer({
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--enable-unsafe-webgpu',
      ],
    });

    const bundlePath = path.resolve(__dirname, '../../dist/rrweb.umd.cjs');
    code = fs.readFileSync(bundlePath, 'utf8');
  });

  afterEach(async () => {
    await page.close();
  });

  afterAll(async () => {
    await server.close();
    await browser.close();
  });

  for (const [name, { configureBeforeRecording, run }] of Object.entries(
    scenarios,
  )) {
    it(`records ${name} with canvas FPS sampling`, async (context) => {
      page = await browser.newPage();
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await fakeGoto(page, `${serverURL}/html/canvas-webgpu.html`);
      const html = fs.readFileSync(
        path.resolve(__dirname, '../html/canvas-webgpu.html'),
        'utf8',
      );
      await page.setContent(
        replaceLast(html, '</body>', `<script>${code}</script></body>`),
      );

      if (!(await page.evaluate('setupWebGPU()'))) {
        // No WebGPU adapter on this machine (e.g. a CI runner without a GPU).
        context.skip();
        return;
      }

      const result = await page.evaluate(`(async () => {
        // the distinct colors of successive recorded frames
        const frames = [];
        const waiting = [];
        const originalGetCurrentTexture = GPUCanvasContext.prototype.getCurrentTexture;

        const onFrame = async ({ commands }) => {
          const { data, type } = commands[1].args[0].args[0];
          const response = await fetch('data:' + type + ';base64,' + data[0].base64);
          const bitmap = await createImageBitmap(await response.blob());
          const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
          ctx.drawImage(bitmap, 0, 0);
          const [r, g, b, a] = ctx.getImageData(20, 10, 1, 1).data;
          const color =
            { '255,0,0,255': 'red', '0,255,0,255': 'green' }[[r, g, b, a]] ??
            [r, g, b, a].join();
          if (frames[frames.length - 1] !== color) frames.push(color);
          waiting.forEach((check) => check());
        };
        const recorded = (color) =>
          new Promise((resolve) => {
            const timeout = setTimeout(resolve, 8000);
            waiting.push(() => {
              if (!frames.includes(color)) return;
              clearTimeout(timeout);
              resolve();
            });
          });

        if (${Boolean(configureBeforeRecording)}) configureCanvas();
        const stop = rrweb.record({
          emit: (event) => {
            if (
              event.type === ${EventType.IncrementalSnapshot} &&
              event.data.source === ${IncrementalSource.CanvasMutation}
            )
              onFrame(event.data);
          },
          recordCanvas: true,
          sampling: { canvas: 5 },
          dataURLOptions: { type: 'image/png' },
        });
        // the recorder's animation callback runs ahead of any the page registers from now on
        if (${!configureBeforeRecording}) configureCanvas();

        ${run}
        await recorded('green');
        stop();
        return {
          frames,
          restored:
            GPUCanvasContext.prototype.getCurrentTexture === originalGetCurrentTexture,
        };
      })()`);

      expect(result).toEqual({ frames: ['red', 'green'], restored: true });
      expect(pageErrors).toEqual([]);
    }, 25_000);
  }
});
