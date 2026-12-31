import { expect, it } from 'vitest';
import injectStyleRules from '../../src/replay/styles/inject-style';

it('injects both text-size-adjust spellings at normal priority', () => {
  const rule = injectStyleRules('rr-block').find((css) =>
    css.startsWith('html {'),
  );
  expect(rule).toContain('-webkit-text-size-adjust: 100%;');
  expect(rule).toContain(' text-size-adjust: 100%;');
  expect(rule).not.toContain('!important');
});
