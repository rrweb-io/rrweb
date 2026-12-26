import * as path from 'path';
import { launchPuppeteer, type ISuite } from '../utils';
import {
  recordSelect,
  replaySelect,
  type SelectFixture,
} from './select-fixture';

const bundle = path.resolve(__dirname, '../../dist/rrweb.umd.cjs');

describe('multiple select recording and replay', () => {
  let browser: ISuite['browser'];
  let page: ISuite['page'];
  let fixture: SelectFixture;

  beforeAll(async () => {
    browser = await launchPuppeteer();
  });

  beforeEach(async () => {
    page = await browser.newPage();
  });

  async function start(
    html: string,
    options?: Parameters<typeof recordSelect>[2],
  ) {
    fixture = await recordSelect(page, html, options);
  }

  function replay(field: 'value' | 'label' = 'value') {
    return replaySelect(page, fixture, field);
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
      const id = await fixture.evaluate(({ select, idOf }, selected) => {
        const option = select.options[1];
        option.selected = selected;
        return idOf(option);
      }, selected);
      const result = await replay();
      expect(result.inputs).toEqual([[id, selected, 'B']]);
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
    const [a, b] = await fixture.evaluate(async ({ select, tick, idOf }) => {
      const [first, second] = Array.from(select.options);
      second.selected = true;
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await tick();
      first.selected = false;
      return [first, second].map(idOf);
    });
    const result = await replay('label');
    expect(result.inputs).toEqual([
      [b, true, 'same'],
      [a, false, 'same'],
    ]);
    expect(result.playback.values).toEqual(['B']);
    expect(result.before.values).toEqual(['A', 'B']);
  });

  it('masks implicit option values derived from private labels', async () => {
    await start(
      '<select multiple><option class="rr-mask">Private label</option></select>',
    );
    const id = await fixture.evaluate(({ select, idOf }) => {
      const option = select.options[0];
      option.selected = true;
      return idOf(option);
    });
    const result = await replay();
    expect(result.inputs).toEqual([[id, true, '******* *****']]);
    expect(result.playback.values).toEqual(['******* *****']);
  });

  it.each(['rr-mask', 'rr-block'])(
    'keeps %s text nested in an option out of its implicit value',
    async (className) => {
      await start(
        '<select multiple><option></option><option>B</option></select>',
      );
      // The parser drops elements in options, but scripts can add them.
      const events = await fixture.evaluate(
        async ({ select, events, tick }, className) => {
          const span = document.createElement('span');
          span.className = className;
          span.textContent = 'SECRET';
          select.options[0].append('Name: ', span);
          await tick();
          select.options[0].selected = true;
          select.dispatchEvent(new Event('change', { bubbles: true }));
          select.options[0].selected = false;
          return JSON.stringify(events);
        },
        className,
      );
      expect(events).not.toContain('SECRET');
      const texts = (await replay()).inputs.map(([, , text]) => text);
      const expected = className === 'rr-mask' ? 'Name: ******' : 'Name:';
      expect(texts).toEqual([expected, expected]);
    },
  );

  it.each(['shadow root', 'nested shadow root', 'iframe'])(
    'masks option text in the %s of a masked element',
    async (kind) => {
      await page.setContent('<div class="rr-mask">Fallback</div>');
      await page.addScriptTag({ path: bundle });
      const events = await page.evaluate(async (kind) => {
        const { rrweb } = window as unknown as {
          rrweb: typeof import('../../src');
        };
        const wait = () => new Promise((resolve) => setTimeout(resolve, 50));
        const host = document.querySelector('.rr-mask')!;
        let root: ShadowRoot | HTMLElement;
        if (kind === 'iframe') {
          const iframe = document.createElement('iframe');
          host.append(iframe);
          root = iframe.contentDocument!.body;
        } else {
          root = host.attachShadow({ mode: 'open' });
          if (kind === 'nested shadow root') {
            const inner = document.createElement('div');
            root.append(inner);
            root = inner.attachShadow({ mode: 'open' });
          }
        }
        root.innerHTML =
          '<select multiple><option>SECRET</option><option>B</option></select>';
        const events: unknown[] = [];
        rrweb.record({ emit: (event) => events.push(event) });
        await wait();
        const select = root.querySelector('select')!;
        select.options[0].selected = true;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await wait();
        return JSON.stringify(events);
      }, kind);
      expect(events).toContain('"text":"******"');
      expect(events).not.toContain('SECRET');
    },
  );

  it.each(['selected', 'defaultSelected'] as const)(
    'checks masking a fixed number of times when setting %s on many options',
    async (property) => {
      const count = 300;
      await page.setContent(
        `<select multiple>${'<option>A</option>'.repeat(count)}</select>`,
      );
      await page.addScriptTag({ path: bundle });
      const result = await page.evaluate(async (property) => {
        const { rrweb } = window as unknown as {
          rrweb: typeof import('../../src');
        };
        let calls = 0;
        let inputs = 0;
        rrweb.record({
          emit: ({ type, data }) => {
            if (type === 3 && data.source === 5) inputs++;
          },
          maskInputOptions: { select: true },
          maskInputFn: (text) => {
            calls++;
            return text;
          },
        });
        calls = 0;
        const { options } = document.querySelector('select')!;
        for (const option of Array.from(options)) option[property] = true;
        await new Promise((resolve) => setTimeout(resolve, 100));
        return { calls, inputs };
      }, property);
      expect(result.inputs).toBe(count);
      // Once per option for each check, not once per pair of options.
      expect(result.calls).toBeLessThanOrEqual(count * 3);
    },
  );

  it('records selects whose values maskInputFn leaves as is', async () => {
    await start(
      `<select class="public" multiple>
        <option value="a" selected>A</option><option value="b">B</option>
        <option value="c">C</option>
      </select>`,
      { mask: true, unmask: '.public' },
    );
    await page.select('select', 'a', 'b');
    await fixture.evaluate(async ({ select, tick }) => {
      await tick();
      select.options[2].setAttribute('selected', '');
    });
    expect((await replay()).playback.values).toEqual(['a', 'b', 'c']);
  });

  it('omits a select if maskInputFn changes any of its values', async () => {
    await start(
      `<select multiple>
        <option value="">Unknown</option><option value="b">B</option>
      </select>`,
      { mask: true, unmask: '.public' },
    );
    await page.select('select', '');
    await fixture.evaluate(({ select }) =>
      select.options[0].setAttribute('selected', ''),
    );
    const result = await replay();
    expect(result.inputs).toEqual([]);
    expect(result.playback.values).toEqual([]);
  });

  it('only records the options that differ from the snapshot', async () => {
    const options = Array.from(
      { length: 500 },
      (_, i) => `<option${i === 3 ? ' selected' : ''}>${i}</option>`,
    );
    await start(`<select multiple>${options.join('')}</select>`);
    await page.select('select', '3', '400');
    const result = await replay();
    expect(result.inputs.map(([, ...input]) => input)).toEqual([[true, '400']]);
    expect(result.playback.values).toEqual(['3', '400']);
  });

  it('takes at most one checkout for a change to many options', async () => {
    const options = '<option>A</option>'.repeat(200);
    await start(`<select multiple>${options}</select>`, {
      checkoutEveryNth: 10,
    });
    const snapshots = await fixture.evaluate(
      async ({ select, events, tick }) => {
        const count = () => events.filter(({ type }) => type === 2).length;
        const counts = [count()];
        for (const option of Array.from(select.options)) {
          // The attribute setter is not observed until the next microtask.
          option.defaultSelected = true;
        }
        await tick();
        select.multiple = false;
        await tick();
        counts.push(count());
        select.multiple = true;
        await tick();
        counts.push(count());
        return counts;
      },
    );
    expect(snapshots[2] - snapshots[1]).toBeLessThanOrEqual(1);
  });

  it('records a selection again after a reset and a full snapshot', async () => {
    await start(
      '<form><select multiple><option>A</option><option>B</option></select></form>',
    );
    await page.select('select', 'B');
    await fixture.evaluate(async ({ select, tick }) => {
      select.form!.reset();
      (window as any).rrweb.record.takeFullSnapshot();
      await tick();
    });
    await page.select('select', 'B');
    expect((await replay()).playback.values).toEqual(['B']);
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
        const id = await fixture.evaluate(async ({ select, tick, idOf }) => {
          const option = select.options[2];
          option.selected = true;
          await tick();
          select.multiple = false;
          return idOf(option);
        });
        const result = await replay();
        if (mask) {
          expect(result.inputs).toEqual([]);
          return;
        }
        expect(result.inputs).toContainEqual([id, true, 'C']);
        expect(result.inputs).toContainEqual([id, false, 'C']);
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
      const expected = await fixture.evaluate(({ select }) => {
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
    const values = await fixture.evaluate(({ select }) => {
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
    await fixture.evaluate(({ select }) => {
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
      await fixture.evaluate(async ({ select, tick, checkpoint }, action) => {
        const other = document.querySelectorAll('select')[1];
        const option = select.options[0];
        option.selected = true;
        await tick();
        other.add(option);
        await Promise.resolve();
        other.value = 'D';
        await tick();
        if (action === 'group') {
          const group = document.createElement('optgroup');
          group.append(option);
          select.add(group);
        } else select.add(option);
        await Promise.resolve();
        checkpoint();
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
      await fixture.evaluate(({ select }) => {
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
    await fixture.evaluate(async ({ select, checkpoint }) => {
      select.dispatchEvent(new Event('change'));
      select.options[0].defaultSelected = true;
      await Promise.resolve();
      checkpoint();
      select.multiple = false;
      select.selectedIndex = -1;
      select.multiple = true;
    });
    const result = await replay();
    expect(result.checkpoints).toEqual([['A']]);
    expect(result.playback.values).toEqual([]);
  });

  it.each([
    { index: 1, rename: false, toggle: true, expected: 'B' },
    { index: 0, rename: true, toggle: true, expected: 'A' },
    { index: 1, rename: true, toggle: false, expected: 'B' },
  ])(
    'keeps $expected with duplicate values (rename: $rename, rapid toggle: $toggle)',
    async (scenario) => {
      await start(
        '<select><option value="a">A</option><option value="a">B</option></select>',
      );
      await fixture.evaluate(
        async ({ select, tick }, { index, rename, toggle }) => {
          select.selectedIndex = index;
          await tick();
          if (rename) select.options[0].value = 'new';
          select.multiple = true;
          if (toggle) {
            select.multiple = false;
            select.multiple = true;
          }
        },
        scenario,
      );
      expect((await replay('label')).playback.values).toEqual([
        scenario.expected,
      ]);
    },
  );

  it('ignores comments when resolving implicit option values during seek', async () => {
    await start(
      '<select><option>A</option><option>B<!-- -->C</option></select>',
    );
    await fixture.evaluate(async ({ select, tick }) => {
      select.value = 'BC';
      await tick();
      select.multiple = true;
    });
    expect((await replay()).playback.values).toEqual(['BC']);
  });

  it('reselects a moved option after its new owner becomes multiple', async () => {
    await start(
      '<select><option>D</option><option>E</option></select><select multiple><option>X</option></select>',
    );
    await fixture.evaluate(async ({ select, tick }) => {
      const option = document.querySelectorAll('select')[1].options[0];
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
    await fixture.evaluate(async ({ select, tick }) => {
      const option = select.options[0];
      option.selected = true;
      option.selected = false;
      await tick();
      option.defaultSelected = true;
    });
    expect((await replay()).playback.values).toEqual([]);
  });

  it('omits selected attribute mutations for masked selects', async () => {
    await start('<select multiple><option>A</option></select>', { mask: true });
    await fixture.evaluate(({ select }) => {
      select.options[0].defaultSelected = true;
    });
    const result = await replay();
    expect(result.inputs).toEqual([]);
    expect(result.playback.values).toEqual([]);
  });

  it('skips option inputs before insertion into the recorded document', async () => {
    await start('<select multiple></select>');
    await fixture.evaluate(async ({ select, tick }) => {
      const detached = document.createElement('select');
      detached.multiple = true;
      detached.add(new Option('A'));
      detached.options[0].selected = true;
      await tick();
      select.add(detached.options[0]);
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
      await fixture.evaluate(async ({ select, tick, checkpoint }, property) => {
        const option = select.options[0];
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
        checkpoint();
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
      await fixture.evaluate(async ({ select, tick, checkpoint }, action) => {
        const option = select.options[1];
        if (action === 'move') option.selected = true;
        else select.value = 'B';
        await tick();
        if (action === 'mode change') select.multiple = true;
        await tick();
        checkpoint();
        if (action === 'move') document.body.append(select);
        await tick();
        select.remove();
        await tick();
        option.selected = false;
        await tick();
        document.body.append(select);
        await tick();
        checkpoint();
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
    await fixture.evaluate(({ select }) => {
      document.querySelector('section')!.append(select.parentElement!);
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
      const [selectId, optionId] = await fixture.evaluate(
        ({ select, idOf }) => {
          const option = select.options[2];
          select.multiple = true;
          option.selected = true;
          return [select, option].map(idOf);
        },
      );
      const { changes } = await replay();
      expect(changes).toMatchObject([
        { id: selectId, text: 'b' },
        { id: selectId, attributes: { multiple: '' } },
        { id: optionId, isChecked: true },
      ]);
    });

    it('keeps the selected option when multiple precedes a duplicate value rename', async () => {
      await fixture.evaluate(async ({ select, tick }) => {
        select.options[0].value = 'b';
        await tick();
        select.multiple = true;
        select.options[0].value = 'a';
      });
      expect((await replay('label')).playback.values).toEqual(['B']);
    });

    it('reconciles a value transferred to a different option before enabling multiple', async () => {
      await fixture.evaluate(({ select }) => {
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
        await fixture.evaluate(({ select }, edit) => {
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
      await fixture.evaluate(({ select }) => {
        select.options[2].selected = true;
        select.multiple = true;
      });
      expect((await replay()).playback.values).toEqual(['c']);
    });

    it('captures deselection of a newly added option across a mode change', async () => {
      await fixture.evaluate(({ select }) => {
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
        await fixture.evaluate(async ({ select, tick }, action) => {
          select.selectedIndex = -1;
          await tick();
          select.multiple = true;
          if (action === 'insert') select.add(new Option('D', 'd'));
          else select.options[2].remove();
        }, action);
        expect((await replay()).playback.values).toEqual([]);
      },
    );

    it('ignores unrelated additions when enabling multiple', async () => {
      await fixture.evaluate(({ select }) => {
        select.multiple = true;
        document.body.append(document.createElement('div'));
      });
      const { inputs } = await replay();
      expect(inputs).toHaveLength(1); // Only the initial single-select input.
    });

    it.each(['input', 'change', 'option change', 'insert', 'select', 'option'])(
      'preserves the initial selection when enabling multiple with %s',
      async (action) => {
        await fixture.evaluate(({ select }, action) => {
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
      return fixture.evaluate(({ select }) => select.value);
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
      const expected = await fixture.evaluate(
        async ({ select, tick, checkpoint }) => {
          const states = [];
          for (const index of [2, 0, 1, 0, 2]) {
            select.multiple = true;
            select.options[index].selected = true;
            await tick();
            select.multiple = false;
            select.multiple = true;
            await Promise.resolve();
            states.push(Array.from(select.selectedOptions, (o) => o.value));
            checkpoint();
          }
          return states;
        },
      );
      const result = await replay();
      expect(result.checkpoints).toEqual(expected);
      expect(result.playback.values).toEqual(expected[expected.length - 1]);
    });
  });

  async function setMultiple(multiple: boolean) {
    await fixture.evaluate(({ select }, multiple) => {
      select.multiple = multiple;
    }, multiple);
  }
});
