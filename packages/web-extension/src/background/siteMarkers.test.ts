// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { record } from 'rrweb';
import type { eventWithTime } from '@rrweb/types';
import type { RecordingKind, SiteMarkers } from '~/types';
import { recordConfigFor } from './sinks';

/** What a real rrweb recorder captures of a page with marked parts. */
function capture(kind: RecordingKind, siteMarkers: SiteMarkers): string {
  document.body.innerHTML = `
    <p>Public text</p>
    <div class="rr-block">Blocked text</div>
    <p class="rr-mask">Masked text</p>
  `;
  const events: eventWithTime[] = [];
  const stop = record({
    ...recordConfigFor(kind, siteMarkers),
    emit: (event) => events.push(event),
  });
  stop?.();
  return JSON.stringify(events);
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('site privacy markers', () => {
  it.each(['offline', 'cloud'] as const)(
    'leave marked parts out of %s recordings by default',
    (kind) => {
      const recorded = capture(kind, 'respect');
      expect(recorded).toContain('Public text');
      expect(recorded).not.toContain('Blocked text');
      expect(recorded).not.toContain('Masked text');
    },
  );

  it.each(['offline', 'cloud'] as const)(
    'record marked parts in %s recordings once the person opts in',
    (kind) => {
      const recorded = capture(kind, 'ignore');
      expect(recorded).toContain('Public text');
      expect(recorded).toContain('Blocked text');
      expect(recorded).toContain('Masked text');
    },
  );

  it('keep Cloud input masking when marked parts are recorded', () => {
    expect(recordConfigFor('cloud', 'ignore')).toMatchObject({
      maskAllInputs: true,
      maskTextSelector: '[contenteditable]:not([contenteditable="false"])',
    });
  });
});
