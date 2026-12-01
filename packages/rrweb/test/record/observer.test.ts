/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { EventType, IncrementalSource, type eventWithTime } from '@rrweb/types';
import record from '../../src/record';
import { isMasked } from '../../src/record/observer';
import type { recordOptions } from '../../src/types';

describe('isMasked', () => {
  it.each([
    ['<input type="password">', true],
    ['<input type="text" data-rr-is-password>', true],
    ['<textarea></textarea>', true],
    ['<select></select>', true],
    ['<input type="text">', false],
    ['<input type="checkbox">', false],
    ['<input type="radio">', false],
    ['<div></div>', false],
    ['', false],
  ])('isMasked(%j) returns %s', (html, expected) => {
    const container = document.createElement('div');
    container.innerHTML = html;

    expect(
      isMasked(container.firstElementChild as HTMLElement | null, {
        password: true,
        textarea: true,
        select: true,
      }),
    ).toBe(expected);
  });
});

it.each([
  {
    name: 'strong masking',
    options: { privacy: {} },
    state: 'masked',
  },
  {
    name: 'legacy maskAllInputs enabled',
    options: { maskAllInputs: true },
    state: 'masked',
  },
  {
    name: 'per-character masking',
    options: { privacy: { masking: 'per-character' } } as const,
    state: 'masked',
  },
  {
    name: 'privacy masking disabled',
    options: { privacy: { masking: false }, maskAllInputs: true } as const,
    state: 'unmasked',
  },
  {
    name: 'maskAllInputs disabled',
    options: { maskAllInputs: false },
    state: 'unmasked',
  },
  {
    name: 'maskInputOptions',
    options: { maskInputOptions: { text: true } },
    state: 'masked',
  },
  {
    name: 'mouse interaction sampling disabled',
    options: { privacy: {}, sampling: { mouseInteraction: false } },
    state: 'masked',
  },
  { name: 'rr-mask', html: '<input class="rr-mask">', state: 'unmasked' },
  {
    name: 'maskTextSelector',
    html: '<input data-private>',
    options: { maskTextSelector: '[data-private]' },
    state: 'unmasked',
  },
  { name: 'rr-ignore', html: '<input class="rr-ignore">', state: 'unmasked' },
  {
    name: 'ignoreSelector',
    html: '<input data-private>',
    options: { ignoreSelector: '[data-private]' },
    state: 'unmasked',
  },
  { name: 'rr-block', html: '<input class="rr-block">', state: 'blocked' },
  {
    name: 'blockSelector',
    html: '<input data-private>',
    options: { blockSelector: '[data-private]' },
    state: 'blocked',
  },
])(
  'records $state focus and blur with $name',
  ({ html = '<input>', options, state }) => {
    const container = document.createElement('div');
    container.innerHTML = html;
    const input = container.querySelector('input')!;
    document.body.appendChild(container);
    const events: eventWithTime[] = [];
    const stop = record({ ...options, emit: (event) => events.push(event) });

    try {
      input.focus();
      input.blur();

      const interactions = events
        .filter(
          (event) =>
            event.type === EventType.IncrementalSnapshot &&
            (event.data.source === IncrementalSource.FocusInteraction ||
              event.data.source === IncrementalSource.MouseInteraction),
        )
        .map((event) => event.data);
      if (state === 'blocked') {
        expect(interactions).toEqual([]);
        return;
      }
      const masked = state === 'masked';
      const id = record.mirror.getId(input);
      expect(interactions).toEqual([
        {
          source: IncrementalSource.FocusInteraction,
          type: 'focus',
          id,
          masked,
        },
        {
          source: IncrementalSource.FocusInteraction,
          type: 'blur',
          id,
        },
      ]);
    } finally {
      stop?.();
      container.remove();
    }
  },
);

const maskingCases: {
  name: string;
  options: recordOptions<eventWithTime>;
  initial: string[];
  edited: string;
  mutated: string;
}[] = [
  {
    name: 'legacy defaults',
    options: {},
    initial: ['hi', '***'],
    edited: 'edit',
    mutated: 'change',
  },
  {
    name: 'legacy custom masker',
    options: { maskAllInputs: true, maskInputFn: () => '[custom]' },
    initial: ['[custom]', '[custom]'],
    edited: '[custom]',
    mutated: '[custom]',
  },
  {
    name: 'empty privacy object with conflicting legacy settings',
    options: {
      privacy: {},
      maskAllInputs: false,
      maskInputOptions: { text: false, password: false },
      maskInputFn: (text) => text,
    },
    initial: ['***', '********'],
    edited: '***',
    mutated: '***',
  },
  {
    name: 'explicit strong masking',
    options: { privacy: { masking: 'strong' } },
    initial: ['***', '********'],
    edited: '***',
    mutated: '***',
  },
  {
    name: 'per-character masking',
    options: { privacy: { masking: 'per-character' }, maskAllInputs: false },
    initial: ['**', '***'],
    edited: '****',
    mutated: '******',
  },
  {
    name: 'disabled masking with conflicting legacy settings',
    options: { privacy: { masking: false }, maskAllInputs: true },
    initial: ['hi', 'key'],
    edited: 'edit',
    mutated: 'change',
  },
];

it.each(maskingCases)(
  'records snapshots, input events, and mutations with $name',
  async ({ options, initial, edited, mutated }) => {
    const container = document.createElement('div');
    container.innerHTML =
      '<textarea maxlength="3">hi</textarea><input type="password" value="key">';
    const textarea = container.querySelector('textarea')!;
    const password = container.querySelector('input')!;
    document.body.appendChild(container);
    const events: eventWithTime[] = [];
    const stop = record({ ...options, emit: (event) => events.push(event) });

    try {
      expect(events.some(({ type }) => type === EventType.FullSnapshot)).toBe(
        true,
      );
      expect(record.mirror.getMeta(textarea)).toMatchObject({
        attributes: { value: initial[0] },
      });
      expect(record.mirror.getMeta(password)).toMatchObject({
        attributes: { value: initial[1] },
      });

      textarea.value = 'edit';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      textarea.textContent = 'change';
      await Promise.resolve();

      const id = record.mirror.getId(textarea);
      expect(events).toContainEqual(
        expect.objectContaining({
          type: EventType.IncrementalSnapshot,
          data: expect.objectContaining({
            source: IncrementalSource.Input,
            id,
            text: edited,
          }),
        }),
      );
      expect(events).toContainEqual(
        expect.objectContaining({
          type: EventType.IncrementalSnapshot,
          data: expect.objectContaining({
            source: IncrementalSource.Mutation,
            attributes: expect.arrayContaining([
              { id, attributes: { value: mutated } },
            ]),
          }),
        }),
      );
    } finally {
      stop?.();
      container.remove();
    }
  },
);
