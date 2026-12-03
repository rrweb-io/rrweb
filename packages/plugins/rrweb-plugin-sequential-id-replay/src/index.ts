import type { SequentialIdOptions } from '@rrweb/rrweb-plugin-sequential-id-record';
import type { ReplayPlugin } from 'rrweb';
import type { eventWithTime } from '@rrweb/types';

type Options = Pick<SequentialIdOptions, 'key'> & {
  /**
   * The highest id the first event may have. Defaults to 1, so a recording
   * that counts from 0 and one that counts from 1 both pass. Later events
   * must each be one more than the event before.
   */
  start?: number;
  warnOnMissingId: boolean;
};

const defaultOptions: Options = {
  key: '_sid',
  warnOnMissingId: true,
};

export const getReplaySequentialIdPlugin: (
  options?: Partial<Options>,
) => ReplayPlugin = (options) => {
  const { key, start, warnOnMissingId } = options
    ? Object.assign({}, defaultOptions, options)
    : defaultOptions;
  const maxFirstId = start ?? 1;
  let currentId: number | undefined;

  return {
    handler(event: eventWithTime) {
      if (key in event) {
        const id = (event as unknown as Record<string, number>)[key];
        if (currentId === undefined) {
          if (id <= maxFirstId) {
            currentId = id + 1;
          } else {
            console.error(
              `[sequential-id-plugin]: expect the first id to be at most "${maxFirstId}", but got "${id}"`,
            );
          }
        } else if (id !== currentId) {
          console.error(
            `[sequential-id-plugin]: expect to get an id with value "${currentId}", but got "${id}"`,
          );
        } else {
          currentId++;
        }
      } else if (warnOnMissingId) {
        console.warn(
          `[sequential-id-plugin]: failed to get id in key: "${key}"`,
        );
      }
    },
  };
};
