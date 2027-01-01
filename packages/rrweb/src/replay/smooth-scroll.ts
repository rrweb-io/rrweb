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
import { findEventIndex } from './machine';

/** Scrolls further apart than this are not joined by a glide. */
export const MAX_GLIDE_MS = 400;
/** How long the page gets to settle before its positions are checked. */
const CHECK_DELAY_MS = 200;

/** Changes that can move the page or limit how far it scrolls. */
const RESIZING_SOURCES = [
  IncrementalSource.Mutation,
  IncrementalSource.ViewportResize,
  IncrementalSource.StyleSheetRule,
  IncrementalSource.StyleDeclaration,
  IncrementalSource.AdoptedStyleSheet,
  IncrementalSource.Font,
];

type Scroll = {
  t: number;
  x: number;
  y: number;
  /** The target may be elsewhere or on its way, so the next glide moves it. */
  unplaced?: boolean;
  /** At the top because it was moved, so no glide starts here. */
  reset?: boolean;
};

const scrollOf = (e: eventWithTime): scrollData | undefined =>
  e.type === EventType.IncrementalSnapshot &&
  e.data.source === IncrementalSource.Scroll
    ? e.data
    : undefined;

/** The id that scrolls of a node are recorded under: a page's is its document. */
const scrollId = (
  node: serializedNodeWithId | undefined,
  parentId: number,
): number | undefined =>
  node?.type === NodeType.Element && node.tagName === 'html'
    ? parentId
    : node?.id;

