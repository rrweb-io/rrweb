type PrototypeOwner = Node | ShadowRoot | MutationObserver | Element;
type TypeofPrototypeOwner =
  | typeof Node
  | typeof ShadowRoot
  | typeof MutationObserver
  | typeof Element;

type BasePrototypeCache = {
  Node: typeof Node.prototype;
  ShadowRoot: typeof ShadowRoot.prototype;
  MutationObserver: typeof MutationObserver.prototype;
  Element: typeof Element.prototype;
};

const testableAccessors = {
  Node: [
    'childNodes',
    'parentNode',
    'parentElement',
    'textContent',
    'ownerDocument',
    'firstChild',
    'lastChild',
    'nextSibling',
    'previousSibling',
  ] as const,
  ShadowRoot: ['host', 'styleSheets'] as const,
  Element: ['shadowRoot', 'querySelector', 'querySelectorAll'] as const,
  MutationObserver: [] as const,
} as const;

const testableMethods = {
  Node: ['contains', 'getRootNode'] as const,
  ShadowRoot: ['getSelection'],
  Element: [],
  MutationObserver: ['constructor'],
} as const;

const untaintedBasePrototype: Partial<BasePrototypeCache> = {};
const untaintedBaseIframeCleanup: Partial<
  Record<keyof BasePrototypeCache, () => void>
> = {};
let mutationObserverUsers = 0;

type WindowWithZone = typeof globalThis & {
  Zone?: {
    __symbol__?: (key: string) => string;
  };
};

type WindowWithUnpatchedSymbols = typeof globalThis &
  Record<string, TypeofPrototypeOwner>;

/*
Angular zone patches many things and can pass the untainted checks below, causing performance issues
Angular zone, puts the unpatched originals on the window, and the names for hose on the zone object.
So, we get the unpatched versions from the window object if they exist.
You can rename Zone, but this is a good enough proxy to avoid going to an iframe to get the untainted versions.
see: https://github.com/angular/angular/issues/26948
*/
function angularZoneUnpatchedAlternative(key: keyof BasePrototypeCache) {
  const angularUnpatchedVersionSymbol = (
    globalThis as WindowWithZone
  )?.Zone?.__symbol__?.(key);
  if (
    angularUnpatchedVersionSymbol &&
    (globalThis as WindowWithUnpatchedSymbols)[angularUnpatchedVersionSymbol]
  ) {
    return (globalThis as WindowWithUnpatchedSymbols)[
      angularUnpatchedVersionSymbol
    ];
  } else {
    return undefined;
  }
}

export function getUntaintedPrototype<T extends keyof BasePrototypeCache>(
  key: T,
): BasePrototypeCache[T] {
  if (untaintedBasePrototype[key])
    return untaintedBasePrototype[key] as BasePrototypeCache[T];

  const defaultObj =
    angularZoneUnpatchedAlternative(key) ||
    (globalThis[key] as TypeofPrototypeOwner);
  const defaultPrototype = defaultObj.prototype as BasePrototypeCache[T];

  // use list of testable accessors to check if the prototype is tainted
  const accessorNames =
    key in testableAccessors ? testableAccessors[key] : undefined;
  const isUntaintedAccessors = Boolean(
    accessorNames &&
      // @ts-expect-error 2345
      accessorNames.every((accessor: keyof typeof defaultPrototype) =>
        Boolean(
          Object.getOwnPropertyDescriptor(defaultPrototype, accessor)
            ?.get?.toString()
            .includes('[native code]'),
        ),
      ),
  );

  const methodNames = key in testableMethods ? testableMethods[key] : undefined;
  const isUntaintedMethods = Boolean(
    methodNames &&
      methodNames.every(
        // @ts-expect-error 2345
        (method: keyof typeof defaultPrototype) =>
          typeof defaultPrototype[method] === 'function' &&
          defaultPrototype[method]?.toString().includes('[native code]'),
      ),
  );

  if (isUntaintedAccessors && isUntaintedMethods) {
    untaintedBasePrototype[key] = defaultPrototype; // cache success
    return defaultPrototype;
  }

  const untaintedPrototype = getUntaintedIframeValue(key)?.prototype;
  if (!untaintedPrototype) return defaultPrototype;

  return (untaintedBasePrototype[key] =
    untaintedPrototype as BasePrototypeCache[T]);
}

