import * as path from 'path';
import {
  EventType,
  IncrementalSource,
  type eventWithTime,
  type inputData,
  type attributeMutation,
} from '@rrweb/types';
import { launchPuppeteer, type ISuite } from '../utils';

type TestWindow = Window &
  typeof globalThis & {
    rrweb: typeof import('../../src');
    events: eventWithTime[];
  };

describe('changing a single select to a multiple select', () => {
  let browser: ISuite['browser'];
  let page: ISuite['page'];
  const bundle = path.resolve(__dirname, '../../dist/rrweb.umd.cjs');

  beforeAll(async () => {
    browser = await launchPuppeteer();
  });

  beforeEach(async () => {
    page = await browser.newPage();
    await page.setContent(`<select>
      <option value="a">A</option>
      <optgroup label="Group">
        <option value="b">B</option>
        <option value="c">C</option>
      </optgroup>
    </select>`);
    await page.addScriptTag({ path: bundle });
    await page.evaluate(() => {
      const win = window as TestWindow;
      win.events = [];
      win.rrweb.record({ emit: (event) => win.events.push(event) });
      // Start virtual DOM replay before the single-select input during a seek.
      document.querySelector('select')!.setAttribute('aria-label', 'Choices');
    });
    await page.select('select', 'b');
  });

  afterEach(async () => {
    await page.close();
  });

  afterAll(async () => {
    await browser.close();
  });

  it('records the multiple attribute before the grouped option input', async () => {
    const { events, selectId, optionId } = await page.evaluate(async () => {
      const { events, rrweb } = window as TestWindow;
      const select = document.querySelector('select')!;
      select.multiple = true;
      select.options[2].selected = true;
      await new Promise((resolve) => setTimeout(resolve, 0));
      return {
        events,
        selectId: rrweb.record.mirror.getId(select),
        optionId: rrweb.record.mirror.getId(select.options[2]),
      };
    });
    const changes = events.flatMap<attributeMutation | inputData>((event) => {
      if (event.type !== EventType.IncrementalSnapshot) return [];
      const data = event.data;
      if (data.source === IncrementalSource.Mutation) {
        return data.attributes.filter(
          ({ attributes }) => 'multiple' in attributes,
        );
      }
      if (data.source === IncrementalSource.Input) return [data];
      return [];
    });
    expect(changes).toMatchObject([
      { id: selectId, text: 'b' },
      { id: selectId, attributes: { multiple: '' } },
      { id: optionId, isChecked: true },
    ]);
  });

  it.each(['select', 'option'])(
    'replays changes from the %s after enabling multiple',
    async (source) => {
      await page.evaluate((source) => {
        const select = document.querySelector('select')!;
        select.setAttribute('multiple', '');
        if (source === 'option') select.options[2].selected = true;
      }, source);
      if (source === 'select') await page.select('select', 'b', 'c');
      const events = await page.evaluate(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        return (window as TestWindow).events;
      });
      // Replay in a fresh document so the recorder and its DOM are gone.
      await page.goto('about:blank');
      await page.addScriptTag({ path: bundle });
      const result = await page.evaluate(async (events) => {
        const { Replayer, ReplayerEvents, EventType, IncrementalSource } = (
          window as TestWindow
        ).rrweb;
        const transition = events.findIndex(
          (event) =>
            event.type === EventType.IncrementalSnapshot &&
            event.data.source === IncrementalSource.Mutation &&
            event.data.attributes.some(
              ({ attributes }) => 'multiple' in attributes,
            ),
        );
        events.forEach((event, i) => (event.timestamp = 1000 + 20 * i));
        const replayer = new Replayer(events);
        const state = () => {
          const select =
            replayer.iframe.contentDocument!.querySelector('select')!;
          return {
            multiple: select.multiple,
            values: Array.from(select.selectedOptions, (o) => o.value),
          };
        };
        await new Promise<void>((resolve) => {
          replayer.on(ReplayerEvents.Finish, () => resolve());
          replayer.play();
        });
        const playback = state();
        replayer.pause(0);
        replayer.pause(replayer.getMetaData().totalTime + 1);
        const seek = state();
        replayer.pause(transition * 20 - 1);
        return { playback, seek, before: state() };
      }, events);
      const expected = { multiple: true, values: ['b', 'c'] };
      expect(result.playback).toEqual(expected);
      expect(result.seek).toEqual(expected);
      expect(result.before).toEqual({ multiple: false, values: ['b'] });
    },
  );
});
