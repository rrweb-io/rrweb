import { EventType, IncrementalSource } from '@rrweb/types';
import type { eventWithoutTime } from '@rrweb/types';

const userInteractionSources: ReadonlySet<IncrementalSource> = new Set([
  IncrementalSource.MouseMove,
  IncrementalSource.MouseInteraction,
  IncrementalSource.Scroll,
  IncrementalSource.ViewportResize,
  IncrementalSource.Input,
  IncrementalSource.TouchMove,
  IncrementalSource.Drag,
  IncrementalSource.Selection,
]);

const frozenHeldSources: ReadonlySet<IncrementalSource> = new Set([
  IncrementalSource.StyleSheetRule,
  IncrementalSource.StyleDeclaration,
  IncrementalSource.AdoptedStyleSheet,
  IncrementalSource.MediaInteraction,
]);

export function isUserInteraction(event: eventWithoutTime): boolean {
  if (event.type !== EventType.IncrementalSnapshot) return false;
  return userInteractionSources.has(event.data.source);
}

export function queueWhileFrozen(event: eventWithoutTime): boolean {
  if (event.type !== EventType.IncrementalSnapshot) return false;
  return frozenHeldSources.has(event.data.source);
}
