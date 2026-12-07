// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import ControlPopover from '../src/components/ControlPopover.svelte';

let popover: ControlPopover | undefined;

async function mount(root?: ShadowRoot) {
  const container = document.createElement('div');
  const external = document.createElement('button');
  const sibling = document.createElement('button');
  (root ?? document.body).append(external, container);
  popover = new ControlPopover({
    target: container,
    props: { container, label: 'Playback speed', icon: 'speed' },
  });
  container.append(sibling);
  await tick();
  const trigger = container.querySelector<HTMLButtonElement>(
    '.rr-toolbar__control',
  )!;
  const panel = () => container.querySelector<HTMLElement>('[role="dialog"]');
  return { external, sibling, trigger, panel };
}

function escape() {
  return new KeyboardEvent('keydown', {
    key: 'Escape',
    bubbles: true,
    cancelable: true,
    composed: true,
  });
}

afterEach(() => {
  popover?.$destroy();
  document.body.replaceChildren();
});

describe('native control popover focus', () => {
  it('keeps interaction and Escape focus within an embedded shadow root', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'open' });
    const { trigger, panel } = await mount(root);
    trigger.click();
    await tick();
    const dialog = panel()!;
    expect(root.activeElement).toBe(dialog);

    dialog.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, composed: true }),
    );
    await tick();
    expect(panel()).toBe(dialog);
    expect(dialog.dispatchEvent(escape())).toBe(false);
    await tick();
    expect(panel()).toBeNull();
    expect(root.activeElement).toBe(trigger);
  });

  it('dismisses a hover popup without consuming Escape or moving outside focus', async () => {
    const { external, trigger, panel } = await mount();
    external.focus();
    trigger.dispatchEvent(
      new PointerEvent('pointerenter', { pointerType: 'mouse' }),
    );
    await tick();
    expect(panel()).not.toBeNull();
    expect(document.activeElement).toBe(external);

    expect(external.dispatchEvent(escape())).toBe(true);
    await tick();
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(external);
  });

  it('lets a previously handled Escape retain focus ownership', async () => {
    const { trigger, panel } = await mount();
    trigger.click();
    await tick();
    const dialog = panel()!;
    expect(document.activeElement).toBe(dialog);

    const handled = escape();
    handled.preventDefault();
    dialog.dispatchEvent(handled);
    await tick();
    expect(panel()).toBe(dialog);
    expect(document.activeElement).toBe(dialog);

    dialog.dispatchEvent(escape());
    await tick();
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('closes a pinned popup when focus moves from the panel through the trigger', async () => {
    const { sibling, trigger, panel } = await mount();
    trigger.click();
    await tick();
    expect(document.activeElement).toBe(panel());
    trigger.focus();
    await tick();
    expect(panel()).not.toBeNull();

    sibling.focus();
    await tick();
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(sibling);
  });

  it('handles Escape from the trigger without moving its focus', async () => {
    const { trigger, panel } = await mount();
    trigger.click();
    await tick();
    trigger.focus();
    await tick();
    expect(panel()).not.toBeNull();

    expect(trigger.dispatchEvent(escape())).toBe(false);
    await tick();
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('closes a hover popup as soon as the pointer leaves it and its tapered path, with no delay', async () => {
    const { trigger, panel } = await mount();
    // The button sits at y 100-130, and its panel ends 8px above it.
    trigger.getBoundingClientRect = () => new DOMRect(100, 100, 30, 30);
    const at = (x: number, y: number) =>
      new PointerEvent('pointermove', {
        pointerType: 'mouse',
        clientX: x,
        clientY: y,
        bubbles: true,
      });
    const hover = async () => {
      trigger.dispatchEvent(
        new PointerEvent('pointerenter', { pointerType: 'mouse' }),
      );
      await tick();
      panel()!.getBoundingClientRect = () => new DOMRect(60, 0, 120, 92);
    };

    await hover();
    trigger.dispatchEvent(
      new PointerEvent('pointerleave', {
        pointerType: 'mouse',
        clientX: 160,
        clientY: 125,
      }),
    );
    await tick();
    expect(panel()).toBeNull();

    // From the button's right edge, heading up and right toward the panel's
    // corner stays inside the taper.
    await hover();
    trigger.dispatchEvent(
      new PointerEvent('pointerleave', {
        pointerType: 'mouse',
        clientX: 140,
        clientY: 110,
      }),
    );
    document.dispatchEvent(at(165, 95));
    await tick();
    expect(panel()).not.toBeNull();
    document.dispatchEvent(at(178, 93));
    await tick();
    expect(panel()).not.toBeNull();
    // Outside the taper's left edge.
    document.dispatchEvent(at(80, 120));
    await tick();
    expect(panel()).toBeNull();

    // The same up the left side, and closing below the button.
    await hover();
    trigger.dispatchEvent(
      new PointerEvent('pointerleave', {
        pointerType: 'mouse',
        clientX: 90,
        clientY: 110,
      }),
    );
    await tick();
    expect(panel()).not.toBeNull();
    document.dispatchEvent(at(75, 95));
    await tick();
    expect(panel()).not.toBeNull();
    document.dispatchEvent(at(115, 135));
    await tick();
    expect(panel()).toBeNull();

    await hover();
    trigger.dispatchEvent(
      new PointerEvent('pointerleave', {
        pointerType: 'mouse',
        clientX: 115,
        clientY: 99,
      }),
    );
    document.dispatchEvent(at(115, 95));
    await tick();
    expect(panel()).not.toBeNull();
    panel()!.dispatchEvent(at(115, 50));
    await tick();
    expect(panel()).not.toBeNull();
    document.dispatchEvent(at(300, 50));
    await tick();
    expect(panel()).toBeNull();

    trigger.click();
    await tick();
    document.dispatchEvent(at(300, 50));
    await tick();
    expect(panel()).not.toBeNull();
  });
});

describe('control popover retention', () => {
  it('keeps a clicked panel open when focus returns to its button and the mouse leaves', async () => {
    const { trigger, panel } = await mount();
    trigger.click();
    await tick();
    expect(panel()).not.toBeNull();
    trigger.focus();
    document.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerType: 'mouse',
        clientX: 500,
        clientY: 500,
      }),
    );
    await tick();
    expect(panel()).not.toBeNull();
  });

  it('closes a hovered panel when the mouse leaves', async () => {
    const { trigger, panel } = await mount();
    trigger.dispatchEvent(
      new PointerEvent('pointerenter', { pointerType: 'mouse' }),
    );
    await tick();
    expect(panel()).not.toBeNull();
    document.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerType: 'mouse',
        clientX: 500,
        clientY: 500,
      }),
    );
    await tick();
    expect(panel()).toBeNull();
  });
});

describe('control popover position', () => {
  it('follows its button when the toolbar gains a control', async () => {
    const { trigger, panel } = await mount();
    const container = trigger.parentElement!;
    Object.defineProperty(container, 'clientWidth', { value: 1000 });
    const button = vi
      .spyOn(trigger, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(200, 0, 32, 32));
    trigger.click();
    await tick();
    const before = panel()!.style.left;
    button.mockReturnValue(new DOMRect(400, 0, 32, 32));
    container.prepend(document.createElement('button'));
    await new Promise((resolve) => setTimeout(resolve));
    await tick();
    expect(panel()!.style.left).not.toBe(before);
  });
});
