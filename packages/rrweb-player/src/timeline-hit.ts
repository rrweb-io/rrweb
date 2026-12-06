export function pathMatches(event: Event, selector: string) {
  return event
    .composedPath()
    .some((node) => node instanceof Element && node.matches(selector));
}

const GRAPH = '.rr-activity';
export function graphHandles(event: Event): boolean {
  return pathMatches(event, GRAPH);
}
export function graphAt(element: Element): boolean {
  return element.closest(GRAPH) !== null;
}

const MARKERS = '.rr-timeline-markers, .rr-custom-event-container';
/**
 * Whether the markers handle this pointer event, so the track leaves it
 * alone: a press or hover on a marker or its panel, or a drag they follow.
 * The selection lane handles its own pointer gestures.
 * The event's path is read, as a click can remove its own target.
 */
export function markersHandle(event: Event): boolean {
  const [target] = event.composedPath();
  if (
    target instanceof Element &&
    target.matches(
      '.rr-timeline-markers__lane, .rr-timeline-markers__rows-content',
    )
  )
    return false;
  return pathMatches(event, MARKERS);
}
export function markerAt(element: Element): boolean {
  return element.closest(MARKERS) !== null;
}

/** Whether a click on the rows is for an item, or marks a point. */
export function rowsHandleClick(event: Event): boolean {
  return (
    markersHandle(event) ||
    pathMatches(event, '.rr-timeline-markers__rows-content--creatable')
  );
}

/** Whether a row item's panel or drag hides the seek preview over the rows. */
export function rowsHidePreview(event: Event): boolean {
  return pathMatches(
    event,
    '.rr-custom-event__timeline-marker-panel, .rr-timeline-markers[data-gesture]',
  );
}
