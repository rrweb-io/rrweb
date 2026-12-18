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
    select: HTMLSelectElement;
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

  async function start(
    html: string,
    { mask = false, shadow = false, prime = true } = {},
  ) {
    await page.evaluate(
      ({ html, mask, shadow, prime }) => {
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
        win.select = root.querySelector('select')!;
        if (prime) win.select.setAttribute('aria-label', 'Choices');
      },
      { html, mask, shadow, prime },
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
        const option = (window as TestWindow).select.options[1];
        option.selected = selected;
        return (window as TestWindow).rrweb.record.mirror.getId(option);
      }, selected);
      const result = await replay();
      expect(result.inputs).toEqual([[id, selected, '']]);
      expect(result.playback.values).toEqual(
        selected ? ['A', 'B', 'C'] : ['A', 'C'],
      );
    },
  );

  it('distinguishes duplicate values and deduplicates input and change', async () => {
    await start(`<select multiple>
      <optgroup label="Group"><option selected value="same">A</option></optgroup>
      <option value="same">B</option>
    </select>`);
    const [a, b] = await page.evaluate(async () => {
      const { select } = window as TestWindow;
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
    });

    it.each([false, true])(
      'captures grouped option changes and removal of multiple (masked: %s)',
      async (mask) => {
        await start(html, { shadow: true, mask });
        const id = await page.evaluate(async () => {
          const { select } = window as TestWindow;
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
        const { select } = window as TestWindow;
        select.removeAttribute('multiple');
        select.setAttribute('multiple', '');
        return Array.from(select.selectedOptions, (o) => o.label);
      });
      expect(expected).toHaveLength(1);
      const result = await replay('label');
      expect(result.playback).toEqual({ multiple: true, values: expected });
    },
  );

  it('captures the browser fallback when an empty multiple select is toggled twice', async () => {
    await start(
      '<select multiple><option disabled>A</option><option>B</option></select>',
    );
    const values = await page.evaluate(() => {
      const { select } = window as TestWindow;
      select.multiple = false;
      select.multiple = true;
      return Array.from(select.selectedOptions, (option) => option.value);
    });
    const result = await replay();
    expect(result.playback).toEqual({ multiple: true, values });
  });

  it('does not expose masked choices during rapid mode changes', async () => {
    await start(
      '<select multiple><option selected>A</option><option selected>B</option></select>',
      { mask: true },
    );
    await page.evaluate(() => {
      const { select } = window as TestWindow;
      select.multiple = false;
      select.multiple = true;
      select.options[1].selected = true;
      select.multiple = false;
      select.multiple = true;
    });
    expect((await replay()).inputs).toEqual([]);
  });

  it.each(['direct', 'reselect', 'group'])(
    'forgets stale option inputs after a round trip through another select (%s)',
    async (action) => {
      await start(
        '<select multiple><option>C</option></select><select><option>D</option></select>',
      );
      await page.evaluate(async (action) => {
        const { select, rrweb } = window as TestWindow;
        const other = document.querySelectorAll('select')[1];
        const option = select.options[0];
        option.selected = true;
        await new Promise((resolve) => setTimeout(resolve, 0));
        other.add(option);
        await Promise.resolve();
        other.value = 'D';
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (action === 'group') {
          const group = document.createElement('optgroup');
          group.append(option);
          select.add(group);
        } else select.add(option);
        await Promise.resolve();
        rrweb.addCustomEvent('checkpoint', {});
        if (action === 'reselect') option.selected = true;
      }, action);
      const result = await replay();
      expect(result.checkpoints).toEqual([[]]);
      expect(result.playback.values).toEqual(
        action === 'reselect' ? ['C'] : [],
      );
    },
  );

  it.each([false, true])(
    'handles a transient inserted selection in shadow DOM (masked: %s)',
    async (mask) => {
      await start('<select><option>A</option></select>', {
        shadow: true,
        mask,
      });
      await page.evaluate(() => {
        const { select } = window as TestWindow;
        const option = new Option('B', 'b', false, true);
        select.add(option);
        select.multiple = true;
        option.selected = false;
        option.defaultSelected = true;
      });
      const result = await replay();
      if (mask) expect(result.inputs).toEqual([]);
      else expect(result.playback.values).toEqual([]);
    },
  );

  it('reconciles defaultSelected before another mode change', async () => {
    await start('<select multiple><option>A</option></select>');
    await page.evaluate(async () => {
      const { select, rrweb } = window as TestWindow;
      select.dispatchEvent(new Event('change'));
      select.options[0].defaultSelected = true;
      await Promise.resolve();
      rrweb.addCustomEvent('checkpoint', {});
      select.multiple = false;
      select.selectedIndex = -1;
      select.multiple = true;
    });
    const result = await replay();
    expect(result.checkpoints).toEqual([['A']]);
    expect(result.playback.values).toEqual([]);
  });

  it.each(['duplicate', 'rename'])(
    'reconciles a %s value after rapid toggles',
    async (scenario) => {
      await start(
        '<select><option value="a">A</option><option value="a">B</option></select>',
      );
      await page.evaluate(async (scenario) => {
        const { select } = window as TestWindow;
        select.selectedIndex = scenario === 'duplicate' ? 1 : 0;
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (scenario === 'rename') select.options[0].value = 'new';
        select.multiple = true;
        select.multiple = false;
        select.multiple = true;
      }, scenario);
      expect((await replay('label')).playback.values).toEqual([
        scenario === 'duplicate' ? 'B' : 'A',
      ]);
    },
  );

  it('ignores comments when resolving implicit option values during seek', async () => {
    await start(
      '<select><option>A</option><option>B<!-- -->C</option></select>',
    );
    await page.evaluate(async () => {
      const { select } = window as TestWindow;
      select.value = 'BC';
      await new Promise((resolve) => setTimeout(resolve, 0));
      select.multiple = true;
    });
    expect((await replay()).playback.values).toEqual(['BC']);
  });

  it('corrects a duplicate value after the first match is renamed', async () => {
    await start(
      '<select><option value="a">A</option><option value="a">B</option></select>',
    );
    await page.evaluate(async () => {
      const { select } = window as TestWindow;
      select.selectedIndex = 1;
      await new Promise((resolve) => setTimeout(resolve, 0));
      select.options[0].value = 'renamed';
      select.multiple = true;
    });
    expect((await replay('label')).playback.values).toEqual(['B']);
  });

  it('reselects a moved option after its new owner becomes multiple', async () => {
    await start(
      '<select><option>D</option><option>E</option></select><select multiple><option>X</option></select>',
    );
    await page.evaluate(async () => {
      const { select } = window as TestWindow;
      const option = document.querySelectorAll('select')[1].options[0];
      const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
      option.selected = true;
      await tick();
      select.add(option);
      await tick();
      select.value = 'E';
      await tick();
      select.multiple = true;
      await tick();
      option.selected = true;
    });
    expect((await replay()).playback.values).toEqual(['E', 'X']);
  });

  it('preserves explicit deselection when defaultSelected changes', async () => {
    await start('<select multiple><option>A</option></select>');
    await page.evaluate(async () => {
      const option = (window as TestWindow).select.options[0];
      option.selected = true;
      option.selected = false;
      await new Promise((resolve) => setTimeout(resolve, 0));
      option.defaultSelected = true;
    });
    expect((await replay()).playback.values).toEqual([]);
  });

  it('omits selected attribute mutations for masked selects', async () => {
    await start('<select multiple><option>A</option></select>', { mask: true });
    await page.evaluate(() => {
      (window as TestWindow).select.options[0].defaultSelected = true;
    });
    const result = await replay();
    expect(result.inputs).toEqual([]);
    expect(result.playback.values).toEqual([]);
  });

  it('skips option inputs before insertion into the recorded document', async () => {
    await start('<select multiple></select>');
    await page.evaluate(async () => {
      const detached = document.createElement('select');
      detached.multiple = true;
      detached.add(new Option('A'));
      detached.options[0].selected = true;
      await new Promise((resolve) => setTimeout(resolve, 0));
      (window as TestWindow).select.add(detached.options[0]);
    });
    const result = await replay();
    expect(result.inputs).toEqual([]);
    expect(result.playback.values).toEqual(['A']);
  });

  it.each([
    { property: 'selected', reattached: [], final: ['A'] },
    { property: 'value', reattached: ['B'], final: ['A', 'B'] },
    { property: 'before-mutation', reattached: ['B'], final: ['B'] },
    { property: 'defaultSelected', reattached: ['A'], final: [] },
  ])(
    'refreshes option state after a detached select changes via $property',
    async ({ property, reattached, final }) => {
      await start(
        '<select multiple><option>A</option><option>B</option></select>',
        { prime: property !== 'before-mutation' },
      );
      await page.evaluate(async (property) => {
        const { select } = window as TestWindow;
        const option = select.options[0];
        const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
        if (property === 'defaultSelected')
          select.dispatchEvent(new Event('change'));
        else option.selected = true;
        await tick();
        select.remove();
        await tick();
        if (property === 'value' || property === 'before-mutation')
          select.value = 'B';
        else if (property === 'defaultSelected') option.defaultSelected = true;
        else option.selected = false;
        await tick();
        document.body.append(select);
        await tick();
        (window as TestWindow).rrweb.addCustomEvent('checkpoint', {});
        if (property !== 'before-mutation')
          option.selected = property !== 'defaultSelected';
      }, property);
      const result = await replay();
      expect(result.checkpoints).toEqual([reattached]);
      expect(result.playback.values).toEqual(final);
    },
  );

  it.each(['move', 'mode change'])(
    'seeks forward across reattachment after a %s',
    async (action) => {
      await start(
        `<select ${
          action === 'move' ? 'multiple' : ''
        }><option>A</option><option>B</option></select>`,
      );
      await page.evaluate(async (action) => {
        const { select, rrweb } = window as TestWindow;
        const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
        const option = select.options[1];
        if (action === 'move') option.selected = true;
        else select.value = 'B';
        await tick();
        if (action === 'mode change') select.multiple = true;
        await tick();
        rrweb.addCustomEvent('checkpoint', {});
        if (action === 'move') document.body.append(select);
        await tick();
        select.remove();
        await tick();
        option.selected = false;
        await tick();
        document.body.append(select);
        await tick();
        rrweb.addCustomEvent('end', {});
      }, action);
      const result = await replay();
      expect(result.checkpoints[0]).toEqual(['B']);
      expect(result.playback.values).toEqual([]);
    },
  );

  it('avoids option inputs when moving an untouched select with its parent', async () => {
    await start(
      '<div><select multiple><option selected>A</option><option>B</option></select></div><section></section>',
    );
    await page.evaluate(() => {
      document
        .querySelector('section')!
        .append((window as TestWindow).select.parentElement!);
    });
    const result = await replay();
    expect(result.inputs).toEqual([]);
    expect(result.playback.values).toEqual(['A']);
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
      const [selectId, optionId] = await page.evaluate(() => {
        const { select, rrweb } = window as TestWindow;
        const option = select.options[2];
        select.multiple = true;
        option.selected = true;
        return [select, option].map((el) => rrweb.record.mirror.getId(el));
      });
      const { changes } = await replay();
      expect(changes).toMatchObject([
        { id: selectId, text: 'b' },
        { id: selectId, attributes: { multiple: '' } },
        { id: optionId, isChecked: true },
      ]);
    });

    it('reconciles a value transferred to a different option before enabling multiple', async () => {
      await page.evaluate(() => {
        const { select } = window as TestWindow;
        select.options[1].value = 'renamed';
        select.options[2].value = 'b';
        select.options[2].selected = true;
        select.multiple = true;
      });
      expect((await replay('label')).playback.values).toEqual(['C']);
    });

    it.each([
      { edit: 'rename', expected: ['B'] },
      { edit: 'insert', expected: ['B', 'D'] },
      { edit: 'group', expected: ['B', 'D'] },
      { edit: 'replace', expected: ['D', 'E'] },
    ])(
      'keeps later option changes during seek ($edit)',
      async ({ edit, expected }) => {
        await setMultiple(true);
        await page.evaluate((edit) => {
          const { select } = window as TestWindow;
          if (edit === 'rename') select.options[1].value = 'new';
          else if (edit === 'replace')
            select.innerHTML =
              '<option selected>D</option><option selected>E</option>';
          else {
            const option = new Option('D', 'd', true, true);
            if (edit === 'group') {
              const group = document.createElement('optgroup');
              group.append(option);
              select.add(group);
            } else select.add(option);
          }
        }, edit);
        expect((await replay('label')).playback.values).toEqual(expected);
      },
    );

    it('captures a single option write just before enabling multiple', async () => {
      await page.evaluate(() => {
        const { select } = window as TestWindow;
        select.options[2].selected = true;
        select.multiple = true;
      });
      expect((await replay()).playback.values).toEqual(['c']);
    });

    it('captures deselection of a newly added option across a mode change', async () => {
      await page.evaluate(() => {
        const { select } = window as TestWindow;
        const option = new Option('D', 'd', false, true);
        select.add(option);
        select.multiple = true;
        option.selected = false;
      });
      expect((await replay()).playback.values).toEqual([]);
    });

    it.each(['insert', 'remove'])(
      'keeps an empty selection on %s while enabling multiple',
      async (action) => {
        await page.evaluate(async (action) => {
          const { select } = window as TestWindow;
          select.selectedIndex = -1;
          await new Promise((resolve) => setTimeout(resolve, 0));
          select.multiple = true;
          if (action === 'insert') select.add(new Option('D', 'd'));
          else select.options[2].remove();
        }, action);
        expect((await replay()).playback.values).toEqual([]);
      },
    );

    it('ignores unrelated additions when enabling multiple', async () => {
      await page.evaluate(() => {
        (window as TestWindow).select.multiple = true;
        document.body.append(document.createElement('div'));
      });
      const { inputs } = await replay();
      expect(inputs).toHaveLength(1); // Only the initial single-select input.
    });

    it.each(['input', 'change', 'option change', 'insert', 'select', 'option'])(
      'preserves the initial selection when enabling multiple with %s',
      async (action) => {
        await page.evaluate((action) => {
          const { select } = window as TestWindow;
          select.setAttribute('multiple', '');
          if (action === 'insert')
            return select.add(new Option('D', 'd', false, true));
          if (action === 'select') return;
          const option = select.options[2];
          option.selected = true;
          if (action === 'option') return;
          const target = action === 'option change' ? option : select;
          target.dispatchEvent(
            new Event(action === 'input' ? 'input' : 'change', {
              bubbles: true,
            }),
          );
        }, action);
        if (action === 'select') await page.select('select', 'b', 'c');
        const result = await replay();
        expect(result.playback).toEqual({
          multiple: true,
          values: ['b', action === 'insert' ? 'd' : 'c'],
        });
        expect(result.before).toEqual({ multiple: false, values: ['b'] });
      },
    );

    async function collapse() {
      await setMultiple(true);
      await page.select('select', 'a', 'c');
      await setMultiple(false);
      return page.evaluate(() => (window as TestWindow).select.value);
    }

    it.each([false, true])(
      'disables multiple and restores the previous value: %s',
      async (restore) => {
        const survivor = await collapse();
        if (restore) await page.select('select', 'b');
        const { before, playback } = await replay();
        expect(before).toEqual({ multiple: true, values: ['a', 'c'] });
        expect(playback).toEqual({
          multiple: false,
          values: [restore ? 'b' : survivor],
        });
      },
    );

    it('keeps the collapsed selection when multiple is restored without input', async () => {
      const survivor = await collapse();
      await setMultiple(true);
      const { before, playback } = await replay();
      expect(before).toEqual({ multiple: false, values: [survivor] });
      expect(playback).toEqual({ multiple: true, values: [survivor] });
    });

    it.each([false, true])(
      'reselects options after a single-select edit: %s',
      async (edit) => {
        await collapse();
        if (edit) await page.select('select', 'b');
        await setMultiple(true);
        const values = edit ? ['a', 'b'] : ['a', 'c'];
        await page.select('select', ...values);
        expect((await replay()).playback).toEqual({ multiple: true, values });
      },
    );

    it('survives repeated mode changes and seeks through every cycle', async () => {
      const expected = await page.evaluate(async () => {
        const { rrweb, select } = window as TestWindow;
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
    });
  });

  async function setMultiple(multiple: boolean) {
    await page.evaluate((multiple) => {
      (window as TestWindow).select.multiple = multiple;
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
    // Space events deterministically so a seek can land between synchronous updates.
    const changes: (attributeMutation | inputData)[] = [];
    const inputs: [number, boolean, string][] = [];
    const checkpoints: number[] = [];
    let transition = events.length - 1;
    events.forEach((event, i) => {
      event.timestamp = 1000 + i * 20;
      if (event.type === EventType.Custom) checkpoints.push(i * 20 + 1);
      if (event.type !== EventType.IncrementalSnapshot) return;
      const data = event.data;
      if (data.source === IncrementalSource.Input) {
        inputs.push([data.id, data.isChecked, data.text]);
        changes.push(data);
      } else if (data.source === IncrementalSource.Mutation) {
        for (const attr of data.attributes) {
          if (!('multiple' in attr.attributes)) continue;
          transition = i;
          changes.push(attr);
        }
      }
    });
    const result = await page.evaluate(
      async ({ events, field, beforeTime, checkpoints }) => {
        const { Replayer, ReplayerEvents } = (window as TestWindow).rrweb;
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
        replayer.pause(beforeTime);
        const before = state();
        const states = checkpoints.reverse().map((time) => {
          replayer.pause(time);
          return state().values;
        });
        replayer.pause(replayer.getMetaData().totalTime + 1);
        return {
          forwardSeek: state(),
          playback,
          seek,
          before,
          seekFlushes,
          checkpoints: states.reverse(),
        };
      },
      { events, field, beforeTime: transition * 20 - 1, checkpoints },
    );
    expect(result.seek).toEqual(result.playback);
    expect(result.forwardSeek).toEqual(result.playback);
    expect(result.seekFlushes).toBe(1);
    return { ...result, changes, inputs };
  }
});
