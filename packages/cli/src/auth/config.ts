import { AuthError } from './errors.js';
import {
  GRANTED_OAUTH_SCOPES,
  type AllowedApiOrigins,
  type GrantedOAuthScope,
  type ResolvedAuthorization,
} from './types.js';

const grantedScopeSet: ReadonlySet<string> = new Set(GRANTED_OAUTH_SCOPES);
const MAX_CONFIGURATION_ARRAY_LENGTH = 64;

function configurationError(field: string): AuthError {
  return new AuthError({
    code: 'AUTH_CONFIGURATION_INVALID',
    context: { field },
  });
}

export function parseNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw configurationError(field);
  }

  return value;
}

export function parseExactHttpOrigin(value: unknown, field: string): string {
  const origin = parseNonEmptyString(value, field);
  let parsed: URL;

  try {
    parsed = new URL(origin);
  } catch {
    throw configurationError(field);
  }

  if (origin !== parsed.origin) {
    throw configurationError(field);
  }

  const isSecureOrLoopback =
    parsed.protocol === 'https:' ||
    (parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]'));
  if (
    !isSecureOrLoopback ||
    parsed.origin === 'null' ||
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.pathname !== '/' ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0 ||
    parsed.hostname.includes('*')
  ) {
    throw configurationError(field);
  }

  return parsed.origin;
}

function parseStrictConfigurationArray<T>(input: {
  readonly field: string;
  readonly parseItem: (value: unknown) => T;
  readonly value: unknown;
}): readonly T[] {
  try {
    if (
      !Array.isArray(input.value) ||
      Object.getPrototypeOf(input.value) !== Array.prototype
    ) {
      throw configurationError(input.field);
    }

    const lengthDescriptor = Object.getOwnPropertyDescriptor(
      input.value,
      'length',
    );
    if (
      lengthDescriptor === undefined ||
      !Object.hasOwn(lengthDescriptor, 'value') ||
      typeof lengthDescriptor.value !== 'number' ||
      !Number.isSafeInteger(lengthDescriptor.value) ||
      lengthDescriptor.value < 1 ||
      lengthDescriptor.value > MAX_CONFIGURATION_ARRAY_LENGTH
    ) {
      throw configurationError(input.field);
    }

    const ownKeys = Reflect.ownKeys(input.value);
    if (ownKeys.length !== lengthDescriptor.value + 1) {
      throw configurationError(input.field);
    }

    const parsed: T[] = [];
    for (let index = 0; index < lengthDescriptor.value; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(
        input.value,
        String(index),
      );
      if (
        descriptor === undefined ||
        !descriptor.enumerable ||
        !Object.hasOwn(descriptor, 'value') ||
        descriptor.value === undefined
      ) {
        throw configurationError(input.field);
      }
      parsed.push(input.parseItem(descriptor.value));
    }

    return parsed;
  } catch (error) {
    if (error instanceof AuthError && error.context.field === input.field) {
      throw error;
    }
    throw configurationError(input.field);
  }
}

function uniqueValues<T>(values: readonly T[]): T[] {
  const unique = new Set<T>();
  const result: T[] = [];
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (value !== undefined && !unique.has(value)) {
      unique.add(value);
      result.push(value);
    }
  }
  return result;
}

export function parseAllowedOrigins(value: unknown): AllowedApiOrigins {
  const origins = parseStrictConfigurationArray({
    field: 'allowedApiOrigins',
    parseItem: (origin) => parseExactHttpOrigin(origin, 'allowedApiOrigins'),
    value,
  });
  const uniqueOrigins = uniqueValues(origins);
  const [first, ...rest] = uniqueOrigins;

  if (first === undefined) {
    throw configurationError('allowedApiOrigins');
  }

  return [first, ...rest];
}

export function createApiKeyAuthorization(input: {
  readonly source: 'direct' | 'environment' | 'configuredFile';
  readonly bearerToken: string;
  readonly allowedApiOrigins: unknown;
}): Extract<ResolvedAuthorization, { kind: 'apiKey' }> {
  if (
    input.source !== 'direct' &&
    input.source !== 'environment' &&
    input.source !== 'configuredFile'
  ) {
    throw configurationError('source');
  }

  return {
    kind: 'apiKey',
    source: input.source,
    bearerToken: parseNonEmptyString(input.bearerToken, 'bearerToken'),
    allowedApiOrigins: parseAllowedOrigins(input.allowedApiOrigins),
  };
}

export function createOAuthAuthorization(input: {
  readonly bearerToken: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly clientId: string;
  readonly scopes: readonly GrantedOAuthScope[];
  readonly expiresAtMs?: number;
  readonly allowedApiOrigins: unknown;
}): Extract<ResolvedAuthorization, { kind: 'oauth' }> {
  const scopes = parseStrictConfigurationArray({
    field: 'scopes',
    parseItem: parseGrantedOAuthScope,
    value: input.scopes,
  });
  if (
    input.expiresAtMs !== undefined &&
    (!Number.isFinite(input.expiresAtMs) || input.expiresAtMs <= 0)
  ) {
    throw configurationError('expiresAtMs');
  }

  return {
    kind: 'oauth',
    bearerToken: parseNonEmptyString(input.bearerToken, 'bearerToken'),
    tenantId: parseNonEmptyString(input.tenantId, 'tenantId'),
    userId: parseNonEmptyString(input.userId, 'userId'),
    clientId: parseNonEmptyString(input.clientId, 'clientId'),
    scopes: uniqueValues(scopes),
    ...(input.expiresAtMs === undefined
      ? {}
      : { expiresAtMs: input.expiresAtMs }),
    allowedApiOrigins: parseAllowedOrigins(input.allowedApiOrigins),
  };
}

function parseGrantedOAuthScope(value: unknown): GrantedOAuthScope {
  if (typeof value !== 'string' || !grantedScopeSet.has(value)) {
    throw configurationError('scopes');
  }
  if (
    value === 'shareable_links:manage' ||
    value === 'user:org:read' ||
    value === 'offline_access'
  ) {
    return value;
  }
  throw configurationError('scopes');
}
