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

describe('switching between single and multiple selection', () => {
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
      const result = await replay();
      const expected = { multiple: true, values: ['b', 'c'] };
      expect(result.playback).toEqual(expected);
      expect(result.seek).toEqual(expected);
      expect(result.before).toEqual({ multiple: false, values: ['b'] });
    },
  );

  it.each([false, true])(
    'replays disabling multiple (restore previous value: %s)',
    async (restore) => {
      await setMultiple(true);
      await page.select('select', 'a', 'c');
      await setMultiple(false);
      if (restore) await page.select('select', 'b');
      const values = await page.evaluate(() =>
        Array.from(
          document.querySelector('select')!.selectedOptions,
          (option) => option.value,
        ),
      );
      expect(values).toHaveLength(1);
      const result = await replay();
      expect(result.before).toEqual({ multiple: true, values: ['a', 'c'] });
      expect(result.playback).toEqual({ multiple: false, values });
      expect(result.seek).toEqual({ multiple: false, values });
    },
  );

  it('keeps the collapsed selection when multiple is restored without input', async () => {
    await setMultiple(true);
    await page.select('select', 'a', 'c');
    await setMultiple(false);
    await setMultiple(true);
    const values = await page.evaluate(() =>
      Array.from(
        document.querySelector('select')!.selectedOptions,
        (option) => option.value,
      ),
    );
    expect(values).toHaveLength(1);
    const result = await replay();
    expect(result.before).toEqual({ multiple: false, values });
    expect(result.playback).toEqual({ multiple: true, values });
    expect(result.seek).toEqual(result.playback);
  });

  it('records an option again after switching back to multiple', async () => {
    await setMultiple(true);
    await page.select('select', 'a', 'c');
    await setMultiple(false);
    await setMultiple(true);
    await page.select('select', 'a', 'c');
    const result = await replay();
    expect(result.seekFlushes).toBe(1);
    const expected = { multiple: true, values: ['a', 'c'] };
    expect(result.playback).toEqual(expected);
    expect(result.seek).toEqual(expected);
  });

  async function setMultiple(multiple: boolean) {
    await page.evaluate((multiple) => {
      document.querySelector('select')!.multiple = multiple;
    }, multiple);
  }

  async function replay() {
    const events = await page.evaluate(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      return (window as TestWindow).events;
    });
    // Replay in a fresh document so the recorder and its DOM are gone.
    await page.goto('about:blank');
    await page.addScriptTag({ path: bundle });
    return page.evaluate(async (events) => {
      const { Replayer, ReplayerEvents, EventType, IncrementalSource } = (
        window as TestWindow
      ).rrweb;
      let transition = -1;
      events.forEach((event, i) => {
        event.timestamp = 1000 + 20 * i;
        if (
          event.type === EventType.IncrementalSnapshot &&
          event.data.source === IncrementalSource.Mutation &&
          event.data.attributes.some(
            ({ attributes }) => 'multiple' in attributes,
          )
        ) {
          transition = i;
        }
      });
      if (transition < 0) throw new Error('Missing multiple mutation');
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
      let flushes = 0;
      replayer.on(ReplayerEvents.Flush, () => flushes++);
      replayer.pause(replayer.getMetaData().totalTime + 1);
      const seekFlushes = flushes;
      const seek = state();
      replayer.pause(transition * 20 - 1);
      return { playback, seek, before: state(), seekFlushes };
    }, events);
  }
});
