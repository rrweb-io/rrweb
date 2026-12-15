// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import { tick } from 'svelte';
import ControlPopover from '../src/components/ControlPopover.svelte';

let popover: ControlPopover | undefined;
afterEach(() => {
  popover?.$destroy();
  document.body.replaceChildren();
});

it('names its trigger after the current label unless given its own', async () => {
  const container = document.body.appendChild(document.createElement('div'));
  popover = new ControlPopover({
    target: container,
    props: { container, label: 'Playback speed', icon: 'speed' },
  });
  const trigger = container.querySelector('.rr-toolbar__control')!;
  popover.$set({ label: 'Speed' });
  await tick();
  expect(trigger.getAttribute('aria-label')).toBe('Speed');
  popover.$set({ triggerLabel: 'Speed, 2x' });
  await tick();
  expect(trigger.getAttribute('aria-label')).toBe('Speed, 2x');
});
