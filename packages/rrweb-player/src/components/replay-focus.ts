import { getContext, setContext } from 'svelte';

const key = Symbol('rr-replay-focus');

/** Whether the replay is moving focus to a recorded field right now. */
type ReplayFocusMoving = () => boolean;

export const provideReplayFocus = (moving: ReplayFocusMoving) =>
  setContext(key, moving);

/**
 * Whether a blur came from the replay moving focus to a recorded field. The
 * viewer did not move focus then, so popups stay open. Focus moving into the
 * replay names no related target. Outside a player the replay never does.
 */
export function replayTookFocus(): (event: FocusEvent) => boolean {
  const moving = getContext<ReplayFocusMoving | undefined>(key);
  return (event) => event.relatedTarget === null && !!moving?.();
}
