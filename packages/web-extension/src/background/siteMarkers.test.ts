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
      maskTextSelector:
        '[contenteditable]:not([contenteditable="false"]), :read-write',
    });
  });

  it('keep what sites copy into hidden fields out of Cloud recordings', async () => {
    document.body.innerHTML = '<input type="hidden" value="typed before">';
    const field = document.querySelector('input')!;
    const events: eventWithTime[] = [];
    const stop = record({
      ...recordConfigFor('cloud', 'ignore'),
      emit: (event) => events.push(event),
    });
    field.value = 'typed later';
    field.setAttribute('value', 'typed later');
    field.dispatchEvent(new Event('input', { bubbles: true }));
    document.body.insertAdjacentHTML(
      'beforeend',
      '<p>Still recorded</p><input type="hidden" value="typed in a new one"><datalist><option value="typed suggestion"></datalist>',
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    stop?.();
    const recorded = JSON.stringify(events);
    expect(recorded).toContain('Still recorded');
    expect(recorded).not.toContain('typed');
  });

  it('keep chosen file names and rich text out of Cloud recordings', () => {
    document.body.innerHTML =
      '<p>Still recorded</p><div contenteditable><b>typed</b></div><input type="file">';
    const field = document.querySelector('input')!;
    Object.defineProperty(field, 'value', { value: 'typed.pdf' });
    const events: eventWithTime[] = [];
    const stop = record({
      ...recordConfigFor('cloud', 'ignore'),
      emit: (event) => events.push(event),
    });
    field.dispatchEvent(new Event('change', { bubbles: true }));
    stop?.();
    const recorded = JSON.stringify(events);
    expect(recorded).toContain('Still recorded');
    expect(recorded).not.toContain('typed');
  });
});
