export function pathMatches(event: Event, selector: string) {
  return event
    .composedPath()
    .some((node) => node instanceof Element && node.matches(selector));
}
