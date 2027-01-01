import {
  EventType,
  IncrementalSource,
  MouseInteractions,
  NodeType,
  ReplayerEvents,
} from '@rrweb/types';
import type {
  eventWithTime,
  fullSnapshotEvent,
  scrollData,
  serializedNodeWithId,
} from '@rrweb/types';
import type { Replayer } from './index';

/** Scrolls further apart than this are not joined by a glide. */
export const MAX_GLIDE_MS = 400;
/** How long the page gets to settle before its positions are checked. */
const CHECK_DELAY_MS = 200;

type Scroll = { t: number; x: number; y: number };

const scrollOf = (e: eventWithTime): scrollData | undefined =>
  e.type === EventType.IncrementalSnapshot &&
  e.data.source === IncrementalSource.Scroll
    ? e.data
    : undefined;

/** The next scroll of a target that a glide starting at t should reach. */
export function nextScroll(
  events: eventWithTime[],
  id: number,
  t: number,
): Scroll | undefined {
  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (events[mid].timestamp <= t) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < events.length; i++) {
    const e = events[i];
    if (
      e.timestamp - t > MAX_GLIDE_MS ||
      // a new page reuses node ids
      e.type === EventType.FullSnapshot ||
      // a click can cause a jump, which should not start before it
      (e.type === EventType.IncrementalSnapshot &&
        e.data.source === IncrementalSource.MouseInteraction &&
        e.data.type === MouseInteractions.Click)
    )
      return;
    const d = scrollOf(e);
    if (d?.id === id) return { t: e.timestamp, x: d.x, y: d.y };
  }
}

/**
 * Drives the smoothScroll option: glides between recorded scrolls while
 * playing, and restores recorded positions that the page could not reach or
 * moved away from while its images, fonts and stylesheets loaded.
 */
export class SmoothScroll {
  /** The last recorded position of each target. */
  private scrolls = new Map<number, Scroll>();
  /** Some position is out of reach until the page changes. */
  private short = false;
  private raf: number | null = null;
  private timeout: ReturnType<typeof setTimeout> | null = null;

  constructor(private replayer: Replayer) {
    replayer.on(ReplayerEvents.FullsnapshotRebuilded, (event) => {
      this.clear();
      if (!replayer.config.smoothScroll) return;
      const e = event as fullSnapshotEvent & { timestamp: number };
      const { left: x, top: y } = e.data.initialOffset;
      this.trackSnapshot(e.data.node, e.timestamp);
      this.track(e.data.node.id, { t: e.timestamp, x, y });
      this.listen(replayer.iframe.contentDocument);
    });
    replayer.on(ReplayerEvents.EventCast, (event) => {
      const e = event as eventWithTime;
      if (
        !replayer.config.smoothScroll ||
        e.type !== EventType.IncrementalSnapshot
      )
        return;
      const d = scrollOf(e);
      if (d) return this.track(d.id, { t: e.timestamp, x: d.x, y: d.y });
      // moving an element in the page resets its scroll
      if (e.data.source === IncrementalSource.Mutation)
        for (const { node } of e.data.adds) this.scrolls.delete(node.id);
      if (this.short) this.scheduleCheck();
    });
    // playback started or stopped, or the next scroll of a live replay arrived
    replayer.on(ReplayerEvents.StateChange, this.glide);
    replayer.on(ReplayerEvents.EventsUpdated, this.glide);
  }

  /**
   * Whether this class moves the target. A page the viewer can scroll is left
   * to them, and a scroll-snap container cannot rest between its snap points.
   */
  drives(target: Node | null | undefined) {
    const { config, iframe } = this.replayer;
    const el = scroller(target);
    return (
      config.smoothScroll === true &&
      iframe.style.pointerEvents !== 'auto' &&
      !!el &&
      ['', 'none'].includes(
        el.ownerDocument.defaultView?.getComputedStyle(el).scrollSnapType ?? '',
      )
    );
  }