// Share the clean realm lookup for prototypes and constructors without a prototype.
function getUntaintedIframeValue<K extends keyof BasePrototypeCache | 'Proxy'>(
  key: K,
): (typeof globalThis)[K] | undefined {
  let iframeEl: HTMLIFrameElement | undefined;
  let keepAttached = false;
  try {
    iframeEl = document.createElement('iframe');
    iframeEl.style.display = 'none';
    (document.body || document.documentElement).appendChild(iframeEl);
    const win = iframeEl.contentWindow as (Window & typeof globalThis) | null;
    const value = win?.[key];
    if (!value) return undefined;

    // WebKit/Safari: WebKit tears down an iframe's ScriptExecutionContext when it is
    // detached from the DOM. MutationObserver.deliver() silently drops callbacks when
    // m_callback->scriptExecutionContext() returns null (webkit.org/b/179224).
    // Keep the iframe attached so its context stays live, and expose a cleanup fn.
    // Other constructors do not need a live context after retrieval.
    const ua = navigator.userAgent;
    if (
      key === 'MutationObserver' &&
      ua.includes('Safari') &&
      !ua.includes('Chrome')
    ) {
      // rr-block prevents rrweb from serializing this iframe in subsequent snapshots
      iframeEl.classList.add('rr-block');
      iframeEl.setAttribute('__rrwebUntaintedMutationObserver', '');
      const retainedIframe = iframeEl;
      untaintedBaseIframeCleanup.MutationObserver = () =>
        retainedIframe.remove();
      keepAttached = true;
    }
    return value;
  } catch {
    return undefined;
  } finally {
    try {
      // remove() doesn't depend on parentNode or removeChild, which may be patched.
      if (!keepAttached) iframeEl?.remove();
    } catch {
      // Patched DOM cleanup must not override the lookup result or fallback.
    }
  }
}

const untaintedAccessorCache: Record<
  string,
  Record<string, (this: PrototypeOwner, ...args: unknown[]) => unknown>
> = {};

export function getUntaintedAccessor<
  K extends keyof BasePrototypeCache,
  T extends keyof BasePrototypeCache[K],
>(
  key: K,
  instance: BasePrototypeCache[K],
  accessor: T,
): BasePrototypeCache[K][T] {
  const cached = untaintedAccessorCache[key]?.[accessor as string];
  if (cached) return cached.call(instance) as BasePrototypeCache[K][T];

  const untaintedPrototype = getUntaintedPrototype(key);
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const untaintedAccessor = Object.getOwnPropertyDescriptor(
    untaintedPrototype,
    accessor,
  )?.get;

  if (!untaintedAccessor) return instance[accessor];

  (untaintedAccessorCache[key] ||= {})[accessor as string] = untaintedAccessor;

  return untaintedAccessor.call(instance) as BasePrototypeCache[K][T];
}

type BaseMethod<K extends keyof BasePrototypeCache> = (
  this: BasePrototypeCache[K],
  ...args: unknown[]
) => unknown;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const untaintedMethodCache: Record<string, BaseMethod<any>> = {};
export function getUntaintedMethod<
  K extends keyof BasePrototypeCache,
  T extends keyof BasePrototypeCache[K],
>(
  key: K,
  instance: BasePrototypeCache[K],
  method: T,
): BasePrototypeCache[K][T] {
  const cacheKey = `${key}.${String(method)}`;
  if (untaintedMethodCache[cacheKey])
    return untaintedMethodCache[cacheKey].bind(
      instance,
    ) as BasePrototypeCache[K][T];

  const untaintedPrototype = getUntaintedPrototype(key);
  const untaintedMethod = untaintedPrototype[method];

  if (typeof untaintedMethod !== 'function') return instance[method];

  untaintedMethodCache[cacheKey] = untaintedMethod as BaseMethod<K>;

  return untaintedMethod.bind(instance) as BasePrototypeCache[K][T];
}

export function ownerDocument(n: Node): Document | null {
  return getUntaintedAccessor('Node', n, 'ownerDocument');
}

export function childNodes(n: Node): NodeListOf<Node> {
  return getUntaintedAccessor('Node', n, 'childNodes');
}

export function parentNode(n: Node): ParentNode | null {
  return getUntaintedAccessor('Node', n, 'parentNode');
}

export function parentElement(n: Node): HTMLElement | null {
  return getUntaintedAccessor('Node', n, 'parentElement');
}

export function textContent(n: Node): string | null {
  return getUntaintedAccessor('Node', n, 'textContent');
}

export function firstChild(n: Node): ChildNode | null {
  return getUntaintedAccessor('Node', n, 'firstChild');
}

export function lastChild(n: Node): ChildNode | null {
  return getUntaintedAccessor('Node', n, 'lastChild');
}

export function nextSibling(n: Node): ChildNode | null {
  return getUntaintedAccessor('Node', n, 'nextSibling');
}

export function previousSibling(n: Node): ChildNode | null {
  return getUntaintedAccessor('Node', n, 'previousSibling');
}

