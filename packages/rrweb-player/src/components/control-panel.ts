export type Panel =
  | 'speed'
  | 'settings'
  | 'tracks'
  | 'download'
  | 'chapters'
  | 'more';

/**
 * The toolbar's one open popup: a control's panel, or when the recording
 * started, which opens from the time. One the pointer opened closes when the
 * pointer leaves it; a pinned one stays open until dismissed.
 */
export type PanelState =
  | { kind: 'closed' }
  | { kind: 'hover' | 'pinned'; panel: Panel | 'time' };

// The slider's own keys move it. Inside a closed shadow root, page
// shortcuts cannot see that the key came from a slider, so stop it here.
export function keepSliderKeys(event: KeyboardEvent) {
  if (/^(Arrow|Home$|End$|Page)/.test(event.key)) event.stopPropagation();
}
