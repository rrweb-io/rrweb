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
  expect(match, `no rule for ${selector.source}`).not.toBeNull();
  return match![1];
}

it('keeps a few characters of the chapter button however narrow the toolbar', async () => {
  const code = await css('components/PlayerToolbar.svelte');
  expect(
    rule(
      code,
      /\.rr-chapter-current__text(?:\.svelte-\w+|:where\(\.svelte-\w+\))+/,
    ),
  ).toContain('min-width:4ch');
  expect(
    rule(
      code,
      /\.rr-toolbar(?:\.svelte-\w+|:where\(\.svelte-\w+\))+\s+\.rr-toolbar__control--text/,
    ),
  ).not.toMatch(/min-width:0/);
});
