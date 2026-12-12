import { parseExactHttpOrigin, parseNonEmptyString } from './config.js';
import { AuthError } from './errors.js';
import {
  GRANTED_OAUTH_SCOPES,
  type GrantedOAuthScope,
  type StoredOAuthGrant,
} from './types.js';

const STORED_GRANT_KEYS = [
  'version',
  'issuer',
  'clientId',
  'refreshToken',
  'tenantId',
  'userId',
  'grantedScopes',
  'updatedAt',
] as const;

const grantedScopeSet: ReadonlySet<string> = new Set(GRANTED_OAUTH_SCOPES);
const MAX_STORED_SCOPE_COUNT = 64;

type StoredGrantKey = (typeof STORED_GRANT_KEYS)[number];
type StoredGrantValues = Record<StoredGrantKey, unknown>;

function invalidStoredGrant(field?: string): AuthError {
  return new AuthError({
    code: 'AUTH_STORED_GRANT_INVALID',
    context: field === undefined ? undefined : { field },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  try {
    return !Array.isArray(value);
  } catch {
    throw invalidStoredGrant();
  }
}

function isArray(value: unknown, field: string): value is unknown[] {
  try {
    return Array.isArray(value);
  } catch {
    throw invalidStoredGrant(field);
  }
}

function getPrototype(value: object, field: string): object | null {
  try {
    return Object.getPrototypeOf(value);
  } catch {
    throw invalidStoredGrant(field);
  }
}

function getOwnKeys(value: object, field: string): readonly PropertyKey[] {
  try {
    return Reflect.ownKeys(value);
  } catch {
    throw invalidStoredGrant(field);
  }
}

function getOwnDescriptor(
  value: object,
  key: PropertyKey,
  field: string,
): PropertyDescriptor | undefined {
  try {
    return Object.getOwnPropertyDescriptor(value, key);
  } catch {
    throw invalidStoredGrant(field);
  }
}

function parseStoredString(value: unknown, field: string): string {
  try {
    return parseNonEmptyString(value, field);
  } catch {
    throw invalidStoredGrant(field);
  }
}

function parseGrantedScopes(value: unknown): readonly GrantedOAuthScope[] {
  const field = 'grantedScopes';
  if (
    !isArray(value, field) ||
    getPrototype(value, field) !== Array.prototype
  ) {
    throw invalidStoredGrant(field);
  }

  const lengthDescriptor = getOwnDescriptor(value, 'length', field);
  if (
    lengthDescriptor === undefined ||
    !Object.hasOwn(lengthDescriptor, 'value') ||
    typeof lengthDescriptor.value !== 'number' ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    lengthDescriptor.value < 0 ||
    lengthDescriptor.value > MAX_STORED_SCOPE_COUNT ||
    getOwnKeys(value, field).length !== lengthDescriptor.value + 1
  ) {
    throw invalidStoredGrant(field);
  }

  const scopes: GrantedOAuthScope[] = [];
  const includedScopes = new Set<GrantedOAuthScope>();
  for (let index = 0; index < lengthDescriptor.value; index += 1) {
    const descriptor = getOwnDescriptor(value, String(index), field);
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !Object.hasOwn(descriptor, 'value') ||
      typeof descriptor.value !== 'string'
    ) {
      throw invalidStoredGrant(field);
    }
    if (
      isGrantedOAuthScope(descriptor.value) &&
      !includedScopes.has(descriptor.value)
    ) {
      includedScopes.add(descriptor.value);
      scopes.push(descriptor.value);
    }
  }
  return scopes;
}

function isGrantedOAuthScope(value: string): value is GrantedOAuthScope {
  return grantedScopeSet.has(value);
}

function parseUpdatedAt(value: unknown): string {
  const updatedAt = parseStoredString(value, 'updatedAt');
  const milliseconds = Date.parse(updatedAt);
  if (
    !Number.isFinite(milliseconds) ||
    new Date(milliseconds).toISOString() !== updatedAt
  ) {
    throw invalidStoredGrant('updatedAt');
  }
  return updatedAt;
}

function parseStoredOAuthGrantValue(value: unknown): StoredOAuthGrant {
  if (!isRecord(value)) {
    throw invalidStoredGrant();
  }

  const ownKeys = getOwnKeys(value, 'record');
  if (ownKeys.some((key) => typeof key !== 'string')) {
    throw invalidStoredGrant('record');
  }
  const actualKeys = ownKeys.map(String).sort();
  const expectedKeys = [...STORED_GRANT_KEYS].sort();
  if (
    actualKeys.length !== expectedKeys.length ||
    actualKeys.some((key, index) => key !== expectedKeys[index])
  ) {
    throw invalidStoredGrant('record');
  }
  const values = {} as StoredGrantValues;
  for (const key of STORED_GRANT_KEYS) {
    const descriptor = getOwnDescriptor(value, key, 'record');
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !Object.hasOwn(descriptor, 'value')
    ) {
      throw invalidStoredGrant('record');
    }
    values[key] = descriptor.value;
  }
  if (values.version !== 1) {
    throw invalidStoredGrant('version');
  }

  let issuer: string;
  try {
    issuer = parseExactHttpOrigin(values.issuer, 'issuer');
  } catch {
    throw invalidStoredGrant('issuer');
  }

  return {
    version: 1,
    issuer,
    clientId: parseStoredString(values.clientId, 'clientId'),
    refreshToken: parseStoredString(values.refreshToken, 'refreshToken'),
    tenantId: parseStoredString(values.tenantId, 'tenantId'),
    userId: parseStoredString(values.userId, 'userId'),
    grantedScopes: parseGrantedScopes(values.grantedScopes),
    updatedAt: parseUpdatedAt(values.updatedAt),
  };
}

export function parseStoredOAuthGrant(value: unknown): StoredOAuthGrant {
  return parseStoredOAuthGrantValue(value);
}

export function createStoredOAuthGrant(value: unknown): StoredOAuthGrant {
  return parseStoredOAuthGrant(value);
}

export function serializeStoredOAuthGrant(value: unknown): string {
  const grant = parseStoredOAuthGrant(value);
  return JSON.stringify(grant);
}
