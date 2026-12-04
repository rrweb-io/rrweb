import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { compile, preprocess } from 'svelte/compiler';
import sveltePreprocess from 'svelte-preprocess';

async function css(component: string) {
  const file = new URL(`../src/${component}`, import.meta.url);
  const { code } = await preprocess(
    readFileSync(file, 'utf8'),
    sveltePreprocess(),
    { filename: file.pathname },
  );
  return compile(code, {
    css: 'external',
    filename: file.pathname,
  }).css!.code.replace(/\s*([{}:;])\s*/g, '$1');
}
function rule(code: string, selector: RegExp) {
  const match = code.match(new RegExp(`${selector.source}\\{([^}]*)\\}`));
  // A selector that matches nothing fails here, apart from an empty rule.
  expect(match, `no rule for ${selector.source}`).not.toBeNull();
  return match![1];
}

it('extends the activity fade by the timeline inset and the selection label column', async () => {
  // The toolbar timeline pads the track by --rr-timeline-inset, so pulling
  // the fade out by the same amount takes it to the player edges. Without the
  // variable, as in the classic controller, the fade covers the timeline's data
  // area, including any selection labels.
  const controller = await css('Controller.svelte');
  const toolbarTimeline = rule(
    controller,
    /\.rr-timeline\.rr-timeline--toolbar(?:\.svelte-\w+|:where\(\.svelte-\w+\))+/,
  );
  expect(toolbarTimeline).toMatch(/--rr-timeline-inset:\s*12px/);
  expect(toolbarTimeline).toMatch(/padding:0 var\(--rr-timeline-inset\)/);

  const fade = rule(
    await css('components/TimelineActivity.svelte'),
    /\.rr-activity(?:\.svelte-\w+|:where\(\.svelte-\w+\))+::before/,
  );
  expect(fade).toContain('inset:0 calc(-1 * var(--rr-timeline-inset, 0px))');
  expect(fade).toContain(
    'calc(-1 * (var(--rr-timeline-inset, 0px) + var(--rr-selection-label-width, 0px)))',
  );
});

it('draws the navigation mark as a ring that reads apart from a click dot, centred on the click lane', async () => {
  const code = await css('components/TimelineActivity.svelte');
  const dot = rule(
    code,
    /\.rr-activity__dot(?:\.svelte-\w+|:where\(\.svelte-\w+\))+/,
  );
  expect(dot).toMatch(/width:7px;height:7px;border-radius:50%/);
  expect(dot).toContain('border:1.5px solid currentColor');
  expect(dot).toContain('background:var(--rr-surface, #fff)');
  const mark = rule(
    code,
    /\.rr-activity__icon(?:\.svelte-\w+|:where\(\.svelte-\w+\))+/,
  );
  expect(mark).toContain('bottom:calc(100% * 4 / 110)');
  expect(mark).toContain('transform:translate(-50%, 50%)');
});
