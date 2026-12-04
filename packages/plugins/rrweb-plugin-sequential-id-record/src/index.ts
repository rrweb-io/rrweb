import type { RecordPlugin, eventWithTime } from '@rrweb/types';

export type SequentialIdOptions = {
  /** The event property that holds the id. */
  key: string;
  /** The id of the first event. Defaults to 1. */
  start?: number;
  /**
   * Keeps the next id in `sessionStorage` under this name, so the count
   * carries on after a page load in the same tab. Remove the item to start
   * the count again. Unset, the count lives in memory only.
   *
   * If storage cannot be read or written, the next page load counts again
   * from `start` or from the last id that was stored, so it repeats ids the
   * earlier page already used.
   */
  storageKey?: string;
  /** Events this returns true for pass through without an id. */
  skip?: (event: eventWithTime) => boolean;
};

const defaultOptions: SequentialIdOptions & { start: number } = {
  key: '_sid',
  start: 1,
};

export const PLUGIN_NAME = 'rrweb/sequential-id@1';

export const getRecordSequentialIdPlugin: (
  options?: Partial<SequentialIdOptions>,
) => RecordPlugin = (options) => {
  const _options = options
    ? Object.assign({}, defaultOptions, options)
    : defaultOptions;
  let next = _options.start;

  return {
    name: PLUGIN_NAME,
    eventProcessor(event) {
      if (_options.skip?.(event)) return event;
      if (_options.storageKey) {
        try {
          const stored = Number(sessionStorage.getItem(_options.storageKey));
          if (stored > next) next = stored;
          sessionStorage.setItem(_options.storageKey, String(next + 1));
        } catch {
          // The count goes on in memory. The next page load cannot see it, so
          // it repeats ids this page used.
        }
      }
      Object.assign(event, {
        [_options.key]: next++,
      });
      return event;
    },
    options: _options,
  };
};
