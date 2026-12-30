export function parseCSSText(cssText: string): Record<string, string> {
  const res: Record<string, string> = {};
  const listDelimiter = /;(?![^(]*\))/g;
  const propertyDelimiter = /:(.+)/;
  const comment = /\/\*.*?\*\//g;
  cssText
    .replace(comment, '')
    .split(listDelimiter)
    .forEach(function (item) {
      if (item) {
        const tmp = item.split(propertyDelimiter);
        tmp.length > 1 && (res[camelize(tmp[0].trim())] = tmp[1].trim());
      }
    });
  return res;
}

export function toCSSText(style: Record<string, string>): string {
  const properties = [];
  for (const name in style) {
    const value = style[name];
    if (typeof value !== 'string') continue;
    const normalizedName = hyphenate(name);
    properties.push(`${normalizedName}: ${value};`);
  }
  return properties.join(' ');
}

/**
 * The names of custom properties are case-sensitive and can contain almost any character, so they
 * are never converted.
 */
export const isCustomProperty = (name: string): boolean =>
  name.startsWith('--');

/**
 * Camelize a hyphen-delimited string.
 */
const camelizeRE = /-([a-z])/g;
export const camelize = (str: string): string => {
  if (isCustomProperty(str)) return str;
  return str
    .toLowerCase()
    .replace(camelizeRE, (_, c: string) => c.toUpperCase());
};

/**
 * Hyphenate a camelCase string. A leading capital is a vendor prefix: `WebkitLineClamp` becomes
 * `-webkit-line-clamp`.
 */
const hyphenateRE = /[A-Z]/g;
export const hyphenate = (str: string): string => {
  if (isCustomProperty(str)) return str;
  return str.replace(hyphenateRE, '-$&').toLowerCase();
};
