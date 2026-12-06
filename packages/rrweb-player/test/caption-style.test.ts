// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveCaptionStyle } from '../src/caption-style';

// happy-dom accepts every value, so stand in for a browser's CSS parser.
const supports = vi.fn(
  (property: string, value: string) =>
    !value.startsWith('invalid') &&
    !(property === 'text-shadow' && value.includes('inherit')),
);
function rejectInvalidCss() {
  vi.stubGlobal('CSS', { supports });
}

afterEach(() => {
  vi.unstubAllGlobals();
  supports.mockClear();
});

describe('resolveCaptionStyle', () => {
  it('keeps the default look when no style is given', () => {
    for (const style of [undefined, null, 'top', 42, {}]) {
      expect(resolveCaptionStyle(style)).toEqual({
        kind: 'default',
        style: { position: 'bottom' },
      });
    }
  });

  it('passes valid values through and outlines text with a shadow ring', () => {
    rejectInvalidCss();
    const look = resolveCaptionStyle({
      position: 'top-right',
      fontSize: '20px',
      color: '#ff0',
      background: 'rgba(0, 0, 0, 0.4)',
      outline: 'black',
    });
    expect(look.kind).toBe('styled');
    const { style } = look;
    expect(style).toMatchObject({
      position: 'top-right',
      fontSize: '20px',
      color: '#ff0',
      background: 'rgba(0, 0, 0, 0.4)',
    });
    expect(style.textShadow?.split(', ')).toHaveLength(8);
    expect(style.textShadow).toContain('0.06em 0.06em 0 black');
    expect(supports).toHaveBeenCalledWith('font-size', '20px');
    expect(supports).toHaveBeenCalledWith(
      'background-color',
      'rgba(0, 0, 0, 0.4)',
    );
  });

  it('drops unknown positions and values the browser cannot parse', () => {
    rejectInvalidCss();
    expect(
      resolveCaptionStyle({
        position: 'middle',
        fontSize: 'invalid-size',
        color: 42,
        background: 'invalid-color',
        outline: '  ',
      }),
    ).toEqual({ kind: 'default', style: { position: 'bottom' } });
  });

  it('drops an outline color that is not valid in a shadow', () => {
    rejectInvalidCss();
    expect(resolveCaptionStyle({ outline: 'inherit', color: 'red' })).toEqual({
      kind: 'styled',
      style: { position: 'bottom', color: 'red' },
    });
  });

  it('keeps the default look when no supplied value is usable', () => {
    rejectInvalidCss();
    for (const style of [
      { color: 'invalid-color' },
      { color: undefined },
      { position: 'middle', outline: 'inherit' },
    ]) {
      expect(resolveCaptionStyle(style)).toEqual({
        kind: 'default',
        style: { position: 'bottom' },
      });
    }
  });

  it('keeps the default look when the browser cannot validate CSS', () => {
    vi.stubGlobal('CSS', undefined);
    expect(resolveCaptionStyle({ color: 'red' })).toEqual({
      kind: 'default',
      style: { position: 'bottom' },
    });
  });
});
