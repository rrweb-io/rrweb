export type Panel = 'speed' | 'zoom' | 'settings' | 'download' | 'more';

/**
 * The toolbar's open panel. A panel the pointer opened closes when the
 * pointer leaves it; a pinned one stays open until dismissed.
 */
export type PanelState =
  | { kind: 'closed' }
  | { kind: 'hover' | 'pinned'; panel: Panel };

// The slider's own keys move it. Inside a closed shadow root, page
// shortcuts cannot see that the key came from a slider, so stop it here.
export function keepSliderKeys(event: KeyboardEvent) {
  if (/^(Arrow|Home$|End$|Page)/.test(event.key)) event.stopPropagation();
}