export function contains(n: Node, other: Node): boolean {
  return getUntaintedMethod('Node', n, 'contains')(other);
}

export function getRootNode(n: Node): Node {
  return getUntaintedMethod('Node', n, 'getRootNode')();
}

export function host(n: ShadowRoot): Element | null {
  if (!n || !('host' in n)) return null;
  return getUntaintedAccessor('ShadowRoot', n, 'host');
}

export function styleSheets(n: ShadowRoot): StyleSheetList {
  return n.styleSheets;
}

export function shadowRoot(n: Node): ShadowRoot | null {
  if (!n || !('shadowRoot' in n)) return null;
  return getUntaintedAccessor('Element', n as Element, 'shadowRoot');
}

export function querySelector(n: Element, selectors: string): Element | null {
  return getUntaintedAccessor('Element', n, 'querySelector')(selectors);
}

export function querySelectorAll(
  n: Element,
  selectors: string,
): NodeListOf<Element> {
  return getUntaintedAccessor('Element', n, 'querySelectorAll')(selectors);
}

export function mutationObserverCtor(): [
  (typeof MutationObserver)['prototype']['constructor'],
  () => void,
] {
  const prototype = getUntaintedPrototype('MutationObserver');
  mutationObserverUsers++;
  let stopCalled = false;
  return [
    prototype.constructor,
    () => {
      if (stopCalled) return; // don't double decrement if *this* observer's stop() is called more than once
      stopCalled = true;
      if (--mutationObserverUsers !== 0) return;
      const cleanup = untaintedBaseIframeCleanup['MutationObserver'];
      if (!cleanup) return;
      try {
        cleanup();
      } finally {
        delete untaintedBasePrototype['MutationObserver'];
        delete untaintedBaseIframeCleanup['MutationObserver'];
      }
    },
  ];
}

let untaintedProxy: ProxyConstructor | undefined;

// Proxy has no prototype, so cache the constructor itself.
export function getUntaintedProxy(): ProxyConstructor {
  if (untaintedProxy) return untaintedProxy;

  const defaultProxy = globalThis.Proxy;
  try {
    if (
      typeof defaultProxy === 'function' &&
      // Bound functions also contain [native code], so require native Proxy's source.
      // In WebKit a bound function named Proxy has that same source, but no revocable.
      typeof defaultProxy.revocable === 'function' &&
      /^function\s+Proxy\s*\(\s*\)\s*\{\s*\[native code\]\s*\}$/.test(
        Function.prototype.toString.call(defaultProxy),
      )
    ) {
      return (untaintedProxy = defaultProxy);
    }
  } catch {
    // If native detection fails, recover the constructor from a clean realm.
  }

  const cleanProxy = getUntaintedIframeValue('Proxy');
  if (!cleanProxy) return defaultProxy;

  return (untaintedProxy = cleanProxy);
}

// guard against old third party libraries which redefine Date.now
let nowTimestamp = Date.now;

if (!(/*@__PURE__*/ /[1-9][0-9]{12}/.test(Date.now().toString()))) {
  // they have already redefined it! use a fallback
  nowTimestamp = () => new Date().getTime();
}
export { nowTimestamp };

// copy from https://github.com/getsentry/sentry-javascript/blob/b2109071975af8bf0316d3b5b38f519bdaf5dc15/packages/utils/src/object.ts
export function patch(
  source: { [key: string]: any },
  name: string,
  replacement: (...args: unknown[]) => unknown,
): () => void {
  try {
    if (!(name in source)) {
      return () => {
        //
      };
    }

    const original = source[name] as () => unknown;
    const wrapped = replacement(original);

    // Make sure it's a function first, as we need to attach an empty prototype for `defineProperties` to work
    // otherwise it'll throw "TypeError: Object.defineProperties called on non-object"
    if (typeof wrapped === 'function') {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
      wrapped.prototype = wrapped.prototype || {};
      Object.defineProperties(wrapped, {
        __rrweb_original__: {
          enumerable: false,
          value: original,
        },
      });
    }

    source[name] = wrapped;

    return () => {
      source[name] = original;
    };
  } catch {
    return () => {
      //
    };
    // This can throw if multiple fill happens on a global object like XMLHttpRequest
    // Fixes https://github.com/getsentry/sentry-javascript/issues/2043
  }
}

export default {
  ownerDocument,
  childNodes,
  parentNode,
  parentElement,
  textContent,
  firstChild,
  lastChild,
  nextSibling,
  previousSibling,
  contains,
  getRootNode,
  host,
  styleSheets,
  shadowRoot,
  querySelector,
  querySelectorAll,
  nowTimestamp,
  mutationObserverCtor,
  patch,
};
