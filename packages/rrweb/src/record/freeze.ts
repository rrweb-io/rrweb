import { EventType, IncrementalSource } from '@rrweb/types';
import type { eventWithoutTime } from '@rrweb/types';

export const userInteractionSources = [
  IncrementalSource.MouseMove,
  IncrementalSource.MouseInteraction,
  IncrementalSource.Scroll,
  IncrementalSource.ViewportResize,
  IncrementalSource.Input,
  IncrementalSource.TouchMove,
  IncrementalSource.Drag,
  IncrementalSource.Selection,
] as const;

const userInteractionSourceSet: ReadonlySet<IncrementalSource> = new Set(
  userInteractionSources,
);

export const frozenHeldSources = [
  IncrementalSource.StyleSheetRule,
  IncrementalSource.StyleDeclaration,
  IncrementalSource.AdoptedStyleSheet,
  IncrementalSource.MediaInteraction,
] as const;

const frozenHeldSourceSet: ReadonlySet<IncrementalSource> = new Set(
  frozenHeldSources,
);

export function isUserInteraction(event: eventWithoutTime): boolean {
  if (event.type !== EventType.IncrementalSnapshot) return false;
  const data = event.data as {
    source: IncrementalSource;
    userTriggered?: boolean;
  };
  if (data.userTriggered === false) return false;
  return userInteractionSourceSet.has(data.source);
}

export function heldWhileFrozen(event: eventWithoutTime): boolean {
  if (event.type !== EventType.IncrementalSnapshot) return false;
  return frozenHeldSourceSet.has(event.data.source);
}
