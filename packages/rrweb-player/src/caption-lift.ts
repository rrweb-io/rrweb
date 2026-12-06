import type { CaptionSet } from './annotations';

/** A raised caption is named by its start, so a different caption resets it. */
export type CaptionLift =
  | { kind: 'normal' }
  | { kind: 'raised'; caption: number };

export function nextCaptionLift(
  current: CaptionLift,
  shown: CaptionSet | undefined,
  covered: boolean,
  liftable: boolean,
): CaptionLift {
  if (!shown || !liftable) return { kind: 'normal' };
  if (current.kind === 'raised' && current.caption === shown.start)
    return current;
  return covered
    ? { kind: 'raised', caption: shown.start }
    : { kind: 'normal' };
}
