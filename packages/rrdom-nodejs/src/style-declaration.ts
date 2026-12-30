// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-var-requires
const cssstyle = require('cssstyle');

/** The parts of cssstyle's class that are used here. Its published types have cssText as a field. */
declare class Declaration {
  _setProperty(name: string, value: string, priority?: string | null): void;
  removeProperty(name: string): string;
  get cssText(): string;
  set cssText(cssText: string);
}

/** True while cssstyle changes a declaration. All of its code is synchronous. */
let changing = false;

function change<T>(run: () => T): T {
  const outer = changing;
  changing = true;
  try {
    return run();
  } finally {
    changing = outer;
  }
}

/**
 * cssstyle serializes the whole declaration after every single property change, to pass the text
 * to an `onChange` callback. RRElement doesn't have one, so that is wasted work, and quadratic in
 * the number of properties. This declaration has no text for as long as a change is going on.
 */
export class RRStyleDeclaration extends (
  cssstyle as {
    CSSStyleDeclaration: typeof Declaration;
  }
).CSSStyleDeclaration {
  _setProperty(name: string, value: string, priority?: string | null) {
    change(() => super._setProperty(name, value, priority));
  }

  removeProperty(name: string) {
    return change(() => super.removeProperty(name));
  }

  get cssText() {
    return changing ? '' : super.cssText;
  }

  set cssText(cssText: string) {
    change(() => (super.cssText = cssText));
  }
}
