import * as fs from 'fs';
import * as path from 'path';
import type * as puppeteer from 'puppeteer';
import {
  EventType,
  IncrementalSource,
  NodeType,
  type addedNodeMutation,
  type attributeMutation,
  type eventWithTime,
  type removedNodeMutation,
  type serializedNodeWithId,
} from '@rrweb/types';
import { vi } from 'vitest';
import { launchPuppeteer } from '../utils';

const HEAD = 3;
const BODY = 4;

const element = (
  id: number,
  tagName: string,
  attributes: Record<string, string> = {},
  childNodes: serializedNodeWithId[] = [],
): serializedNodeWithId => ({
  type: NodeType.Element,
  id,
  tagName,
  attributes,
  childNodes,
});
const meta = (id: number) => element(id, 'meta');
const style = (id: number) => element(id, 'style');
const ids = (start: number, count: number) =>
  Array.from({ length: count }, (_, index) => start + index);

const add = (
  node: serializedNodeWithId,
  nextId: number | null = null,
  previousId?: number,
): addedNodeMutation => ({ parentId: HEAD, nextId, previousId, node });
const remove = (id: number): removedNodeMutation => ({ parentId: HEAD, id });

type Mutation = {
  removes?: removedNodeMutation[];
  adds?: addedNodeMutation[];
  attributes?: attributeMutation[];
};

/**
 * Every style in `head` gets an insertRule at 100ms, `mutations` follow from
 * 200ms, and the recording ends with an unrelated change in the body.
 */
function createRecording(
  head: serializedNodeWithId[],
  mutations: Mutation[],
): eventWithTime[] {
  const mutation = (data: Mutation, timestamp: number): eventWithTime => ({
    type: EventType.IncrementalSnapshot,
    data: {
      source: IncrementalSource.Mutation,
      texts: [],
      attributes: [],
      removes: [],
      adds: [],
      ...data,
    },
    timestamp,
  });
  return [
    {
      type: EventType.Meta,
      data: { href: 'about:blank', width: 800, height: 600 },
      timestamp: 1000,
    },
    {
      type: EventType.FullSnapshot,
      data: {
        node: {
          type: NodeType.Document,
          id: 1,
          childNodes: [
            element(2, 'html', {}, [
              element(HEAD, 'head', {}, head),
              element(BODY, 'body'),
            ]),
          ],
        },
        initialOffset: { top: 0, left: 0 },
      },
      timestamp: 1000,
    },
    ...head
      .filter((node) => 'tagName' in node && node.tagName === 'style')
      .map(
        ({ id }): eventWithTime => ({
          type: EventType.IncrementalSnapshot,
          data: {
            source: IncrementalSource.StyleSheetRule,
            id,
            adds: [{ rule: 'p { color: red; }', index: 0 }],
          },
          timestamp: 1100,
        }),
      ),
    ...mutations.map((data, index) => mutation(data, 1200 + index)),
    mutation(
      { attributes: [{ id: BODY, attributes: { class: 'end' } }] },
      1300,
    ),
  ];
}

