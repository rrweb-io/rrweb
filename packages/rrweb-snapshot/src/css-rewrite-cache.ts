import postcss from 'postcss';
import { mediaSelectorPlugin, pseudoClassPlugin } from './css';

/** Stores rewritten CSS for replayers that explicitly share the same cache. */
export interface CssRewriteCache {
  rewrite(source: string): string;
  clear(): void;
}

class BoundedCssRewriteCache implements CssRewriteCache {
  private readonly entries = new Map<string, string>();
  private bytes = 0;

  constructor(private readonly maxBytes: number) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
      throw new RangeError('maxBytes must be a non-negative safe integer');
    }
  }

  rewrite(source: string): string {
    const cached = this.entries.get(source);
    if (cached !== undefined) {
      this.entries.delete(source);
      this.entries.set(source, cached);
      return cached;
    }

    const rewritten = rewriteCss(source);
    const bytes = entryBytes(source, rewritten);
    if (bytes > this.maxBytes) return rewritten;

    for (const [oldSource, oldRewritten] of this.entries) {
      if (bytes <= this.maxBytes - this.bytes) break;
      this.entries.delete(oldSource);
      this.bytes -= entryBytes(oldSource, oldRewritten);
    }

    this.entries.set(source, rewritten);
    this.bytes += bytes;
    return rewritten;
  }

  clear(): void {
    this.entries.clear();
    this.bytes = 0;
  }
}

export function createCssRewriteCache({
  maxBytes,
}: {
  maxBytes: number;
}): CssRewriteCache {
  return new BoundedCssRewriteCache(maxBytes);
}

export function rewriteCss(source: string): string {
  try {
    const ast: { css: string } = postcss([
      mediaSelectorPlugin,
      pseudoClassPlugin,
    ]).process(source);
    return ast.css;
  } catch (error) {
    console.warn('Failed to adapt css for replay', error);
    return source;
  }
}

function entryBytes(source: string, rewritten: string): number {
  // Charge both UTF-16 strings and apply a minimum cost per entry.
  return Math.max(64, 2 * (source.length + rewritten.length));
}
