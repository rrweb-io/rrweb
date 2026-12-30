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

/** Far more than there are CSS properties, and a limit for recordings with made-up names. */
const MAX_CACHED_NAMES = 2000;

/** Recordings use the same few property names over and over, so conversions are remembered. */
function cached(convert: (name: string) => string) {
  const results = new Map<string, string>();
  return (name: string): string => {
    if (isCustomProperty(name)) return name;
    let result = results.get(name);
    if (result === undefined) {
      result = convert(name);
      if (results.size < MAX_CACHED_NAMES) results.set(name, result);
    }
    return result;
  };
}

/**
 * Camelize a hyphen-delimited string.
 */
const camelizeRE = /-([a-z])/g;
export const camelize = cached((str) =>
  str.toLowerCase().replace(camelizeRE, (_, c: string) => c.toUpperCase()),
);

/**
 * Hyphenate a camelCase string. A leading capital is a vendor prefix: `WebkitLineClamp` becomes
 * `-webkit-line-clamp`.
 */
const hyphenateRE = /[A-Z]/g;
export const hyphenate = cached((str) =>
  str.replace(hyphenateRE, '-$&').toLowerCase(),
);
