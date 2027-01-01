// happy-dom asks for the full path while dispatching. Outside a closed root
// the browser exposes the host to window listeners.
export function retargetClosedRoot(event: Event, host: HTMLElement) {
  const path = event.composedPath.bind(event);
  let dispatching = true;
  event.composedPath = () => {
    if (dispatching || event.currentTarget instanceof Node) {
      dispatching = false;
      return path();
    }
    return [host, document.body, document.documentElement, document, window];
  };
}

// The same for a closed root inside another root: only its own listeners see
// the nodes inside it.
export function hideClosedRoot(event: Event, root: ShadowRoot) {
  const path = event.composedPath.bind(event);
  let dispatching = true;
  event.composedPath = () => {
    if (dispatching || event.currentTarget === root) {
      dispatching = false;
      return path();
    }
    return path().filter(
      (node) =>
        node !== root && !(node instanceof Node && node.getRootNode() === root),
    );
  };
}
