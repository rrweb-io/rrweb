import {
  camelize,
  hyphenate,
  isCustomProperty,
  parseCSSText,
  toCSSText,
} from './style';
import type { CSSStyleDeclaration } from './document';

type Attributes = Record<string, string>;

const isCamelCase = (name: string) =>
  !isCustomProperty(name) && /\B[A-Z]/.test(name);
const plainNameRE = /^(?:[a-zA-Z][a-zA-Z0-9]*|--[\w-]+)$/;
/** A separator, a line break, a comment, or a `)` without its `(`. */
const specialValueRE = /[;\n\r\u2028\u2029]|\/\*|^[^(]*\)/;

/** Does this property come back the same when it's written as text and parsed again? */
function isPlain(name: string, value: unknown) {
  return (
    typeof value === 'string' &&
    value !== '' &&
    value === value.trim() &&
    !specialValueRE.test(value) &&
    plainNameRE.test(name) &&
    camelize(hyphenate(name)) === name
  );
}

function setText(attributes: Attributes, value: string) {
  Object.defineProperty(attributes, 'style', {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

/**
 * The parsed `style` attribute of an element.
 *
 * In fast-forward, recordings change the style of the same elements over and over, mostly one
 * property at a time, and nothing reads the attribute until the diff. So the parsed properties are
 * kept between changes, and after a change `attributes.style` is a getter that writes the text on
 * the first read, and then becomes an ordinary value again.
 */
export class InlineStyle {
  public readonly declaration: CSSStyleDeclaration;
  /**
   * The text of the attribute that `declaration` stands for. Null if that text isn't written yet, or
   * if parsing it could give another result.
   */
  private cssText: string | null;
  /** Are all properties plain? Unknown until the first change. */
  private isPlain: boolean | undefined;

  constructor(private readonly attributes: Attributes) {
    this.cssText = attributes.style || '';
    const style = parseCSSText(this.cssText) as CSSStyleDeclaration;
    this.declaration = style;
    style.setProperty = (name, value, priority) => {
      if (isCamelCase(name)) return;
      const normalizedName = camelize(name);
      if (!value) delete style[normalizedName];
      else style[normalizedName] = value;
      if (priority === 'important') style[normalizedName] += ' !important';
      this.onChange(normalizedName);
    };
    style.removeProperty = (name) => {
      if (isCamelCase(name)) return '';
      const normalizedName = camelize(name);
      const value = style[normalizedName] || '';
      delete style[normalizedName];
      this.onChange(normalizedName);
      return value;
    };
  }

  /** False once the attribute was changed in another way than through `declaration`. */
  public isCurrent(attributes: Attributes) {
    return (
      attributes === this.attributes &&
      (this.isTextPending() || (attributes.style || '') === this.cssText)
    );
  }

  private isTextPending() {
    return (
      Object.getOwnPropertyDescriptor(this.attributes, 'style')?.get ===
      this.writeText
    );
  }

  private onChange(name: string) {
    const style = this.declaration;
    this.cssText = null;
    // A property with the name of a method has just replaced or deleted that method.
    if (name === 'setProperty' || name === 'removeProperty')
      this.isPlain = false;
    else if (this.isPlain === undefined)
      this.isPlain = Object.keys(style).every(
        (key) => typeof style[key] === 'function' || isPlain(key, style[key]),
      );
    else if (name in style) this.isPlain &&= isPlain(name, style[name]);

    if (!this.isPlain) setText(this.attributes, toCSSText(style));
    else if (!this.isTextPending()) {
      const { attributes } = this;
      Object.defineProperty(attributes, 'style', {
        get: this.writeText,
        set: (value: string) => setText(attributes, value),
        enumerable: true,
        configurable: true,
      });
    }
  }

  private writeText = () => {
    this.cssText = toCSSText(this.declaration);
    setText(this.attributes, this.cssText);
    return this.cssText;
  };
}
