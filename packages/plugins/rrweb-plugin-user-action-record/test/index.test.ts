import { describe, it, beforeAll, beforeEach, afterAll, expect } from 'vitest';
import { createServer, ViteDevServer } from 'vite';
import * as puppeteer from 'puppeteer';
import type { Browser, JSHandle, Page } from 'puppeteer';
import { EventType, type eventWithTime, type pluginEvent } from '@rrweb/types';
import {
  PLUGIN_NAME,
  type UserActionPayload,
  type UserActionRecordOptions,
} from '../src/index';

const noModifiers = {
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
};

const frameInput = () =>
  document
    .querySelector<HTMLIFrameElement>('#frame')!
    .contentDocument!.querySelector('input[type=password]');

const protectedFields = {
  'a password field': () => document.querySelector('#password'),
  'a password field in a shadow root': () =>
    document.querySelector('#host')!.shadowRoot!.querySelector('input'),
  'a password field in an iframe': frameInput,
  'a password field revealed as text': () => {
    const password = document.querySelector<HTMLInputElement>('#password')!;
    password.type = 'text';
    return password;
  },
  'editable text': () => document.querySelector('#editable'),
  'a password field in a custom element that says it is a button': () =>
    document.querySelector('#closed-control'),
  'a grid cell': () => document.querySelector('#cell'),
  'an element that could hide a field': () =>
    document.querySelector('#unknown'),
  'the body of an editor in an iframe': () => {
    const { body } =
      document.querySelector<HTMLIFrameElement>('#frame')!.contentDocument!;
    body.contentEditable = 'true';
    return body;
  },
  'a password field in a closed shadow root': () =>
    document.querySelector('#closed-host'),
  'a field of a masked type': () => document.querySelector('#masked'),
};

