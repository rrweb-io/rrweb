import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { keepAlive } from './keepAlive';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('calls the browser within every 30 s, also after a failed call, until ended', async () => {
  // Not vi.fn, which would handle the rejection itself.
  let pings = 0;
  const ping = () => {
    pings++;
    return Promise.reject(new Error('no answer'));
  };
  const end = keepAlive(ping);
  await vi.advanceTimersByTimeAsync(29_000);
  expect(pings).toBe(1);
  await vi.advanceTimersByTimeAsync(29_000);
  expect(pings).toBe(2);
  end();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(pings).toBe(2);
});
