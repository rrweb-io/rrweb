import type { CaptionPosition } from './types';

const positions: readonly CaptionPosition[] = [
  'top-left',
  'top',
  'top-right',
  'left',
  'center',
  'right',
  'bottom-left',
  'bottom',
  'bottom-right',
];

export type ResolvedCaptionStyle = {
  position: CaptionPosition;
  fontSize?: string;
  color?: string;
  background?: string;
  textShadow?: string;
};

export type CaptionLook =
  | { kind: 'default'; style: ResolvedCaptionStyle }
  | { kind: 'styled'; style: ResolvedCaptionStyle };

type Setting<T> =
  | { kind: 'missing' }
  | { kind: 'invalid' }
  | { kind: 'validation-unavailable' }
  | { kind: 'valid'; value: T };

function cssSetting(property: string, value: unknown): Setting<string> {
  if (value === undefined) return { kind: 'missing' };
  if (typeof value !== 'string' || !value.trim()) return { kind: 'invalid' };
  if (typeof CSS === 'undefined') return { kind: 'validation-unavailable' };
  return CSS.supports(property, value)
    ? { kind: 'valid', value }
    : { kind: 'invalid' };
}

function positionSetting(value: unknown): Setting<CaptionPosition> {
  if (value === undefined) return { kind: 'missing' };
  const position = positions.find((p) => p === value);
  return position ? { kind: 'valid', value: position } : { kind: 'invalid' };
}

const valueOf = <T>(setting: Setting<T>): T | undefined =>
  setting.kind === 'valid' ? setting.value : undefined;

/** An eight-way shadow ring scales with the text and draws outside the glyphs. */
function outlineShadow(color: string): string {
  const w = '0.06em';
  return [
    [`-${w}`, `-${w}`],
    ['0', `-${w}`],
    [w, `-${w}`],
    [`-${w}`, '0'],
    [w, '0'],
    [`-${w}`, w],
    ['0', w],
    [w, w],
  ]
    .map(([x, y]) => `${x} ${y} 0 ${color}`)
    .join(', ');
}

export function resolveCaptionStyle(style: unknown): CaptionLook {
  const defaultLook: CaptionLook = {
    kind: 'default',
    style: { position: 'bottom' },
  };
  if (typeof style !== 'object' || style === null) return defaultLook;
  const s = style as Record<string, unknown>;
  const outline = cssSetting('color', s.outline);
  // CSS-wide keywords such as `inherit` are valid colors but not shadow colors.
  const textShadow: Setting<string> =
    outline.kind === 'valid'
      ? cssSetting('text-shadow', outlineShadow(outline.value))
      : outline;
  const position = positionSetting(s.position);
  const fontSize = cssSetting('font-size', s.fontSize);
  const color = cssSetting('color', s.color);
  const background = cssSetting('background-color', s.background);
  const settings = [position, fontSize, color, background, textShadow];
  if (!settings.some((setting) => setting.kind === 'valid')) return defaultLook;
  return {
    kind: 'styled',
    style: {
      position: valueOf(position) ?? 'bottom',
      fontSize: valueOf(fontSize),
      color: valueOf(color),
      background: valueOf(background),
      textShadow: valueOf(textShadow),
    },
  };
}
