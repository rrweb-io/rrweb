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

describe('multiple select recording and replay', () => {
  let browser: ISuite['browser'];
  let page: ISuite['page'];
  const bundle = path.resolve(__dirname, '../../dist/rrweb.umd.cjs');

  beforeAll(async () => {
    browser = await launchPuppeteer();
  });

  beforeEach(async () => {
    page = await browser.newPage();
    await page.addScriptTag({ path: bundle });
  });

  async function start(html: string, { mask = false, shadow = false } = {}) {
    await page.evaluate(
      ({ html, mask, shadow }) => {
        const win = window as TestWindow;
        const root = shadow
          ? document.body
              .appendChild(document.createElement('div'))
              .attachShadow({ mode: 'open' })
          : document.body;
        root.innerHTML = html;
        win.events = [];
        win.rrweb.record({
          emit: (event) => win.events.push(event),
          maskInputOptions: { select: mask },
        });
        // Start virtual DOM replay before the first input during a seek.
        root.querySelector('select')!.setAttribute('aria-label', 'Choices');
      },
      { html, mask, shadow },
    );
  }

  afterEach(async () => {
    await page.close();
  });

  afterAll(async () => {
    await browser.close();
  });

  it.each([true, false])(
    'preserves sibling selections when a grouped option becomes selected=%s',
    async (selected) => {
      await start(`<select multiple>
      <optgroup label="First"><option selected>A</option><option ${
        selected ? '' : 'selected'
      }>B</option></optgroup>
      <optgroup label="Second"><option selected>C</option></optgroup>
    </select>`);
      const id = await page.evaluate((selected) => {
        const option = document.querySelector('select')!.options[1];
        option.selected = selected;
        return (window as TestWindow).rrweb.record.mirror.getId(option);
      }, selected);
      const result = await replay();
      expect(result.inputs).toEqual([[id, selected, '']]);
      expect(result.playback.values).toEqual(
        selected ? ['A', 'B', 'C'] : ['A', 'C'],
      );
      expect(result.seek).toEqual(result.playback);
    },
  );

  it('distinguishes duplicate values and deduplicates input and change', async () => {
    await start(`<select multiple>
      <optgroup label="Group"><option selected value="same">A</option></optgroup>
      <option value="same">B</option>
    </select>`);
    const [a, b] = await page.evaluate(async () => {
      const select = document.querySelector('select')!;
      const [first, second] = Array.from(select.options);
      second.selected = true;
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      first.selected = false;
      return [first, second].map((option) =>
        (window as TestWindow).rrweb.record.mirror.getId(option),
      );
    });
    const result = await replay('label');
    expect(result.inputs).toEqual([
      [a, true, ''],
      [b, true, ''],
      [a, false, ''],
    ]);
    expect(result.playback.values).toEqual(['B']);
    expect(result.seek).toEqual(result.playback);
    expect(result.before.values).toEqual(['A', 'B']);
  });

  it('omits masked option inputs even when multiple is removed', async () => {
    await start(
      '<select multiple><option>A</option><option>B</option></select>',
      { mask: true },
    );
    await page.select('select', 'A', 'B');
    await setMultiple(false);
    expect((await replay()).inputs).toEqual([]);
  });

  describe('shadow DOM', () => {
    const html = `<select multiple>
      <option selected>A</option>
      <optgroup label="Group"><option>B</option><option>C</option></optgroup>
    </select>`;

    it('records keyboard selection across the shadow boundary', async () => {
      await start(html, { shadow: true });
      await page.focus('pierce/select');
      await page.keyboard.press('Home');
      await page.keyboard.down('Shift');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.up('Shift');
      const result = await replay();
      expect(result.playback).toEqual({ multiple: true, values: ['A', 'B'] });
      expect(result.seek).toEqual(result.playback);
    });

    it.each([false, true])(
      'captures grouped option changes and removal of multiple (masked: %s)',
      async (mask) => {
        await start(html, { shadow: true, mask });
        const id = await page.evaluate(async () => {
          const select = document
            .querySelector('div')!
            .shadowRoot!.querySelector('select')!;
          const option = select.options[2];
          option.selected = true;
          await new Promise((resolve) => setTimeout(resolve, 0));
          select.multiple = false;
          return (window as TestWindow).rrweb.record.mirror.getId(option);
        });
        const result = await replay();
        if (mask) {
          expect(result.inputs).toEqual([]);
          return;
        }
        expect(result.inputs).toContainEqual([id, true, '']);
        expect(result.inputs).toContainEqual([id, false, '']);
        expect(result.before).toEqual({ multiple: true, values: ['A', 'C'] });
        expect(result.playback).toEqual({ multiple: false, values: ['A'] });
        expect(result.seek).toEqual(result.playback);
      },
    );
  });

  it.each([false, true])(
    'preserves silent deselection when multiple is removed and restored in one turn (shadow: %s)',
    async (shadow) => {
      await start(
        `<select multiple>
          <optgroup label="Group">
            <option selected value="same">A</option>
            <option selected value="same">B</option>
          </optgroup>
          <option selected>C</option>
        </select>`,
        { shadow },
      );
      const expected = await page.evaluate(() => {
        const root = document.body.firstElementChild?.shadowRoot ?? document;
        const select = root.querySelector('select')!;
        select.removeAttribute('multiple');
        select.setAttribute('multiple', '');
        return Array.from(select.selectedOptions, (o) => o.label);
      });
      expect(expected).toHaveLength(1);
      const result = await replay('label');
      expect(result.playback).toEqual({ multiple: true, values: expected });
      expect(result.seek).toEqual(result.playback);
    },
  );

  it('captures the browser fallback when an empty multiple select is toggled twice', async () => {
    await start(
      '<select multiple><option disabled>A</option><option>B</option></select>',
    );
    const values = await page.evaluate(() => {
      const select = document.querySelector('select')!;
      select.multiple = false;
      select.multiple = true;
      return Array.from(select.selectedOptions, (option) => option.value);
    });
    const result = await replay();
    expect(result.playback).toEqual({ multiple: true, values });
    expect(result.seek).toEqual(result.playback);
  });

  it('does not expose masked choices during rapid mode changes', async () => {
    await start(
      '<select multiple><option selected>A</option><option selected>B</option></select>',
      { mask: true },
    );
    await page.evaluate(() => {
      const select = document.querySelector('select')!;
      select.multiple = false;
      select.multiple = true;
      select.options[1].selected = true;
      select.multiple = false;
      select.multiple = true;
    });
    expect((await replay()).inputs).toEqual([]);
  });

  describe('switching modes', () => {
    beforeEach(async () => {
      await start(`<select>
        <option value="a">A</option>
        <optgroup label="Group">
          <option value="b">B</option>
          <option value="c">C</option>
        </optgroup>
      </select>`);
      await page.select('select', 'b');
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

    it.each(['input', 'change', 'option change', 'insert'])(
      'keeps the previous selection when enabling multiple and triggering %s synchronously',
      async (action) => {
        await page.evaluate((action) => {
          const select = document.querySelector('select')!;
          select.multiple = true;
          if (action === 'insert') {
            select.add(new Option('D', 'd', false, true));
          } else {
            select.options[2].selected = true;
            if (action === 'option change') {
              select.options[2].dispatchEvent(
                new Event('change', { bubbles: true }),
              );
            } else {
              select.dispatchEvent(new Event(action, { bubbles: true }));
            }
          }
        }, action);
        const result = await replay();
        const expected = {
          multiple: true,
          values: ['b', action === 'insert' ? 'd' : 'c'],
        };
        expect(result.playback).toEqual(expected);
        expect(result.seek).toEqual(expected);
      },
    );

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

    it('survives repeated mode changes and seeks through every cycle', async () => {
      const expected = await page.evaluate(async () => {
        const { rrweb } = window as TestWindow;
        const select = document.querySelector('select')!;
        const states = [];
        for (const index of [2, 0, 1, 0, 2]) {
          select.multiple = true;
          select.options[index].selected = true;
          await new Promise((resolve) => setTimeout(resolve, 0));
          select.multiple = false;
          select.multiple = true;
          await Promise.resolve();
          states.push(Array.from(select.selectedOptions, (o) => o.value));
          rrweb.addCustomEvent('checkpoint', {});
        }
        return states;
      });
      const result = await replay();
      expect(result.checkpoints).toEqual(expected);
      expect(result.playback.values).toEqual(expected[expected.length - 1]);
      expect(result.seek).toEqual(result.playback);
    });

    it('records a previous option again after a single-select edit', async () => {
      await setMultiple(true);
      await page.select('select', 'a', 'c');
      await setMultiple(false);
      await page.select('select', 'b');
      await setMultiple(true);
      await page.select('select', 'a', 'b');
      const result = await replay();
      expect(result.playback.values).toEqual(['a', 'b']);
      expect(result.seek).toEqual(result.playback);
    });
  });

  async function setMultiple(multiple: boolean) {
    await page.evaluate((multiple) => {
      document.querySelector('select')!.multiple = multiple;
    }, multiple);
  }

  async function replay(field: 'value' | 'label' = 'value') {
    const events = await page.evaluate(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      return (window as TestWindow).events;
    });
    // Replay in a fresh document so the recorder and its DOM are gone.
    await page.goto('about:blank');
    await page.addScriptTag({ path: bundle });
    return page.evaluate(
      async (events, field) => {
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
        const inputs = events.flatMap(({ type, data }) =>
          type === EventType.IncrementalSnapshot &&
          data.source === IncrementalSource.Input
            ? [[data.id, data.isChecked, data.text]]
            : [],
        );
        const replayer = new Replayer(events);
        const state = () => {
          const doc = replayer.iframe.contentDocument!;
          const root = doc.body.firstElementChild?.shadowRoot ?? doc;
          const select = root.querySelector('select')!;
          return {
            multiple: select.multiple,
            values: Array.from(select.selectedOptions, (o) => o[field]),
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
        replayer.pause(
          (transition < 0 ? events.length - 1 : transition) * 20 - 1,
        );
        const before = state();
        const checkpoints = [];
        for (let i = events.length - 1; i >= 0; i--) {
          if (events[i].type !== EventType.Custom) continue;
          replayer.pause(i * 20 + 1);
          checkpoints.unshift(state().values);
        }
        return { playback, seek, before, seekFlushes, inputs, checkpoints };
      },
      events,
      field,
    );
  }
});
