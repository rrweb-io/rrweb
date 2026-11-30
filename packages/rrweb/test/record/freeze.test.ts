import { describe, it, expect } from 'vitest';
import { EventType, IncrementalSource } from '@rrweb/types';
import type { eventWithoutTime } from '@rrweb/types';
import { isUserInteraction, heldWhileFrozen } from '../../src/record/freeze';

function incremental(
  source: IncrementalSource,
  extra: Record<string, unknown> = {},
): eventWithoutTime {
  return {
    type: EventType.IncrementalSnapshot,
    data: { source, ...extra } as eventWithoutTime['data'],
  };
}

describe('freeze classification', () => {
  const interactionSources = [
    IncrementalSource.MouseMove,
    IncrementalSource.MouseInteraction,
    IncrementalSource.Scroll,
    IncrementalSource.ViewportResize,
    IncrementalSource.Input,
    IncrementalSource.TouchMove,
    IncrementalSource.Drag,
    IncrementalSource.Selection,
  ];

  const heldSources = [
    IncrementalSource.StyleSheetRule,
    IncrementalSource.StyleDeclaration,
    IncrementalSource.AdoptedStyleSheet,
    IncrementalSource.MediaInteraction,
  ];

  const passThroughSources = [
    IncrementalSource.CanvasMutation,
    IncrementalSource.Font,
    IncrementalSource.Log,
    IncrementalSource.CustomElement,
  ];

  it('treats genuine user input as interaction', () => {
    for (const source of interactionSources) {
      expect(isUserInteraction(incremental(source))).toBe(true);
      expect(heldWhileFrozen(incremental(source))).toBe(false);
    }
  });

  it('does not treat programmatic input as interaction', () => {
    const programmaticInput = incremental(IncrementalSource.Input, {
      userTriggered: false,
    });
    expect(isUserInteraction(programmaticInput)).toBe(false);
    expect(heldWhileFrozen(programmaticInput)).toBe(false);
  });

  it('does not treat background DOM sources as interaction', () => {
    for (const source of [
      IncrementalSource.Mutation,
      ...heldSources,
      ...passThroughSources,
    ]) {
      expect(isUserInteraction(incremental(source))).toBe(false);
    }
  });

  it('holds background style and media events while frozen', () => {
    for (const source of heldSources) {
      expect(heldWhileFrozen(incremental(source))).toBe(true);
    }
  });

  it('does not hold mutations or events with their own buffer', () => {
    for (const source of [
      IncrementalSource.Mutation,
      ...passThroughSources,
      ...interactionSources,
    ]) {
      expect(heldWhileFrozen(incremental(source))).toBe(false);
    }
  });

  it('ignores non-incremental events', () => {
    const custom: eventWithoutTime = {
      type: EventType.Custom,
      data: { tag: 'x', payload: {} },
    };
    const meta: eventWithoutTime = {
      type: EventType.Meta,
      data: { href: '', width: 0, height: 0 },
    };
    for (const event of [custom, meta]) {
      expect(isUserInteraction(event)).toBe(false);
      expect(heldWhileFrozen(event)).toBe(false);
    }
  });
});
