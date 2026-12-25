import { afterEach, describe, expect, it, vi } from 'vitest';
import type { eventWithTime } from '@rrweb/types';
import { getReplaySequentialIdPlugin } from '../src';

function errorsFor(
  ids: number[],
  options?: Parameters<typeof getReplaySequentialIdPlugin>[0],
) {
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const plugin = getReplaySequentialIdPlugin(options);
  const key = options?.key ?? '_sid';
  for (const id of ids) {
    plugin.handler?.(
      {
        type: 5,
        data: {},
        timestamp: 1,
        [key]: id,
      } as unknown as eventWithTime,
      false,
      {} as never,
    );
  }
  const count = error.mock.calls.length;
  error.mockRestore();
  return count;
}

describe('sequential id replay plugin', () => {
  afterEach(() => vi.restoreAllMocks());

  it('accepts a recording that counts from 0 or from 1 by default', () => {
    expect(errorsFor([0, 1, 2])).toBe(0);
    expect(errorsFor([1, 2, 3])).toBe(0);
  });

  it('reports a first id above start', () => {
    expect(errorsFor([2, 3])).toBe(2);
    expect(errorsFor([2, 3], { start: 2 })).toBe(0);
    expect(errorsFor([1, 2], { start: 0 })).toBe(2);
  });

  it('reports a gap or a repeat after the first event', () => {
    expect(errorsFor([0, 2])).toBe(1);
    expect(errorsFor([0, 1, 1])).toBe(1);
  });
});