describe('seeking over changes to the head', () => {
  vi.setConfig({ testTimeout: 30_000 });

  let code: string;
  let browser: puppeteer.Browser;
  let page: puppeteer.Page;

  beforeAll(async () => {
    browser = await launchPuppeteer();
    code = fs.readFileSync(
      path.resolve(__dirname, '../../dist/rrweb.umd.cjs'),
      'utf8',
    );
  });
  beforeEach(async () => {
    page = await browser.newPage();
    await page.goto('about:blank');
    await page.evaluate(code);
  });
  afterEach(() => page.close());
  afterAll(() => browser.close());

  /** Seeks past insertRule, then past the end, and describes the final head. */
  const replay = (events: eventWithTime[]) =>
    page.evaluate((events) => {
      const { Replayer } = (
        window as unknown as { rrweb: typeof import('../../src') }
      ).rrweb;
      const warnings: string[] = [];
      const replayer = new Replayer(events, {
        logger: {
          log: console.log,
          warn: (...args) => warnings.push(args.map(String).join(' ')),
        },
      });
      const mirror = replayer.getMirror();
      const describeHead = () => {
        const head = replayer.iframe.contentDocument!.head;
        const children = Array.from(head.children);
        return {
          // -1 for a node the mirror can no longer find by id
          ids: children.map((node) => {
            const id = mirror.getId(node);
            return mirror.getNode(id) === node ? id : -1;
          }),
          ruled: children
            .filter((node) =>
              Array.from((node as HTMLStyleElement).sheet?.cssRules ?? []).some(
                (rule) => rule.cssText === 'p { color: red; }',
              ),
            )
            .map((node) => mirror.getId(node)),
        };
      };
      replayer.pause(150);
      const before = describeHead();
      replayer.pause(301);
      return { before, after: describeHead(), warnings };
    }, events);

  it.each([3, 120])(
    'keeps the rules of %i untouched styles when the first child is removed and another appended',
    async (count) => {
      const styles = ids(20, count);
      const { before, after, warnings } = await replay(
        createRecording(
          [meta(10), ...styles.map(style)],
          [{ removes: [remove(10)], adds: [add(meta(11))] }],
        ),
      );
      expect(before.ruled).toEqual(styles);
      expect(after).toEqual({ ids: [...styles, 11], ruled: styles });
      expect(warnings).toEqual([]);
    },
  );

  it.each([3, 110])(
    'clears the rules of a style the page moved past one of %i metas',
    async (count) => {
      const metas = ids(20, count);
      const { before, after, warnings } = await replay(
        createRecording(
          [...metas.map(meta), style(10), meta(11)],
          [{ removes: [remove(10)], adds: [add(style(10))] }],
        ),
      );
      expect(before.ruled).toEqual([10]);
      expect(after).toEqual({ ids: [...metas, 11, 10], ruled: [] });
      expect(warnings).toEqual([]);
    },
  );

  it('clears only the rules of a style that was put back in the same position', async () => {
    const { after, warnings } = await replay(
      createRecording(
        [meta(10), style(20), style(21), style(22)],
        [
          { removes: [remove(21)], adds: [add(style(21), 22)] },
          { removes: [remove(10)], adds: [add(meta(11))] },
        ],
      ),
    );
    expect(after).toEqual({ ids: [20, 21, 22, 11], ruled: [20, 22] });
    expect(warnings).toEqual([]);
  });

  it('keeps the rules of the other styles when the first style is moved to the end', async () => {
    const { after, warnings } = await replay(
      createRecording(
        [style(20), style(21), style(22)],
        [{ removes: [remove(20)], adds: [add(style(20)), add(meta(11))] }],
      ),
    );
    expect(after).toEqual({ ids: [21, 22, 20, 11], ruled: [21, 22] });
    expect(warnings).toEqual([]);
  });

  it('keeps the rules of styles around a link that is replaced by its inlined css', async () => {
    const { after, warnings } = await replay(
      createRecording(
        [meta(10), style(20), element(21, 'link'), style(22)],
        [
          {
            removes: [remove(10)],
            adds: [add(meta(11))],
            attributes: [
              { id: 21, attributes: { _cssText: 'a { color: blue; }' } },
            ],
          },
        ],
      ),
    );
    expect(after).toEqual({ ids: [20, 21, 22, 11], ruled: [20, 22] });
    expect(warnings).toEqual([]);
  });

  it('clears the rules of a moved style whose css is then replaced', async () => {
    const { after, warnings } = await replay(
      createRecording(
        [style(20), style(21), style(22)],
        [
          { removes: [remove(20)], adds: [add(style(20))] },
          {
            attributes: [
              { id: 20, attributes: { _cssText: 'a { color: blue; }' } },
            ],
          },
        ],
      ),
    );
    expect(after).toEqual({ ids: [21, 22, 20], ruled: [21, 22] });
    expect(warnings).toEqual([]);
  });

  it('clears the rules of a moved style that waited for a missing sibling', async () => {
    const { after, warnings } = await replay(
      createRecording(
        [style(20), style(21), style(22)],
        [
          {
            removes: [remove(20)],
            // Old recordings use -1 for a sibling that is not serialized yet.
            adds: [add(style(20), -1), add(meta(11), null, 20)],
          },
        ],
      ),
    );
    expect(after).toEqual({ ids: [21, 22, 20, 11], ruled: [21, 22] });
    expect(warnings).toEqual([]);
  });
});
