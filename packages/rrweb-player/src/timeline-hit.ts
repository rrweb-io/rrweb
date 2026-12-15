export function pathMatches(event: Event, selector: string) {
  return event
    .composedPath()
    .some((node) => node instanceof Element && node.matches(selector));
}

const MARKERS = '.rr-timeline-markers, .rr-custom-event-container';
/**
 * Whether the markers handle this pointer event, so the track leaves it
 * alone: a press or hover on a marker or its panel. A press on the empty
 * rows below the track seeks as the track does.
 * The event's path is read, as a click can remove its own target.
 */
export function markersHandle(event: Event): boolean {
  const [target] = event.composedPath();
  if (
    target instanceof Element &&
    target.matches('.rr-timeline-markers__rows-content')
  )
    return false;
  return pathMatches(event, MARKERS);
}
export function markerAt(element: Element): boolean {
  return element.closest(MARKERS) !== null;
}