describe('rrweb-plugin-user-action-record', () => {
  let server: ViteDevServer;
  let serverUrl: string;
  let browser: Browser;
  let page: Page;
  let events: eventWithTime[];

  beforeAll(async () => {
    server = await createServer({
      preview: { port: 3000 },
      mode: 'test',
      server: { hmr: false },
    });
    await server.listen();
    serverUrl = server.resolvedUrls!.local[0];
    browser = await puppeteer.launch({
      headless: process.env.PUPPETEER_HEADLESS ? true : false,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    page = await browser.newPage();
    await page.exposeFunction('onEvent', (event: eventWithTime) => {
      events.push(event);
    });
  });

  afterAll(async () => {
    await browser.close();
    await server.close();
  });

  async function startRecording(
    options?: Partial<UserActionRecordOptions>,
    start = (o?: Partial<UserActionRecordOptions>) =>
      (window as any).startRecording(o),
  ) {
    await page.goto(`${serverUrl}test/html/index.html`);
    events = [];
    await page.evaluate(start, options);
    // the iframe's document is observed once its nodes are in the mirror
    await page.waitForFunction(() => {
      const frame = document.querySelector<HTMLIFrameElement>('#frame')!;
      const field = frame.contentDocument!.querySelector('input');
      return (window as any).mirror.getId(field) > 0;
    });
  }

  beforeEach(() => startRecording());

  const idOf = (selector: string): Promise<number> =>
    page.$eval(selector, (el) => (window as any).mirror.getId(el));

  /** What was recorded, once pending attempts have been reported. */
  async function payloads(type?: UserActionPayload['type']) {
    await page.evaluate(() => new Promise((done) => setTimeout(done, 20)));
    return events
      .filter(
        (e): e is pluginEvent<UserActionPayload> & { timestamp: number } =>
          e.type === EventType.Plugin && e.data.plugin === PLUGIN_NAME,
      )
      .map((e) => e.data.payload)
      .filter((payload) => !type || payload.type === type);
  }

  async function focus(field: JSHandle<Element | null>): Promise<number> {
    return field.evaluate((el) => {
      (el as HTMLElement).focus();
      return (window as any).mirror.getId(el) as number;
    });
  }

  describe('keydown', () => {
    it('records command keys and shortcuts, not typed text or bare modifiers', async () => {
      const id = await focus(await page.$('#text'));
      await page.keyboard.type('ab');
      await page.keyboard.press('Enter');
      await page.keyboard.down('Control');
      await page.keyboard.press('a');
      await page.keyboard.up('Control');
      await page.keyboard.press('Escape');
      await page.keyboard.press('Tab');

      expect(await payloads('keydown')).toMatchObject([
        { id, key: 'Enter' },
        { id, key: 'a', code: 'KeyA', ctrlKey: true },
        { id, key: 'Escape' },
        { id, key: 'Tab' },
      ]);
    });

    it('treats characters composed with Alt or AltGr as typed text', async () => {
      const id = await focus(await page.$('#text'));
      await page.keyboard.down('Alt');
      await page.keyboard.press('a');
      await page.keyboard.up('Alt');
      await page.$eval('#text', (el) => {
        const init = { ctrlKey: true, altKey: true, bubbles: true };
        el.dispatchEvent(
          new KeyboardEvent('keydown', {
            ...init,
            key: '@',
            modifierAltGraph: true,
          }),
        );
        el.dispatchEvent(new KeyboardEvent('keydown', { ...init, key: 'a' }));
      });

      expect(await payloads('keydown')).toMatchObject([
        { id, key: 'a', ctrlKey: true, altKey: true },
      ]);
    });

    it.each(Object.entries(protectedFields))(
      'recordPrintable records typed text, except in %s',
      async (_, find) => {
        // passwords are not among the masked types: they are skipped regardless
        await startRecording({
          recordPrintable: true,
          maskInputOptions: { email: true },
        });
        const protectedId = await focus(await page.evaluateHandle(find));
        await page.keyboard.type('hunter 2');
        await page.keyboard.press('Enter');
        const textId = await focus(await page.$('#text'));
        await page.keyboard.type('x');

        expect(await payloads('keydown')).toMatchObject([
          { id: protectedId, key: 'Enter' },
          { id: textId, key: 'x' },
        ]);
      },
    );

    it('recordPrintable skips every field when all inputs are masked', async () => {
      await startRecording({ recordPrintable: true, maskAllInputs: true });
      const id = await focus(await page.$('#text'));
      await page.keyboard.type('x');
      await page.keyboard.press('Enter');
      await page.$eval('#text', (el) => (el as HTMLElement).blur());
      await page.keyboard.type('y');

      expect(await payloads('keydown')).toMatchObject([
        { id, key: 'Enter' },
        { key: 'y' },
      ]);
    });

    it.each<[string, Partial<UserActionRecordOptions>]>([
      ['#ignored', {}],
      ['#blocked-host >>> input:last-child', {}],
      ['#blocked-field', {}],
      ['#zoned', { blockSelector: '#zone' }],
      ['#zoned', { ignoreSelector: '#zoned' }],
    ])(
      'skips keys where the recorder ignores input: %s %o',
      async (selector, options) => {
        await startRecording(options);
        await focus(await page.$(selector));
        await page.keyboard.press('Enter');
        const id = await focus(await page.$('#text'));
        await page.keyboard.press('Enter');

        expect(await payloads('keydown')).toMatchObject([{ id, key: 'Enter' }]);
      },
    );

    it('skips keys that are part of typing a character', async () => {
      await page.$eval('#password', (el) => {
        for (const key of [
          'Dead',
          'Process',
          'Unidentified',
          '\u0644\u0627',
          'Tab',
        ])
          el.dispatchEvent(
            new KeyboardEvent('keydown', { key, bubbles: true }),
          );
      });

      expect(await payloads('keydown')).toMatchObject([{ key: 'Tab' }]);
    });

    it('records the space bar on controls, where it types nothing', async () => {
      // a role does not turn a text field into a control
      await page.$eval('#text', (el) => el.setAttribute('role', 'listbox'));
      const ids: number[] = [];
      await page.keyboard.press('Space'); // on the body
      const typedIn = ['#text', '#unknown', '#cell', '#closed-control'];
      const controls = ['#control', '#open-control', '#plain', '#box'];
      for (const selector of [...typedIn, ...controls]) {
        ids.push(await focus(await page.$(selector)));
        await page.keyboard.type('x ');
      }

      expect(await payloads('keydown')).toMatchObject(
        ids.slice(typedIn.length).map((id) => ({ id, key: ' ' })),
      );
    });

    it('recordPrintable covers controls without a tag of their own', async () => {
      await startRecording({ recordPrintable: true, maskAllInputs: true });
      const id = await focus(await page.$('#control'));
      await page.keyboard.type('j');

      expect(await payloads('keydown')).toMatchObject([{ id, key: 'j' }]);
    });

    it('tells when a key is held down', async () => {
      await page.focus('#text');
      await page.keyboard.down('ArrowLeft');
      await page.keyboard.down('ArrowLeft');

      expect(await payloads('keydown')).toMatchObject([
        { repeat: false },
        { repeat: true },
      ]);
    });

    it('skips keydowns that belong to an IME composition', async () => {
      await page.$eval('#text', (el) => {
        const init = { key: 'Enter', bubbles: true };
        el.dispatchEvent(
          new KeyboardEvent('keydown', { ...init, isComposing: true }),
        );
        el.dispatchEvent(
          new KeyboardEvent('keydown', { ...init, keyCode: 229 }),
        );
        el.dispatchEvent(new KeyboardEvent('keydown', { ...init, key: 'Tab' }));
      });

      expect(await payloads('keydown')).toMatchObject([{ key: 'Tab' }]);
    });
  });

  describe('click', () => {
    it('tells pointer, keyboard and script clicks apart', async () => {
      const id = await idOf('#plain');
      await page.click('#plain', { offset: { x: 2, y: 2 } });
      await page.focus('#plain');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Space');
      await page.$eval('#plain', (el) => (el as HTMLElement).click());

      expect(await payloads('click')).toEqual([
        { type: 'click', id, by: 'pointer', ...noModifiers },
        { type: 'click', id, by: 'keyboard', ...noModifiers },
        { type: 'click', id, by: 'keyboard', ...noModifiers },
        { type: 'click', id, by: 'script', ...noModifiers },
      ]);
    });

    it.each(Object.keys(noModifiers))('records %s', async (modifier) => {
      await page.$eval(
        '#plain',
        (el, key) => {
          el.dispatchEvent(new MouseEvent('click', { [key]: true }));
        },
        modifier,
      );

      expect(await payloads('click')).toMatchObject([
        { ...noModifiers, [modifier]: true },
      ]);
    });

    it('does not call the click a label passes on a keyboard click', async () => {
      const label = await idOf('#label span');
      const box = await idOf('#box');
      await page.click('#label');

      expect(await payloads('click')).toMatchObject([
        { id: label, by: 'pointer' },
        { id: box, by: 'pointer' },
      ]);

      await page.focus('#box');
      await page.keyboard.press('Space');
      await page.$eval('#label', (el) => (el as HTMLElement).click());
      expect((await payloads('click')).slice(2)).toMatchObject([
        { id: box, by: 'keyboard' },
        { by: 'script' },
        { id: box, by: 'script' },
      ]);
    });

    it('records the target inside an open shadow root', async () => {
      await page.click('#host >>> button');
      const id = await page.evaluate(() =>
        (window as any).mirror.getId(
          document.querySelector('#host')!.shadowRoot!.querySelector('button'),
        ),
      );

      expect(id).toBeGreaterThan(0);
      expect(await payloads('click')).toMatchObject([{ id }]);
    });

    it('skips blocked elements and everything in them', async () => {
      const id = await idOf('#plain');
      for (const selector of [
        '#inside-blocked',
        '#blocked',
        '#blocked-send',
        '#blocked-host >>> button',
      ])
        await page.click(selector);
      await page.click('#plain', { offset: { x: 2, y: 2 } });

      expect(await payloads('click')).toMatchObject([{ id }]);
      expect(await payloads('submit')).toEqual([]);
    });
  });

  it('tells what pressing Enter in a form set off', async () => {
    const [field, submitter, form] = await Promise.all(
      ['#email', '#send', '#native'].map(idOf),
    );
    await page.focus('#email');
    await page.keyboard.press('Enter');

    expect(await payloads()).toMatchObject([
      { type: 'keydown', id: field, key: 'Enter' },
      { type: 'click', id: submitter, by: 'keyboard' },
      { type: 'submit', id: form, submitter, outcome: 'invalid' },
    ]);
  });

  it('follows an element being blocked and unblocked', async () => {
    const id = await idOf('#blocked');
    await page.evaluate(() => {
      document.querySelector('#plain')!.classList.add('rr-block');
      document.querySelector('#blocked')!.classList.remove('rr-block');
    });
    await page.click('#plain');
    await page.click('#blocked');

    expect(await payloads('click')).toMatchObject([{ id }]);
  });

  it.each<[string, (o?: Partial<UserActionRecordOptions>) => void]>([
    [
      'blockSelector',
      () =>
        (window as any).startRecording({
          blockSelector: '.private-field, .private-button',
        }),
    ],
    [
      'a RegExp blockClass',
      () => (window as any).startRecording({ blockClass: /^private-/ }),
    ],
  ])('leaves out blocked parts of a form, with %s', async (_, start) => {
    await startRecording(undefined, start);
    const [id, open] = await Promise.all(['#mixed', '#mixed-open'].map(idOf));
    await page.click('#mixed-send');

    expect(await payloads('click')).toEqual([]);
    expect(await payloads('submit')).toEqual([
      {
        type: 'submit',
        id,
        outcome: 'invalid',
        invalid: [{ id: open, reasons: ['valueMissing'] }],
      },
    ]);
  });

  describe('submit', () => {
    it('reports a submission stopped by validation, and the fields', async () => {
      const [id, submitter, email] = await Promise.all(
        ['#native', '#send', '#email'].map(idOf),
      );
      await page.click('#send');
      await page.type('#email', 'nope');
      await page.click('#send');

      // #note is ignored by the recorder, so it is not listed
      const attempt = { type: 'submit', id, submitter, outcome: 'invalid' };
      expect(await payloads('submit')).toEqual([
        { ...attempt, invalid: [{ id: email, reasons: ['valueMissing'] }] },
        { ...attempt, invalid: [{ id: email, reasons: ['typeMismatch'] }] },
      ]);
    });

    it('finds the submit button around the clicked element', async () => {
      const submitter = await idOf('#send');
      await page.$eval('#send', (button) => {
        button.innerHTML = '<span>Send</span>';
        // custom elements can have a type too
        (button.firstChild as any).type = 'submit';
      });
      await page.click('#send span');

      expect(await payloads('submit')).toMatchObject([
        { submitter, outcome: 'invalid' },
      ]);
    });

    it('covers custom elements that take part in a form', async () => {
      const [id, field] = await Promise.all(
        ['#custom', '#custom-field'].map(idOf),
      );
      await page.click('#custom-send');

      expect(await payloads('submit')).toMatchObject([
        { id, outcome: 'invalid', invalid: [{ id: field }] },
      ]);
    });

    it('covers image buttons', async () => {
      await page.$eval('#send', (button) => {
        button.outerHTML = '<input id="image" type="image" alt="Send" />';
      });
      await payloads(); // let the recorder see the new button
      const submitter = await idOf('#image');
      await page.click('#image');

      expect(submitter).toBeGreaterThan(0);
      expect(await payloads('submit')).toMatchObject([
        { submitter, outcome: 'invalid' },
      ]);
    });

    it('reports it when only an ignored field failed, without the field', async () => {
      await page.type('#email', 'a@example.com');
      await page.click('#send');

      expect(await payloads('submit')).toMatchObject([
        { outcome: 'invalid', invalid: [] },
      ]);
    });

    it('takes the ignore options of the recorder', async () => {
      await startRecording({ ignoreClass: 'other', ignoreSelector: '#email' });
      const note = await idOf('#note');
      await page.click('#send');

      expect(await payloads('submit')).toMatchObject([
        { outcome: 'invalid', invalid: [{ id: note }] },
      ]);
    });

    it('reports a submission the browser went ahead with', async () => {
      const [id, submitter] = await Promise.all(['#native', '#send'].map(idOf));
      await page.type('#email', 'a@example.com');
      await page.type('#note', 'long enough');
      await page.focus('#email');
      await page.keyboard.press('Enter');

      expect(await payloads('submit')).toEqual([
        { type: 'submit', id, submitter, outcome: 'submitted', invalid: [] },
      ]);
    });

    it('reports a form the page handles itself, whenever it cancels', async () => {
      const id = await idOf('#page');
      const field = await idOf('#page-field');
      await page.evaluate(() => {
        // registered last and on window, so it runs after every other handler
        window.addEventListener('submit', (event) => {
          const form = event.target as HTMLFormElement;
          form.checkValidity();
          form.checkValidity(); // the same field again: listed once
          event.preventDefault();
        });
      });
      await page.click('#page-send');

      expect(await payloads('submit')).toMatchObject([
        { id, outcome: 'prevented', invalid: [{ id: field }] },
      ]);
    });

    it('reports a form whose handler stops the event', async () => {
      await page.$eval('#page', (form) =>
        form.addEventListener('submit', (event) => {
          event.preventDefault();
          event.stopImmediatePropagation();
          form.remove();
        }),
      );
      await page.click('#page-send');

      expect(await payloads('submit')).toMatchObject([
        { outcome: 'prevented' },
      ]);
    });

    it('leaves out the submitter of requestSubmit()', async () => {
      const id = await idOf('#page');
      await page.$eval('#page', (form) => {
        form.addEventListener('submit', (event) => event.preventDefault());
        (form as HTMLFormElement).requestSubmit();
      });

      expect(await payloads('submit')).toEqual([
        { type: 'submit', id, outcome: 'prevented', invalid: [] },
      ]);
    });

    it('is silent when nothing was submitted', async () => {
      await page.evaluate(() => {
        document.querySelector<HTMLFormElement>('#native')!.checkValidity();
        document
          .querySelector('#page-send')!
          .addEventListener('click', (event) => {
            // validation the page runs itself, then cancels
            document.querySelector<HTMLFormElement>('#page')!.checkValidity();
            event.preventDefault();
          });
      });
      await page.click('#page-send');

      expect(await payloads('submit')).toEqual([]);
    });

    it('is silent when the click handler removes the form', async () => {
      await page.$eval('#page-send', (button) =>
        button.addEventListener('click', () =>
          button.closest('form')!.remove(),
        ),
      );
      await page.click('#page-send');

      expect(await payloads('submit')).toEqual([]);
    });

    it('reports a submission that leaves the page', async () => {
      await Promise.all([page.waitForNavigation(), page.click('#go')]);

      expect(page.url()).toContain('left.html');
      expect(await payloads('submit')).toMatchObject([
        { outcome: 'submitted' },
      ]);
    });

    it('reports a pending submission before the page is gone', async () => {
      await page.$eval('#page', (form) => {
        form.addEventListener('submit', (event) => event.preventDefault());
        (form as HTMLFormElement).requestSubmit();
        window.dispatchEvent(new Event('pagehide'));
        (window as any).stopRecording(); // no timer runs after this
      });

      expect(await payloads('submit')).toMatchObject([
        { outcome: 'prevented' },
      ]);
    });

    it('covers same-origin iframes', async () => {
      const frame = await (await page.$('#frame'))!.contentFrame();
      await frame!.click('button');
      const field = await page.evaluate(() => {
        const frame = document.querySelector<HTMLIFrameElement>('#frame')!;
        return (window as any).mirror.getId(
          frame.contentDocument!.querySelector('input'),
        );
      });

      expect(await payloads('submit')).toMatchObject([
        { outcome: 'invalid', invalid: [{ id: field }] },
      ]);
    });
  });

  it('records no submission made after the recorder stopped', async () => {
    await page.$eval('#page', (form) => {
      form.addEventListener('submit', (event) => event.preventDefault());
      (window as any).stopRecording();
      (form as HTMLFormElement).requestSubmit();
    });

    expect(await payloads('submit')).toEqual([]);
  });

  it('stops when the recorder stops', async () => {
    await page.evaluate(() => {
      document
        .querySelector('#page')!
        .addEventListener('submit', (event) => event.preventDefault());
      document.querySelector<HTMLElement>('#page-send')!.click();
      (window as any).stopRecording();
    });
    await payloads('click'); // let the click before the stop arrive
    const recorded = events.length;
    await page.click('#send');
    await page.$eval('#page', (form) =>
      (form as HTMLFormElement).requestSubmit(),
    );
    await page.keyboard.press('Escape');

    expect(await payloads('submit')).toEqual([]);
    expect(events).toHaveLength(recorded);
  });
});
