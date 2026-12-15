export type Panel =
  | 'speed'
  | 'settings'
  | 'tracks'
  | 'download'
  | 'chapters'
  | 'more';

/**
 * The toolbar's open panel. A panel the pointer opened closes when the
 * pointer leaves it; a pinned one stays open until dismissed.
 */
export type PanelState =
  | { kind: 'closed' }
  | { kind: 'hover' | 'pinned'; panel: Panel };