  /** Elements that were already scrolled when the snapshot was taken. */
  private trackSnapshot(node: serializedNodeWithId, t: number) {
    if (node.type === NodeType.Element) {
      const { rr_scrollLeft: x, rr_scrollTop: y } = node.attributes;
      const el = this.replayer.getMirror().getNode(node.id);
      // the page itself is tracked by its document
      if ((x || y) && el !== el?.ownerDocument?.scrollingElement)
        this.track(node.id, { t, x: Number(x ?? 0), y: Number(y ?? 0) });
    }
    if ('childNodes' in node)
      for (const child of node.childNodes) this.trackSnapshot(child, t);
  }

  private track(id: number, scroll: Scroll) {
    this.scrolls.set(id, scroll);
    this.glide();
    this.scheduleCheck();
  }

  private clear() {
    this.scrolls.clear();
    this.short = false;
    if (this.timeout) clearTimeout(this.timeout);
    this.timeout = null;
  }

  private glide = () => {
    if (this.raf === null && this.scrolls.size)
      this.raf = requestAnimationFrame(this.frame);
  };

  private frame = () => {
    this.raf = null;
    if (!this.replayer.config.smoothScroll) return this.clear();
    const { timer } = this.replayer;
    for (const [id, scroll] of this.scrolls) {
      if (this.now() - scroll.t > MAX_GLIDE_MS) continue;
      // otherwise paused, or a live replay with no next scroll yet
      if (timer.hasUpcomingActions()) this.glide();
      const el = this.target(id);
      const position = this.positionOf(id, scroll);
      if (el && position !== scroll) moveTo(el, position);
    }
  };

  private now() {
    const { service, timer } = this.replayer;
    return service.state.context.baselineTime + timer.timeOffset;
  }

  /** Where the target belongs now: at its last scroll or on its way to the next. */
  private positionOf(id: number, from: Scroll) {
    const { state } = this.replayer.service;
    const to = nextScroll(state.context.events, id, from.t);
    // a stall holds back scrolls before the current time
    if (!to || state.matches('stalled')) return from;
    const u = Math.min(1, Math.max(0, (this.now() - from.t) / (to.t - from.t)));
    return {
      x: from.x + (to.x - from.x) * u,
      y: from.y + (to.y - from.y) * u,
    };
  }

  private scheduleCheck = () => {
    if (!this.timeout && this.scrolls.size)
      this.timeout = setTimeout(this.check, CHECK_DELAY_MS);
  };

  private check = () => {
    this.timeout = null;
    this.short = false;
    for (const [id, scroll] of this.scrolls) {
      const el = this.target(id);
      if (!el) continue;
      const position = this.positionOf(id, scroll);
      if (!isAt(el, position)) moveTo(el, position);
      if (!isAt(el, position)) this.short = true;
      this.listen(el.ownerDocument);
    }
  };

  /** Checks again once resources load. Adding a listener twice does nothing. */
  private listen(doc: Document | null) {
    // load does not bubble, so listen in the capture phase
    doc?.addEventListener('load', this.scheduleCheck, true);
    doc?.fonts?.addEventListener('loadingdone', this.scheduleCheck);
  }

  private target(id: number) {
    const node = this.replayer.getMirror().getNode(id);
    return this.drives(node) ? scroller(node) : null;
  }
}

const scroller = (node: Node | null | undefined) =>
  node?.nodeType === Node.DOCUMENT_NODE
    ? (node as Document).scrollingElement
    : (node as Element | null | undefined);

const isAt = (el: Element, { x, y }: { x: number; y: number }) =>
  Math.abs(el.scrollLeft - x) <= 1 && Math.abs(el.scrollTop - y) <= 1;

const moveTo = (el: Element, { x, y }: { x: number; y: number }) =>
  el.scrollTo({ left: x, top: y, behavior: 'instant' });
