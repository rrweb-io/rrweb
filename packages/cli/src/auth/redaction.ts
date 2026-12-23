import { RRWEB_SHARE_ORIGIN } from '../config/rrweb.js';

const REDACTED = '[REDACTED]';
const SHARE_HOSTNAME = new URL(RRWEB_SHARE_ORIGIN).hostname;
const MAX_GRAPH_VALUES = 8_192;
const MAX_GRAPH_DEPTH = 512;
const MAX_REDACTION_STRING_LENGTH = 65_536;
const MAX_REGISTERED_SECRET_LENGTH = 4_096;
const MAX_REGISTERED_SECRETS = 64;

const AUTHORIZATION_CREDENTIAL =
  /(\bauthorization\b["']?\s*[:=]\s*["']?)(?:(bearer|basic)\s+)?([^\s,"';}]+)/gi;
const BEARER_CREDENTIAL = /(\bbearer[ \t]+)[^\s,"';}]+/gi;
const RRWEB_API_KEY =
  /\b(?:(?:test_)?(?:secret|public)_key_rr_|ak_)[A-Za-z0-9._~-]+/g;
const OPAQUE_OAUTH_TOKEN = /\boat_[A-Za-z0-9._~-]+/g;
// The router decodes the path before matching, so `/sh%61res/<token>` is served too.
const SHARES_SEGMENT = [...'shares']
  .map((letter) => {
    const lower = letter.charCodeAt(0).toString(16);
    const upper = letter.toUpperCase().charCodeAt(0).toString(16);
    return `(?:${letter}|%${lower}|%${upper})`;
  })
  .join('');
const REPLAY_SHARE_CANDIDATE = new RegExp(
  `(^|/|%2f)(${SHARES_SEGMENT})(/|%2f)([^\\s"'<>},;()[\\]:]*?)(?=/|[?#&\\s"'<>},;()[\\]:]|%2f|%3f|%23|%26|%20|%22|%27|%2c|%29|%3b|%3a|%3c|%3e|%5d|%7d|\\+|$)`,
  'gi',
);
const SHORT_REPLAY_SHARE_CANDIDATE =
  /(^|[^A-Za-z0-9.-]|%2f)(s\.rrweb\.com\.?(?::\d+|%3a\d+)?)(\/|%2f)([^\s"'<>},;()[\]:]*?)(?=\/|[?#&\s"'<>},;()[\]:]|%2f|%3f|%23|%26|%20|%22|%27|%2c|%29|%3b|%3a|%3c|%3e|%5d|%7d|\+|$)/gi;
// The URL parser rewrites encoded and Unicode hosts, such as `%73.rrweb.com`, to
// the share host and drops tabs and line breaks, so hosts in full URLs are
// compared after parsing.
const ABSOLUTE_SHORT_REPLAY_SHARE_CANDIDATE =
  /(https?(?::|%3a)(?:[/\\\t\r\n]|%2f|%5c)*)((?:(?!%2f|%5c)[^\s"'<>/\\?#])(?:(?!%2f|%5c)(?:[\t\r\n]|[^\s"'<>/\\?#])){0,511})((?:[/\\]|%2f|%5c)[\t\r\n]*)((?:[A-Za-z0-9_-]|%(?:2d|3[0-9]|[46][1-9a-f]|5[0-9af]|7[0-9a])){22,})/gi;
const ROOT_REPLAY_SHARE_CANDIDATE =
  /(^|[^A-Za-z0-9._~%/\]-]|%20|%22|%27|%28|%2c|%3a|%3c|%3d|\+)((?:(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)(?:\s|%20|\+)+)?)(\/|%2f)([^\s"'<>},;()[\]:\\=]*?)(?=\/|[?#&\s,.)"'<>};:[\]\\=]|%3d|%2f|%3f|%23|%26|%20|%22|%27|%2c|%29|%3b|%3a|%3c|%3e|%5d|%7d|\+|$)/gi;
const REPLAY_SHARE_TOKEN =
  /^(?:[A-Za-z0-9_-]{43}|[A-Za-z0-9]{22})(?=[^A-Za-z0-9_-]|$)/;
// After `/shares/` or the share host, a 22-character token ends at the first
// non-base62 character, so Markdown emphasis such as `_<url>_` still redacts.
const ANCHORED_REPLAY_SHARE_TOKEN =
  /^(?:[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])|[A-Za-z0-9]{22}(?![A-Za-z0-9]))/;
const ENCODED_REPLAY_SHARE_TOKEN_43 = /^(?:[A-Za-z0-9_-]|%[0-9a-f]{2}){43}/i;
const ENCODED_REPLAY_SHARE_TOKEN_22 = /^(?:[A-Za-z0-9]|%[0-9a-f]{2}){22}/i;
const SENSITIVE_FIELDS = new Set([
  'accesstoken',
  'authorization',
  'authorizationcode',
  'bearertoken',
  'refreshtoken',
]);

export interface SecretRedactor {
  register(secret: string): void;
  redact(value: string): string;
  redact(value: unknown): unknown;
}

type RedactedValue =
  | {
      readonly kind: 'literal';
      readonly original: unknown;
      readonly value: unknown;
    }
  | { readonly kind: 'node'; readonly node: RedactionNode };

type RedactionEdge = {
  readonly descriptor: PropertyDescriptor;
  readonly key: PropertyKey;
  readonly value: RedactedValue;
};

type RedactionNode = {
  readonly depth: number;
  readonly edges: RedactionEdge[];
  readonly kind: 'array' | 'record';
  readonly original: object;
  readonly parents: Set<RedactionNode>;
  readonly prototype: object | null;
  changed: boolean;
  clone?: object;
  lengthDescriptor?: PropertyDescriptor;
};

function normalizedFieldName(field: string): string {
  return field.replaceAll('_', '').replaceAll('-', '').toLowerCase();
}

function isSensitiveField(field: string): boolean {
  return SENSITIVE_FIELDS.has(normalizedFieldName(field));
}

function redactReplayShareCandidate(
  match: string,
  prefix: string,
  candidate: string,
  anchored = true,
): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(candidate);
  } catch {
    return anchored ? REDACTED : match;
  }

  const matchedToken = (
    anchored ? ANCHORED_REPLAY_SHARE_TOKEN : REPLAY_SHARE_TOKEN
  ).exec(decoded);
  if (!matchedToken) {
    return match;
  }

  const encodedPattern =
    matchedToken[0].length === 43
      ? ENCODED_REPLAY_SHARE_TOKEN_43
      : ENCODED_REPLAY_SHARE_TOKEN_22;
  return `${prefix}${candidate.replace(encodedPattern, REDACTED)}`;
}

function isShareAuthority(authority: string): boolean {
  try {
    const { hostname } = new URL(`https://${decodeURIComponent(authority)}`);
    return hostname.replace(/\.$/, '') === SHARE_HOSTNAME;
  } catch {
    return false;
  }
}

function redactReplayShareTokens(value: string): string {
  return value
    .replace(
      REPLAY_SHARE_CANDIDATE,
      (
        match,
        prefix: string,
        segment: string,
        separator: string,
        candidate: string,
      ) =>
        redactReplayShareCandidate(
          match,
          `${prefix}${segment}${separator}`,
          candidate,
        ),
    )
    .replace(
      ABSOLUTE_SHORT_REPLAY_SHARE_CANDIDATE,
      (
        match,
        scheme: string,
        authority: string,
        separator: string,
        candidate: string,
      ) =>
        isShareAuthority(authority)
          ? redactReplayShareCandidate(
              match,
              `${scheme}${authority}${separator}`,
              candidate,
            )
          : match,
    )
    .replace(
      SHORT_REPLAY_SHARE_CANDIDATE,
      (
        match,
        prefix: string,
        host: string,
        separator: string,
        candidate: string,
      ) =>
        redactReplayShareCandidate(
          match,
          `${prefix}${host}${separator}`,
          candidate,
        ),
    )
    .replace(
      ROOT_REPLAY_SHARE_CANDIDATE,
      (
        match,
        prefix: string,
        method: string,
        separator: string,
        candidate: string,
      ) =>
        redactReplayShareCandidate(
          match,
          `${prefix}${method}${separator}`,
          candidate,
          false,
        ),
    );
}

function decodedVariants(value: string): readonly string[] | undefined {
  if (!value.includes('%') && !value.includes('+')) {
    return [];
  }

  try {
    const percentDecoded = decodeURIComponent(value);
    if (!value.includes('+')) {
      return [percentDecoded];
    }
    const formDecoded = decodeURIComponent(value.replaceAll('+', '%20'));
    return percentDecoded === formDecoded
      ? [percentDecoded]
      : [percentDecoded, formDecoded];
  } catch {
    return undefined;
  }
}

function redactRegisteredSecrets(
  value: string,
  secrets: readonly string[],
): string | undefined {
  let result = value;
  for (const secret of secrets) {
    result = result.replaceAll(secret, REDACTED);
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) {
      result = result.replace(encodedSecretPattern(encoded), REDACTED);
    }
  }

  if (secrets.length === 0) {
    return result;
  }

  const variants = decodedVariants(result);
  if (variants === undefined) {
    return undefined;
  }
  for (const variant of variants) {
    for (const secret of secrets) {
      if (variant.includes(secret)) {
        return REDACTED;
      }
    }
  }
  return result;
}

function encodedSecretPattern(encoded: string): RegExp {
  const pattern = encoded
    .split(/(%[0-9A-F]{2})/)
    .map((part) => {
      if (!part.startsWith('%')) {
        return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      }
      return `%${[...part.slice(1)]
        .map((character) =>
          /[A-F]/.test(character)
            ? `[${character}${character.toLowerCase()}]`
            : character,
        )
        .join('')}`;
    })
    .join('');
  return new RegExp(pattern, 'g');
}

function redactString(
  value: string,
  secrets: readonly string[],
  failedClosed: boolean,
): string {
  if (failedClosed || value.length > MAX_REDACTION_STRING_LENGTH) {
    return REDACTED;
  }

  const registered = redactRegisteredSecrets(value, secrets);
  if (registered === undefined) {
    return REDACTED;
  }

  return redactReplayShareTokens(registered)
    .replace(
      AUTHORIZATION_CREDENTIAL,
      (_match, prefix: string, scheme: string | undefined) =>
        `${prefix}${scheme === undefined ? '' : `${scheme} `}${REDACTED}`,
    )
    .replace(BEARER_CREDENTIAL, `$1${REDACTED}`)
    .replace(RRWEB_API_KEY, REDACTED)
    .replace(OPAQUE_OAUTH_TOKEN, REDACTED);
}

function literal(original: unknown, value: unknown): RedactedValue {
  return { kind: 'literal', original, value };
}

function isDataDescriptor(
  descriptor: PropertyDescriptor,
): descriptor is PropertyDescriptor & { value: unknown } {
  return Object.hasOwn(descriptor, 'value');
}

function isInspectableObject(value: object): boolean {
  if (Array.isArray(value)) {
    return true;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

class RedactionLimitError extends Error {}

function redactGraph(
  root: unknown,
  redactText: (value: string) => string,
): unknown {
  if (typeof root === 'string') {
    try {
      return redactText(root);
    } catch {
      return REDACTED;
    }
  }
  if (typeof root !== 'object' || root === null) {
    return root;
  }

  try {
    if (!isInspectableObject(root)) {
      return REDACTED;
    }

    const seen = new WeakMap<object, RedactionNode>();
    const nodes: RedactionNode[] = [];
    const queue: RedactionNode[] = [];
    let inspectedValues = 0;

    const createNode = (value: object, depth: number): RedactionNode => {
      inspectedValues += 1;
      if (
        inspectedValues > MAX_GRAPH_VALUES ||
        depth > MAX_GRAPH_DEPTH ||
        !isInspectableObject(value)
      ) {
        throw new RedactionLimitError();
      }

      const node: RedactionNode = {
        depth,
        edges: [],
        kind: Array.isArray(value) ? 'array' : 'record',
        original: value,
        parents: new Set(),
        prototype: Object.getPrototypeOf(value),
        changed: false,
      };
      seen.set(value, node);
      nodes.push(node);
      queue.push(node);
      return node;
    };

    const inspect = (value: unknown, depth: number): RedactedValue => {
      inspectedValues += 1;
      if (inspectedValues > MAX_GRAPH_VALUES || depth > MAX_GRAPH_DEPTH) {
        throw new RedactionLimitError();
      }
      if (typeof value === 'string') {
        return literal(value, redactText(value));
      }
      if (typeof value !== 'object' || value === null) {
        return literal(value, value);
      }
      const existing = seen.get(value);
      return {
        kind: 'node',
        node: existing ?? createNode(value, depth),
      };
    };

    const rootNode = createNode(root, 0);
    for (let queueIndex = 0; queueIndex < queue.length; queueIndex += 1) {
      const node = queue[queueIndex];
      if (node === undefined) {
        throw new RedactionLimitError();
      }
      const keys = Reflect.ownKeys(node.original);
      inspectedValues += keys.length;
      if (inspectedValues > MAX_GRAPH_VALUES) {
        throw new RedactionLimitError();
      }

      for (const key of keys) {
        const descriptor = Object.getOwnPropertyDescriptor(node.original, key);
        if (descriptor === undefined) {
          throw new RedactionLimitError();
        }
        if (node.kind === 'array' && key === 'length') {
          node.lengthDescriptor = descriptor;
          continue;
        }

        let value: RedactedValue;
        if (!isDataDescriptor(descriptor)) {
          value = literal(undefined, REDACTED);
        } else if (typeof key === 'string' && isSensitiveField(key)) {
          value = literal(descriptor.value, REDACTED);
        } else {
          value = inspect(descriptor.value, node.depth + 1);
        }

        if (value.kind === 'node') {
          value.node.parents.add(node);
        } else if (value.value !== value.original) {
          node.changed = true;
        }
        node.edges.push({ descriptor, key, value });
      }
    }

    const changed = nodes.filter((node) => node.changed);
    for (let index = 0; index < changed.length; index += 1) {
      const node = changed[index];
      if (node === undefined) {
        throw new RedactionLimitError();
      }
      for (const parent of node.parents) {
        if (!parent.changed) {
          parent.changed = true;
          changed.push(parent);
        }
      }
    }

    if (!rootNode.changed) {
      return root;
    }

    for (const node of nodes) {
      if (node.changed) {
        const length =
          node.lengthDescriptor !== undefined &&
          isDataDescriptor(node.lengthDescriptor) &&
          typeof node.lengthDescriptor.value === 'number'
            ? node.lengthDescriptor.value
            : 0;
        node.clone =
          node.kind === 'array'
            ? new Array(length)
            : Object.create(node.prototype);
      }
    }

    const resolveValue = (value: RedactedValue): unknown =>
      value.kind === 'literal'
        ? value.value
        : value.node.changed
        ? value.node.clone
        : value.node.original;

    for (const node of nodes) {
      if (!node.changed || node.clone === undefined) {
        continue;
      }
      for (const edge of node.edges) {
        const descriptor = isDataDescriptor(edge.descriptor)
          ? { ...edge.descriptor, value: resolveValue(edge.value) }
          : {
              configurable: edge.descriptor.configurable,
              enumerable: edge.descriptor.enumerable,
              value: REDACTED,
              writable: false,
            };
        Object.defineProperty(node.clone, edge.key, descriptor);
      }
      if (node.kind === 'array' && node.lengthDescriptor !== undefined) {
        Object.defineProperty(node.clone, 'length', node.lengthDescriptor);
      }
    }

    return rootNode.clone;
  } catch {
    return REDACTED;
  }
}

class DefaultSecretRedactor implements SecretRedactor {
  readonly #secrets: string[] = [];
  #failedClosed = false;

  constructor(initialSecrets: unknown) {
    this.#registerInitialSecrets(initialSecrets);
  }

  register(secret: string): void {
    if (
      typeof secret !== 'string' ||
      secret.length > MAX_REGISTERED_SECRET_LENGTH
    ) {
      this.#failedClosed = true;
      return;
    }
    if (secret.length === 0 || this.#secrets.includes(secret)) {
      return;
    }
    if (this.#secrets.length >= MAX_REGISTERED_SECRETS) {
      this.#failedClosed = true;
      return;
    }
    this.#secrets.push(secret);
    this.#secrets.sort((left, right) => right.length - left.length);
  }

  redact(value: string): string;
  redact(value: unknown): unknown;
  redact(value: unknown): unknown {
    return redactGraph(value, (text) =>
      redactString(text, this.#secrets, this.#failedClosed),
    );
  }

  #registerInitialSecrets(initialSecrets: unknown): void {
    try {
      if (
        (typeof initialSecrets !== 'object' &&
          typeof initialSecrets !== 'string') ||
        initialSecrets === null
      ) {
        this.#failedClosed = true;
        return;
      }
      const iterable =
        typeof initialSecrets === 'string'
          ? Object(initialSecrets)
          : initialSecrets;
      const iteratorFactory = Reflect.get(iterable, Symbol.iterator);
      if (typeof iteratorFactory !== 'function') {
        this.#failedClosed = true;
        return;
      }
      const iterator = Reflect.apply(iteratorFactory, iterable, []);
      if (typeof iterator !== 'object' || iterator === null) {
        this.#failedClosed = true;
        return;
      }

      for (let pulls = 1; pulls <= MAX_REGISTERED_SECRETS + 1; pulls += 1) {
        const next = Reflect.get(iterator, 'next');
        if (typeof next !== 'function') {
          this.#failedClosed = true;
          return;
        }
        const result = Reflect.apply(next, iterator, []);
        if (typeof result !== 'object' || result === null) {
          this.#failedClosed = true;
          return;
        }
        if (Reflect.get(result, 'done')) {
          return;
        }
        if (pulls > MAX_REGISTERED_SECRETS) {
          this.#failedClosed = true;
          return;
        }
        this.register(Reflect.get(result, 'value'));
        if (this.#failedClosed) {
          return;
        }
      }
    } catch {
      this.#failedClosed = true;
    }
  }
}

export function createSecretRedactor(
  initialSecrets: Iterable<string> = [],
): SecretRedactor {
  return new DefaultSecretRedactor(initialSecrets);
}
