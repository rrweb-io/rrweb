import * as path from 'path';
import type { Page } from 'puppeteer';
import {
  EventType,
  IncrementalSource,
  type eventWithTime,
  type inputData,
  type attributeMutation,
} from '@rrweb/types';
import { expect } from 'vitest';

type TestWindow = Window &
  typeof globalThis & { rrweb: typeof import('../../src') };
const bundle = path.resolve(__dirname, '../../dist/rrweb.umd.cjs');
export type SelectFixture = Awaited<ReturnType<typeof recordSelect>>;

export async function recordSelect(
  page: Page,
  html: string,
  {
    mask = false,
    unmask = '',
    shadow = false,
    prime = true,
    checkoutEveryNth = undefined as number | undefined,
  } = {},
) {
  await page.addScriptTag({ path: bundle });
  return page.evaluateHandle(
    ({ html, mask, unmask, shadow, prime, checkoutEveryNth }) => {
      const { rrweb } = window as TestWindow;
      const root = shadow
        ? document.body
            .appendChild(document.createElement('div'))
            .attachShadow({ mode: 'open' })
        : document.body;
      root.innerHTML = html;
      const events: eventWithTime[] = [];
      rrweb.record({
        emit: (event) => events.push(event),
        maskInputOptions: { select: mask },
        checkoutEveryNth,
        ...(unmask && {
          maskInputFn: (text: string, element: HTMLElement) =>
            element.matches(unmask) ? text : '*'.repeat(text.length),
        }),
      });
      // Start virtual DOM replay before the first input during a seek.
      const select = root.querySelector('select')!;
      if (prime) select.setAttribute('aria-label', 'Choices');
      return {
        select,
        events,
        tick: () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
        // rrweb defers property setters, and timers can run out of order.
        settle: () => new Promise<void>((resolve) => setTimeout(resolve, 30)),
        checkpoint: () => rrweb.addCustomEvent('checkpoint', {}),
        idOf: (node: Node) => rrweb.record.mirror.getId(node),
      };
    },
    { html, mask, unmask, shadow, prime, checkoutEveryNth },
  );
}

export async function replaySelect(
  page: Page,
  fixture: SelectFixture,
  field: 'value' | 'label' = 'value',
) {
  const events = await fixture.evaluate(async ({ settle, events }) => {
    await settle();
    return events;
  });
  // Replay in a fresh document so the recorder and its DOM are gone.
  await fixture.dispose();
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
      const end = replayer.getMetaData().totalTime + 1;
      const seekTo = (time: number) => {
        replayer.pause(time);
        return state();
      };
      const seek = seekTo(end);
      const seekFlushes = flushes;
      const before = seekTo(beforeTime);
      const states = checkpoints.reverse().map((time) => seekTo(time).values);
      return {
        playback,
        seek,
        before,
        seekFlushes,
        checkpoints: states.reverse(),
        forwardSeek: seekTo(end),
      };
    },
    { events, field, beforeTime: transition * 20 - 1, checkpoints },
  );
  expect(result.seek).toEqual(result.playback);
  expect(result.forwardSeek).toEqual(result.playback);
  expect(result.seekFlushes).toBe(1);
  return { ...result, changes, inputs };
}