/** The next scroll of a target that a glide starting at t should reach. */
export function nextScroll(
  events: eventWithTime[],
  id: number,
  t: number,
  isStallMarker: (event: eventWithTime) => boolean = () => false,
  played = t,
): Scroll | undefined {
  if (played - t >= MAX_GLIDE_MS) return;
  for (let i = findEventIndex(events, t); i < events.length; i++) {
    const e = events[i];
    if (isStallMarker(e) || e.timestamp - t > MAX_GLIDE_MS) return;
    if (e.timestamp <= t) continue;
    if (
      // a new page reuses node ids
      e.type === EventType.FullSnapshot ||
      // a click can cause a jump, which should not start before it
      (e.type === EventType.IncrementalSnapshot &&
        e.data.source === IncrementalSource.MouseInteraction &&
        e.data.type === MouseInteractions.Click) ||
      // moving an element or replacing a page's root resets its scroll
      (e.type === EventType.IncrementalSnapshot &&
        e.data.source === IncrementalSource.Mutation &&
        (e.data.adds?.some(
          (add) => scrollId(add?.node, add?.parentId) === id,
        ) ||
          e.data.removes?.some((removed) => removed?.id === id)))
    )
      return;
    const d = scrollOf(e);
    // an older one arrived too late to be applied
    if (d?.id === id && e.timestamp > played)
      return { t: e.timestamp, x: d.x, y: d.y };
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
  /** Scrolls before this time were applied, or arrived too late for that. */
  private played = 0;
  private raf: number | null = null;
  private timeout: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private replayer: Replayer,
    private isStallMarker: (event: eventWithTime) => boolean,
  ) {
    replayer.on(ReplayerEvents.FullsnapshotRebuilded, (event) => {
      this.clear();
      if (!replayer.config.smoothScroll) return;
      const e = event as fullSnapshotEvent & { timestamp: number };
      const { initialOffset: offset } = e.data;
      this.trackSnapshot(e.data.node, e.data.node.id, e.timestamp);
      // Last, so it overrides the body, which a page in quirks mode scrolls.
      // Some recordings leave it out.
      if (offset)
        this.track(e.data.node.id, {
          t: e.timestamp,
          x: offset.left,
          y: offset.top,
        });
    });
    // a seek ended, and the page may have grown since a scroll was applied
    replayer.on(ReplayerEvents.Flush, () => {
      this.played = replayer.service.state.context.baselineTime;
      this.unplace();
    });
    // no tick follows a pause or a stall
    replayer.on(ReplayerEvents.Pause, this.update);
    replayer.on(ReplayerEvents.StallStart, this.update);
    // an event that arrives while paused can change where a glide stops
    replayer.on(ReplayerEvents.EventsUpdated, this.update);
    replayer.on(ReplayerEvents.Destroy, () => this.clear());
  }

  /**
   * Whether this class moves the target. A page the viewer can scroll is left
   * to them, and a scroll-snap container cannot rest between its snap points.
   * The body of a page in quirks mode scrolls the page, which is its document.
   */
  drives(target: Node | null | undefined): target is Document | Element {
    const { config, iframe } = this.replayer;
    if (
      config.smoothScroll !== true ||
      iframe.style.pointerEvents === 'auto' ||
      !target ||
      target === target.ownerDocument?.scrollingElement
    )
      return false;
    const el = isDocument(target) ? target.documentElement : target;
    // null in an iframe that was removed
    const view = viewOf(target);
    return (
      !!view &&
      el?.nodeType === Node.ELEMENT_NODE &&
      ['', 'none'].includes(
        view.getComputedStyle(el as Element).scrollSnapType ?? '',
      )
    );
  }

  /** Elements that were already scrolled when the page or iframe was recorded. */
  private trackSnapshot(
    node: serializedNodeWithId,
    parentId: number,
    t: number,
  ) {
    if (node.type === NodeType.Element) {
      // some recordings leave out empty attributes
      const { rr_scrollLeft: x, rr_scrollTop: y } = node.attributes ?? {};
      if (x || y)
        this.track(scrollId(node, parentId) as number, {
          t,
          x: Number(x ?? 0),
          y: Number(y ?? 0),
        });
    }
    if ('childNodes' in node)
      for (const child of node.childNodes ?? [])
        if (child) this.trackSnapshot(child, node.id, t);
  }

  private track(id: number, scroll: Scroll) {
    this.scrolls.set(id, { ...scroll, unplaced: true });
    this.update();
    this.scheduleCheck();
  }

  /** Glides once, for a paused replay, which has no ticks. */
  private update = () => {
    if (this.scrolls.size) this.raf ??= requestAnimationFrame(this.glide);
  };

  clear() {
    this.scrolls.clear();
    this.cancelUpdate();
    if (this.timeout) clearTimeout(this.timeout);
    this.timeout = null;
  }

  private cancelUpdate() {
    if (this.raf !== null) cancelAnimationFrame(this.raf);
    this.raf = null;
  }

  /** Takes note of an event before it plays, as its handlers can seek. */
  cast(e: eventWithTime) {
    const { config, service } = this.replayer;
    const { baselineTime } = service.state.context;
    // mouse moves are played before their timestamp, which the delay includes
    const time = e.delay === undefined ? e.timestamp : baselineTime + e.delay;
    this.played = Math.max(this.played, time);
    if (!config.smoothScroll || e.type !== EventType.IncrementalSnapshot)
      return;
    const d = scrollOf(e);
    if (d) return this.track(d.id, { t: e.timestamp, x: d.x, y: d.y });
    // moving an element or replacing a page's root resets its scroll
    if (e.data.source === IncrementalSource.Mutation)
      for (const add of e.data.adds ?? []) {
        // a damaged recording may leave out any of these
        if (!add?.node) continue;
        const { node, parentId } = add;
        const id = scrollId(node, parentId) as number;
        if (this.scrolls.has(id))
          this.track(id, { t: e.timestamp, x: 0, y: 0, reset: true });
        this.trackSnapshot(node, parentId, e.timestamp);
      }
    if (RESIZING_SOURCES.includes(e.data.source)) this.scheduleCheck();
  }

  /** Runs on each frame, once the events that are due were applied. */
  tick() {
    this.played = this.now();
    this.glide();
  }

  /** Moves each target to where it belongs. */
  private glide = () => {
    this.cancelUpdate();
    for (const [id, scroll] of this.scrolls) {
      if (!scroll.unplaced && this.now() - scroll.t > MAX_GLIDE_MS) continue;
      const node = this.node(id);
      const target = this.drives(node) ? node : null;
      const position = target ? this.positionOf(id, scroll) : scroll;
      if (target && (position !== scroll || scroll.unplaced))
        moveTo(target, position);
      // an iframe can be added after its page
      scroll.unplaced = !node || position !== scroll;
    }
  };

  private now() {
    const { service, timer } = this.replayer;
    return service.state.context.baselineTime + timer.timeOffset;
  }

  /** Where the target belongs now: at its last scroll or on its way to the next. */
  private positionOf(id: number, from: Scroll) {
    const { events } = this.replayer.service.state.context;
    if (from.reset) return from;
    // One at that very time may still have to be applied. The timer compares
    // times in another way, and can differ by a rounding error.
    const before = this.played - 1;
    const to = nextScroll(events, id, from.t, this.isStallMarker, before);
    if (!to) return from;
    const u = Math.min(1, Math.max(0, (this.now() - from.t) / (to.t - from.t)));
    return {
      x: from.x + (to.x - from.x) * u,
      y: from.y + (to.y - from.y) * u,
    };
  }

  /** Moves every target back to where it belongs, once the page has settled. */
  scheduleCheck = () => {
    if (!this.timeout && this.scrolls.size)
      this.timeout = setTimeout(this.check, CHECK_DELAY_MS);
  };

  private check = () => {
    this.timeout = null;
    this.unplace();
    this.glide();
    for (const id of this.scrolls.keys()) {
      const node = this.node(id);
      if (!node) continue;
      this.listen(node.ownerDocument ?? (node as Document));
      // a load event does not leave a shadow root
      node.getRootNode().addEventListener('load', this.scheduleCheck, true);
    }
  };

  /** Has the next glide move every target, wherever it is now. */
  private unplace() {
    for (const scroll of this.scrolls.values()) scroll.unplaced = true;
  }

  /** Checks again once resources load. Adding a listener twice does nothing. */
  private listen(doc: Document | null) {
    // load does not bubble, so listen in the capture phase
    doc?.addEventListener('load', this.scheduleCheck, true);
    doc?.fonts?.addEventListener('loadingdone', this.scheduleCheck);
    // an iframe can change size when the page around it loads
    doc?.defaultView?.addEventListener('resize', this.scheduleCheck);
    // the page may have changed size while it was animated
    doc?.addEventListener('transitionend', this.scheduleCheck);
    doc?.addEventListener('animationend', this.scheduleCheck);
  }

  /** The node, unless it was removed or its iframe navigated. */
  private node(id: number) {
    const mirror = this.replayer.getMirror();
    const node = mirror.getNode(id);
    // an iframe that navigates keeps its document, under a new id
    return mirror.getId(node) === id && node?.isConnected ? node : null;
  }
}

const isDocument = (node: Node): node is Document =>
  node.nodeType === Node.DOCUMENT_NODE;

const viewOf = (node: Node) =>
  (isDocument(node) ? node : node.ownerDocument)?.defaultView;

const moveTo = (
  target: Document | Element,
  { x, y }: { x: number; y: number },
) => {
  const to = { left: x, top: y, behavior: 'instant' } as const;
  if (isDocument(target)) target.defaultView?.scrollTo(to);
  // a form can have a control that is named scrollTo
  else
    (Element.prototype.scrollTo as (to: ScrollToOptions) => void).call(
      target,
      to,
    );
};
