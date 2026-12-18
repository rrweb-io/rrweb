import postcss from 'postcss';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { adaptCssForReplay, createCache, createCssRewriteCache } from '../src';

vi.mock('postcss', async (importOriginal) => {
  const actual = await importOriginal<typeof import('postcss')>();
  return { default: vi.fn(actual.default) };
});

const parse = vi.mocked(postcss);

beforeEach(() => parse.mockClear());

describe('createCssRewriteCache', () => {
  it('rewrites exact CSS once across build caches', () => {
    const shared = createCssRewriteCache({ maxBytes: 1024 });
    const first = createCache(shared);
    const second = createCache(shared);
    const css = '@media (max-device-width: 480px) { a:hover { color: red } }';
    const expected =
      '@media (max-width: 480px) { a:hover,\na.\\:hover { color: red } }';

    expect(adaptCssForReplay(css, first)).toBe(expected);
    expect(adaptCssForReplay(css, second)).toBe(expected);
    expect(parse).toHaveBeenCalledTimes(1);

    expect(adaptCssForReplay(css.replace('red', 'blue'), second)).toBe(
      expected.replace('red', 'blue'),
    );
    expect(parse).toHaveBeenCalledTimes(2);
  });

  it('evicts the least recently used entry and can be cleared', () => {
    const cache = createCssRewriteCache({ maxBytes: 128 });
    const first = 'a { color: red }';
    const second = 'b { color: red }';
    const third = 'c { color: red }';

    [first, second, first, third].forEach((css) => cache.rewrite(css));
    expect(cache.rewrite(first)).toBe(first);
    expect(parse).toHaveBeenCalledTimes(3);
    expect(cache.rewrite(second)).toBe(second);
    expect(parse).toHaveBeenCalledTimes(4);

    cache.clear();
    expect(cache.rewrite(second)).toBe(second);
    expect(parse).toHaveBeenCalledTimes(5);
  });

  it('returns rewrites that exceed the budget without retaining them', () => {
    const cache = createCssRewriteCache({ maxBytes: 96 });
    const css = '.sample:hover { color: red }';
    const expected = '.sample:hover,\n.sample.\\:hover { color: red }';

    expect(cache.rewrite(css)).toBe(expected);
    expect(cache.rewrite(css)).toBe(expected);
    expect(parse).toHaveBeenCalledTimes(2);
  });
});
