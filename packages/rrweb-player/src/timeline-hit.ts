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
