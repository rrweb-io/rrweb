import type { Session, SessionSource } from '~/types';

/** A non-empty string, as every stored or received identifier must be. */
export const filled = (value: unknown): value is string =>
  typeof value === 'string' && value !== '';

/**
 * How a session was recorded. Sessions stored before Cloud mode have no
 * `recordedAs`; they may have been imported, so their masking is unknown.
 */
export const recordingKindOf = (
  session: Pick<Session, 'recordedAs'>,
): SessionSource => session.recordedAs ?? 'unknown';

/** 2.4.2 could store a blank name, and the name is the link to the session. */
export const sessionTitle = (session: Pick<Session, 'name'>): string =>
  session.name.trim() || 'Untitled session';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

export function formatTime(ms: number): string {
  if (ms <= 0) {
    return '00:00';
  }
  const hour = Math.floor(ms / HOUR);
  ms = ms % HOUR;
  const minute = Math.floor(ms / MINUTE);
  ms = ms % MINUTE;
  const second = Math.floor(ms / SECOND);
  if (hour) {
    return `${padZero(hour)}:${padZero(minute)}:${padZero(second)}`;
  }
  return `${padZero(minute)}:${padZero(second)}`;
}

function padZero(num: number, len = 2): string {
  let str = String(num);
  const threshold = Math.pow(10, len - 1);
  if (num < threshold) {
    while (String(threshold).length > str.length) {
      str = `0${num}`;
    }
  }
  return str;
}
