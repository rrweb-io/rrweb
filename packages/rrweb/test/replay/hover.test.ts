import * as fs from 'fs';
import * as path from 'path';
import { vi } from 'vitest';
import { launchPuppeteer, waitForRAF } from '../utils';
import { toMatchImageSnapshot } from 'jest-image-snapshot';
import type * as puppeteer from 'puppeteer';
import { IncrementalSource, MouseInteractions } from '@rrweb/types';
import type { eventWithTime } from '@rrweb/types';
import events from '../events/hover';

interface ISuite {
  code: string;
  styles: string;
  browser: puppeteer.Browser;
  page: puppeteer.Page;
}

expect.extend({ toMatchImageSnapshot });

describe('replayer', function () {
  vi.setConfig({ testTimeout: 20_000, hookTimeout: 30_000 });

  let code: ISuite['code'];
  let styles: ISuite['styles'];
  let browser: ISuite['browser'];
  let page: ISuite['page'];

  beforeAll(async () => {
    browser = await launchPuppeteer();

    const bundlePath = path.resolve(__dirname, '../../dist/rrweb.umd.cjs');
    const stylePath = path.resolve(
      __dirname,
      '../../src/replay/styles/style.css',
    );
    code = fs.readFileSync(bundlePath, 'utf8');
    styles = fs.readFileSync(stylePath, 'utf8');
  });

  beforeEach(async () => {
    page = await browser.newPage();
    await page.goto('about:blank');
    await page.addStyleTag({
      content: styles,
    });
    await page.evaluate(code);
    await page.evaluate(`let events = ${JSON.stringify(events)}`);

    page.on('console', (msg) => console.log('PAGE LOG:', msg.text()));
  });

  afterEach(async () => {
    await page.close();
  });

  afterAll(async () => {
    await browser.close();
  });

  describe('hover', () => {
    it('should trigger hover on mouseDown', async () => {
      await page.evaluate(`
      const { Replayer } = rrweb;
      const replayer = new Replayer(events);
      replayer.pause(110); // mouseDown event is at 100
    `);

      await waitForRAF(page);
      await waitForRAF(page);

      const image = await page.screenshot();
      expect(image).toMatchImageSnapshot({
        failureThreshold: 40,
      });
    });
  });

  describe('fast-forwarding over DOM changes', () => {
    // Ids from ../events/hover: a <div> directly inside <body>.
    const existingId = 16;
    const bodyId = 14;
    const addedId = 20;

    const snapshotEvents = events.slice(0, 2);
    const mutation = (
      timestamp: number,
      change: { add?: number; remove?: number },
    ): eventWithTime => ({
      type: 3,
      data: {
        source: IncrementalSource.Mutation,
        texts: [],
        attributes: [],
        removes: change.remove ? [{ parentId: bodyId, id: change.remove }] : [],
        adds: change.add
          ? [
              {
                parentId: bodyId,
                nextId: null,
                node: {
                  type: 2,
                  tagName: 'div',
                  attributes: {},
                  childNodes: [],
                  id: change.add,
                },
              },
            ]
          : [],
      },
      timestamp,
    });
    const interaction = (
      timestamp: number,
      type: MouseInteractions,
      id: number,
    ): eventWithTime => ({
      type: 3,
      data: {
        source: IncrementalSource.MouseInteraction,
        type,
        id,
        x: 30,
        y: 30,
      },
      timestamp,
    });

    /**
     * Seeks to each offset in turn, or plays to the end when there are none,
     * and reports the resulting pointer state.
     */
    const replay = (incrementalEvents: eventWithTime[], seekTo: number[]) =>
      page.evaluate(
        async (events, seekTo) => {
          const { Replayer } = (window as any).rrweb;
          const replayer = new Replayer(events);
          const mirror = replayer.getMirror();
          const doc = replayer.iframe.contentDocument;

          const emitted: { id: number; isRealNode: boolean }[] = [];
          replayer.on(
            'mouse-interaction',
            ({ target }: { target: Node | null }) =>
              emitted.push({
                id: mirror.getId(target),
                isRealNode:
                  target instanceof replayer.iframe.contentWindow.Node,
              }),
          );
          const mouseDowns: number[] = [];
          const listen = () =>
            doc.addEventListener(
              'mousedown',
              (e: Event) => mouseDowns.push(mirror.getId(e.target)),
              true,
            );
          // Rebuilding a snapshot reopens the document, which drops its listeners
          listen();
          replayer.on('fullsnapshot-rebuilded', listen);

          if (seekTo.length) {
            seekTo.forEach((offset) => replayer.pause(offset));
          } else {
            await new Promise((resolve) => {
              replayer.on('finish', resolve);
              replayer.play();
            });
          }

          return {
            hovered: Array.from(doc.querySelectorAll('div.\\:hover')).map(
              (el) => mirror.getId(el),
            ),
            touchActive: replayer.wrapper
              .querySelector('.replayer-mouse')
              .classList.contains('touch-active'),
            emitted,
            mouseDowns,
          };
        },
        [...snapshotEvents, ...incrementalEvents] as any,
        seekTo,
      );

    for (const type of [
      MouseInteractions.MouseDown,
      MouseInteractions.MouseUp,
      MouseInteractions.Click,
      MouseInteractions.TouchStart,
      MouseInteractions.TouchEnd,
    ]) {
      it(`hovers an element added during the seek on ${MouseInteractions[type]}, like normal playback`, async () => {
        const recording = [
          interaction(50, MouseInteractions.Click, existingId),
          mutation(100, { add: addedId }),
          interaction(110, type, addedId),
        ];
        const played = await replay(recording, []);
        expect(played.hovered).toEqual([addedId]);

        const seeked = await replay(recording, [120]);
        expect(seeked.hovered).toEqual(played.hovered);
        expect(seeked.touchActive).toBe(played.touchActive);
      });
    }

    it('moves the hover off an element that was hovered before the seek', async () => {
      const { hovered } = await replay(
        [
          interaction(50, MouseInteractions.Click, existingId),
          mutation(100, { add: addedId }),
          interaction(110, MouseInteractions.Click, addedId),
        ],
        [60, 120],
      );
      expect(hovered).toEqual([addedId]);
    });

    it('ends a touch on an element added during the seek', async () => {
      for (const end of [
        MouseInteractions.TouchEnd,
        MouseInteractions.TouchCancel,
      ]) {
        const { touchActive } = await replay(
          [
            interaction(50, MouseInteractions.TouchStart, existingId),
            mutation(100, { add: addedId }),
            interaction(110, end, addedId),
          ],
          [60, 120],
        );
        expect(touchActive).toBe(false);
      }
    });

    it('dispatches mousedown on the real node of an added element', async () => {
      const { mouseDowns } = await replay(
        [
          mutation(100, { add: addedId }),
          interaction(110, MouseInteractions.MouseDown, addedId),
        ],
        [120],
      );
      expect(mouseDowns).toEqual([addedId]);
    });

    it('does not dispatch mousedown when the mouse was released on an added element', async () => {
      const { mouseDowns } = await replay(
        [
          interaction(50, MouseInteractions.MouseDown, existingId),
          mutation(100, { add: addedId }),
          interaction(110, MouseInteractions.MouseUp, addedId),
        ],
        [120],
      );
      expect(mouseDowns).toEqual([]);
    });

    it('copes with an added element that is removed again', async () => {
      const { hovered, mouseDowns } = await replay(
        [
          mutation(100, { add: addedId }),
          interaction(110, MouseInteractions.MouseDown, addedId),
          mutation(120, { remove: addedId }),
        ],
        [130],
      );
      expect(hovered).toEqual([]);
      expect(mouseDowns).toEqual([]);
    });

    it('ignores the position of an interaction with an already removed element, like normal playback', async () => {
      const recording = [
        mutation(20, { add: addedId }),
        interaction(50, MouseInteractions.Click, existingId),
        mutation(100, { remove: addedId }),
        interaction(110, MouseInteractions.Click, addedId),
      ];
      const played = await replay(recording, []);
      expect(played.hovered).toEqual([existingId]);

      // The first seek puts the element in the real page
      const seeked = await replay(recording, [30, 120]);
      expect(seeked.hovered).toEqual(played.hovered);
    });

    it('only hands real nodes to mouse-interaction listeners', async () => {
      const { emitted } = await replay(
        [
          mutation(100, { add: addedId }),
          interaction(110, MouseInteractions.Click, existingId),
          interaction(120, MouseInteractions.Click, addedId),
        ],
        [130],
      );
      expect(emitted).toEqual([{ id: existingId, isRealNode: true }]);
    });
  });
});
