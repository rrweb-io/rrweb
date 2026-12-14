/**
 * Place a popup over its trigger, inside the part of the container the
 * viewport shows. It opens below the trigger when less than `neededAbove`
 * pixels are left above and more room is below, and its height is capped to
 * the room it has.
 */
export function popupPosition(
  container: HTMLElement,
  trigger: HTMLElement,
  preferredWidth: number,
  neededAbove = 72,
) {
  const frame = container.getBoundingClientRect();
  const button = trigger.getBoundingClientRect();
  const scaleX = container.offsetWidth
    ? frame.width / container.offsetWidth || 1
    : 1;
  const scaleY = container.offsetHeight
    ? frame.height / container.offsetHeight || 1
    : 1;
  const view = container.ownerDocument.defaultView;
  const viewport = view?.visualViewport;
  const viewportLeft = viewport?.offsetLeft ?? 0;
  const viewportTop = viewport?.offsetTop ?? 0;
  const viewportRight =
    viewportLeft + (viewport?.width ?? view?.innerWidth ?? frame.right);
  const viewportBottom =
    viewportTop + (viewport?.height ?? view?.innerHeight ?? frame.bottom);
  const inset = container.clientWidth < 480 ? 8 : 16;
  const leftEdge = Math.max(0, (viewportLeft - frame.left) / scaleX) + inset;
  const rightEdge =
    Math.min(container.clientWidth, (viewportRight - frame.left) / scaleX) -
    inset;
  const topEdge = Math.max(0, (viewportTop - frame.top) / scaleY) + inset;
  const bottomEdge = (viewportBottom - frame.top) / scaleY - inset;
  const width = Math.max(0, Math.min(preferredWidth, rightEdge - leftEdge));
  const center = (button.left + button.width / 2 - frame.left) / scaleX;
  const above = (button.top - frame.top) / scaleY - 8;
  const below = (button.bottom - frame.top) / scaleY + 8;
  const opensBelow =
    above - topEdge < neededAbove && bottomEdge - below > above - topEdge;
  return {
    left: Math.max(leftEdge, Math.min(center - width / 2, rightEdge - width)),
    width,
    top: opensBelow ? below : undefined,
    bottom: opensBelow ? undefined : container.clientHeight - above,
    maxHeight: Math.max(0, opensBelow ? bottomEdge - below : above - topEdge),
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
  const view = container.ownerDocument.defaultView;
  const viewport = view?.visualViewport;
  view?.addEventListener('scroll', position, true);
  view?.addEventListener('resize', position);
  viewport?.addEventListener('scroll', position);
  viewport?.addEventListener('resize', position);
  return {
    destroy() {
      resize?.disconnect();
      controls.disconnect();
      row?.removeEventListener('scroll', position);
      view?.removeEventListener('scroll', position, true);
      view?.removeEventListener('resize', position);
      viewport?.removeEventListener('scroll', position);
      viewport?.removeEventListener('resize', position);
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
