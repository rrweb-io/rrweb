/**
 * @vitest-environment jsdom
 */
import { IncrementalSource, MediaInteractions } from '@rrweb/types';
import { vi } from 'vitest';
import { MediaManager } from '../../src/replay/media';

describe('MediaManager', () => {
  beforeEach(() => {
    // not implemented by jsdom
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockReturnValue();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // recordings made before 2.0.0-alpha.13 don't include `loop`
  it.each([
    { html: '<video></video>', loop: false, muted: false },
    { html: '<video loop></video>', loop: true, muted: false },
    { html: '<video muted></video>', loop: false, muted: true },
  ])(
    'uses the attributes of $html when an interaction has no loop or muted',
    ({ html, loop, muted }) => {
      document.body.innerHTML = html;
      const video = document.querySelector('video')!;
      const manager = new MediaManager({
        warn: vi.fn(),
        service: { state: { matches: () => true } },
        speedService: {
          state: { context: { timer: { speed: 1 } } },
          subscribe: vi.fn(),
        },
        emitter: { on: vi.fn(), emit: vi.fn(), off: vi.fn() },
        getCurrentTime: () => 0,
      } as unknown as ConstructorParameters<typeof MediaManager>[0]);

      manager.mediaMutation({
        target: video,
        timeOffset: 0,
        mutation: {
          source: IncrementalSource.MediaInteraction,
          type: MediaInteractions.Pause,
          id: 1,
        },
      });

      expect(video.loop).toBe(loop);
      expect(video.muted).toBe(muted);
    },
  );
});
