import type {
  CredentialProvider,
  LockedOAuthTransactionState,
} from './credential-provider.js';
import type { GrantedOAuthScope } from './types.js';
import { GRANTED_OAUTH_SCOPES } from './types.js';

export type AuthStatus =
  | { readonly kind: 'loggedOut' }
  | {
      readonly kind: 'authenticated';
      readonly userId: string;
      readonly tenantId: string;
      readonly clientId: string;
      readonly scopes: readonly GrantedOAuthScope[];
      readonly expiresAtMs?: number;
    }
  | { readonly kind: 'invalid'; readonly message: string }
  | { readonly kind: 'indeterminate'; readonly message: string };

export interface StatusService {
  status(): Promise<AuthStatus>;
}

const INVALID_MESSAGE = 'The OAuth grant is no longer valid.';
const INDETERMINATE_MESSAGE = 'Authentication status could not be determined.';

function ownMethod<TFunction>(value: unknown, key: string): TFunction {
  if (typeof value !== 'object' || value === null) throw new TypeError();
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (
    descriptor === undefined ||
    !descriptor.enumerable ||
    !Object.hasOwn(descriptor, 'value') ||
    typeof descriptor.value !== 'function'
  ) {
    throw new TypeError();
  }
  return descriptor.value as TFunction;
}

function ownDataValue(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null) throw new TypeError();
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (
    descriptor === undefined ||
    !descriptor.enumerable ||
    !Object.hasOwn(descriptor, 'value')
  ) {
    throw new TypeError();
  }
  return descriptor.value;
}

function denseScopes(value: unknown): readonly GrantedOAuthScope[] {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype
  ) {
    throw new TypeError();
  }
  const length = Object.getOwnPropertyDescriptor(value, 'length')?.value;
  if (
    !Number.isSafeInteger(length) ||
    length < 1 ||
    length > GRANTED_OAUTH_SCOPES.length ||
    Reflect.ownKeys(value).length !== length + 1
  ) {
    throw new TypeError();
  }
  const scopes: GrantedOAuthScope[] = [];
  for (let index = 0; index < length; index += 1) {
    const item = Object.getOwnPropertyDescriptor(value, String(index));
    if (item === undefined || !Object.hasOwn(item, 'value')) {
      throw new TypeError();
    }
    if (
      typeof item.value !== 'string' ||
      !GRANTED_OAUTH_SCOPES.includes(item.value as GrantedOAuthScope)
    ) {
      throw new TypeError();
    }
    scopes.push(item.value as GrantedOAuthScope);
  }
  if (new Set(scopes).size !== scopes.length) throw new TypeError();
  return Object.freeze(scopes);
}

function statusForState(state: LockedOAuthTransactionState): AuthStatus {
  const kind = ownDataValue(state, 'kind');
  if (kind === 'absent') return Object.freeze({ kind: 'loggedOut' });
  if (kind === 'invalidGrant') {
    return Object.freeze({ kind: 'invalid', message: INVALID_MESSAGE });
  }
  if (kind !== 'authenticated') throw new TypeError();
  const authorization = ownDataValue(state, 'authorization');
  const scopes = denseScopes(ownDataValue(authorization, 'scopes'));
  const userId = ownDataValue(authorization, 'userId');
  const tenantId = ownDataValue(authorization, 'tenantId');
  const clientId = ownDataValue(authorization, 'clientId');
  const expiresAtMs = Object.getOwnPropertyDescriptor(
    authorization,
    'expiresAtMs',
  )?.value;
  if (
    typeof userId !== 'string' ||
    userId.trim().length === 0 ||
    typeof tenantId !== 'string' ||
    tenantId.trim().length === 0 ||
    typeof clientId !== 'string' ||
    clientId.trim().length === 0 ||
    (expiresAtMs !== undefined &&
      (!Number.isSafeInteger(expiresAtMs) || expiresAtMs <= 0))
  ) {
    throw new TypeError();
  }
  return Object.freeze({
    kind: 'authenticated',
    userId,
    tenantId,
    clientId,
    scopes,
    ...(expiresAtMs === undefined ? {} : { expiresAtMs }),
  });
}

export function createStatusService(input: {
  readonly provider: CredentialProvider;
}): StatusService {
  let provider: CredentialProvider;
  let runOAuthTransaction: CredentialProvider['runOAuthTransaction'];
  try {
    const descriptor = Object.getOwnPropertyDescriptor(input, 'provider');
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !Object.hasOwn(descriptor, 'value')
    ) {
      throw new TypeError();
    }
    provider = descriptor.value as CredentialProvider;
    runOAuthTransaction = ownMethod<CredentialProvider['runOAuthTransaction']>(
      provider,
      'runOAuthTransaction',
    );
  } catch {
    throw new TypeError('Status service configuration is invalid.');
  }
  return Object.freeze({
    async status() {
      try {
        return (await runOAuthTransaction.call(provider, async (state) =>
          Object.freeze({ result: statusForState(state) }),
        )) as AuthStatus;
      } catch {
        return Object.freeze({
          kind: 'indeterminate',
          message: INDETERMINATE_MESSAGE,
        });
      }
    },
  });
}
