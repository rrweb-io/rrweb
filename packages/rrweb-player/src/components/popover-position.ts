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
  const resize =
    typeof ResizeObserver === 'undefined'
      ? undefined
      // eslint-disable-next-line compat/compat -- The guard handles browsers without ResizeObserver.
      : new ResizeObserver(position);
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
