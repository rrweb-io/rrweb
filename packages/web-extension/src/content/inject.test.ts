// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { recordConfigFor } from '~/background/sinks';
import { MessageName } from '~/types';

const rrweb = vi.hoisted(() => ({
  /** One stop function per record() call, in call order. */
  stops: [] as ReturnType<typeof vi.fn>[],
  /** rrweb catches its own startup errors and returns nothing. */
  fails: false,
  /** The last run's emit, which rrweb may still call after it stops. */
  emit: undefined as unknown as (event: object) => void,
  /** The last run's options. */
  options: {} as object,
}));

vi.mock('rrweb', () => ({
  record: (options: { emit: (event: object) => void }) => {
    rrweb.emit = options.emit;
    rrweb.options = options;
    if (rrweb.fails) return undefined;
    const stop = vi.fn();
    rrweb.stops.push(stop);
    return stop;
  },
}));

/** A message from the content script, as the page script receives it. */
const fromContentScript = (data: object) =>
  window.dispatchEvent(new MessageEvent('message', { data, source: window }));

describe('the page script', () => {
  it('records once at most: a newer start replaces the running recording', async () => {
    await import('./inject');
    fromContentScript({ message: MessageName.StartRecord, token: 'a' });
    expect(rrweb.stops).toHaveLength(1);
    expect(rrweb.stops[0]).not.toHaveBeenCalled();
    fromContentScript({ message: MessageName.StartRecord, token: 'b' });
    expect(rrweb.stops).toHaveLength(2);
    expect(rrweb.stops[0]).toHaveBeenCalledOnce();
    expect(rrweb.stops[1]).not.toHaveBeenCalled();
    fromContentScript({ message: MessageName.StopRecord });
    expect(rrweb.stops[1]).toHaveBeenCalledOnce();
  });

  it('records with the masking options the background sent', async () => {
    vi.resetModules();
    await import('./inject');
    const config = recordConfigFor('cloud', 'respect');
    fromContentScript({ message: MessageName.StartRecord, token: 'm', config });
    expect(config.maskAllInputs).toBe(true);
    expect(rrweb.options).toMatchObject(config);
    fromContentScript({ message: MessageName.StopRecord });
  });

  it('ignores a start without a token, as the 2.4.2 content script sends', async () => {
    await import('./inject');
    window.postMessage = vi.fn();
    const before = rrweb.stops.length;
    vi.resetModules();
    await import('./inject');
    fromContentScript({ message: MessageName.StartRecord, config: {} });
    expect(rrweb.stops).toHaveLength(before);
    fromContentScript({ message: MessageName.StartRecord, token: 'c' });
    expect(rrweb.stops).toHaveLength(before + 1);
    fromContentScript({ message: MessageName.StopRecord });
  });

  it('confirms a start only if rrweb is recording', async () => {
    const posted = vi.fn();
    window.postMessage = posted;
    const confirmations = () =>
      posted.mock.calls.filter(
        ([data]) =>
          (data as { message: string }).message === MessageName.RecordStarted,
      );
    vi.resetModules();
    await import('./inject');
    rrweb.fails = true;
    fromContentScript({ message: MessageName.StartRecord, token: 'd' });
    expect(confirmations()).toHaveLength(0);
    rrweb.fails = false;
    fromContentScript({ message: MessageName.StartRecord, token: 'd' });
    expect(confirmations()).toHaveLength(1);
    // It names the start it answers.
    expect(confirmations()[0][0]).toMatchObject({ token: 'd' });
    fromContentScript({ message: MessageName.StopRecord });
  });

  it('sends nothing for a run that stopped', async () => {
    const posted = vi.fn();
    window.postMessage = posted;
    vi.resetModules();
    await import('./inject');
    fromContentScript({ message: MessageName.StartRecord, token: 'e' });
    const events = () =>
      posted.mock.calls.filter(
        ([data]) =>
          (data as { message: string }).message === MessageName.EmitEvent,
      );
    rrweb.emit({ timestamp: 1 });
    expect(events()).toHaveLength(1);
    fromContentScript({ message: MessageName.StopRecord });
    rrweb.emit({ timestamp: 2 });
    expect(events()).toHaveLength(1);
  });
});
