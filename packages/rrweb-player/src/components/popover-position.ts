export function anchorPosition(container: HTMLElement, anchor: HTMLElement) {
  const frame = container.getBoundingClientRect();
  const button = anchor.getBoundingClientRect();
  const scaleX = container.offsetWidth
    ? frame.width / container.offsetWidth || 1
    : 1;
  const scaleY = container.offsetHeight
    ? frame.height / container.offsetHeight || 1
    : 1;
  return {
    center: (button.left + button.width / 2 - frame.left) / scaleX,
    top: (button.top - frame.top) / scaleY,
    fromBottom: (frame.bottom - button.top) / scaleY,
  };
}

export function observeAnchor(
  container: HTMLElement,
  trigger: HTMLElement,
  position: () => void,
) {
  position();
  let resize: ResizeObserver | undefined;
  if (typeof ResizeObserver !== 'undefined') {
    // eslint-disable-next-line compat/compat -- ResizeObserver is optional.
    resize = new ResizeObserver(position);
  }
  resize?.observe(container);
  resize?.observe(trigger);
  const row = trigger.parentElement;
  const controls = new MutationObserver(position);
  if (row) controls.observe(row, { childList: true });
  row?.addEventListener('scroll', position);
  return {
    destroy() {
      resize?.disconnect();
      controls.disconnect();
      row?.removeEventListener('scroll', position);
    },
  };
}

/** Keep an open hover popup reachable across the space above its trigger. */
export function overHoverPanel(
  trigger: HTMLElement,
  panel: HTMLElement,
  { clientX, clientY }: MouseEvent,
): boolean {
  const button = trigger.getBoundingClientRect();
  const box = panel.getBoundingClientRect();
  if (!button.width || !button.height || !box.width || !box.height)
    return false;
  const within = (rect: DOMRect) =>
    clientX >= rect.left &&
    clientX <= rect.right &&
    clientY >= rect.top &&
    clientY <= rect.bottom;
  return (
    within(button) ||
    within(box) ||
    (clientY >= box.bottom &&
      clientY <= button.top &&
      clientX >= Math.min(button.left, box.left) &&
      clientX <= Math.max(button.right, box.right))
  );
}
