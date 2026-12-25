import type {
  CredentialProvider,
  LockedOAuthTransactionDecision,
} from './credential-provider.js';
import { parseExactHttpOrigin } from './config.js';
import type { GrantApi } from './grant-api.js';

export type LogoutResult =
  | { readonly kind: 'alreadyLoggedOut' }
  | { readonly kind: 'loggedOut' }
  | { readonly kind: 'incomplete'; readonly message: string }
  | { readonly kind: 'indeterminate'; readonly message: string };

export interface LogoutService {
  logout(): Promise<LogoutResult>;
}

const REMOTE_INDETERMINATE = 'OAuth logout could not be completed remotely.';
const INDETERMINATE = 'OAuth logout could not be completed.';
const INCOMPLETE =
  'The remote OAuth grant was revoked, but the local credential could not be removed.';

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

function ownMethod<TFunction>(value: unknown, key: string): TFunction {
  const method = ownDataValue(value, key);
  if (typeof method !== 'function') throw new TypeError();
  return method as TFunction;
}

function denseStringArray(value: unknown): readonly string[] {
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
    length > 64 ||
    Reflect.ownKeys(value).length !== length + 1
  ) {
    throw new TypeError();
  }
  const result: string[] = [];
  for (let index = 0; index < length; index += 1) {
    const item = Object.getOwnPropertyDescriptor(value, String(index));
    if (
      item === undefined ||
      !Object.hasOwn(item, 'value') ||
      typeof item.value !== 'string'
    ) {
      throw new TypeError();
    }
    result.push(parseExactHttpOrigin(item.value, 'allowedApiOrigins'));
  }
  return result;
}

function snapshotTransactionState(state: unknown):
  | { readonly kind: 'absent' }
  | { readonly kind: 'invalidGrant' }
  | {
      readonly kind: 'authenticated';
      readonly accessToken: string;
      readonly allowedApiOrigins: readonly string[];
    } {
  const kind = ownDataValue(state, 'kind');
  if (kind === 'absent') return { kind: 'absent' };
  if (kind === 'invalidGrant') return { kind: 'invalidGrant' };
  if (kind !== 'authenticated') throw new TypeError();
  const authorization = ownDataValue(state, 'authorization');
  const accessToken = ownDataValue(authorization, 'bearerToken');
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw new TypeError();
  }
  return {
    kind: 'authenticated',
    accessToken,
    allowedApiOrigins: denseStringArray(
      ownDataValue(authorization, 'allowedApiOrigins'),
    ),
  };
}

export function createLogoutService(input: {
  readonly provider: CredentialProvider;
  readonly grantApi: GrantApi;
  readonly apiOrigin: string;
}): LogoutService {
  let provider: CredentialProvider;
  let grantApi: GrantApi;
  let apiOrigin: string;
  let runOAuthTransaction: CredentialProvider['runOAuthTransaction'];
  let revokeCurrent: GrantApi['revokeCurrent'];
  try {
    provider = ownDataValue(input, 'provider') as CredentialProvider;
    grantApi = ownDataValue(input, 'grantApi') as GrantApi;
    apiOrigin = parseExactHttpOrigin(
      ownDataValue(input, 'apiOrigin'),
      'apiOrigin',
    );
    runOAuthTransaction = ownMethod<CredentialProvider['runOAuthTransaction']>(
      provider,
      'runOAuthTransaction',
    );
    revokeCurrent = ownMethod<GrantApi['revokeCurrent']>(
      grantApi,
      'revokeCurrent',
    );
  } catch {
    throw new TypeError('Logout service configuration is invalid.');
  }

  return Object.freeze({
    async logout() {
      try {
        return (await runOAuthTransaction.call(
          provider,
          async (
            state,
          ): Promise<LockedOAuthTransactionDecision<LogoutResult>> => {
            const snapshot = snapshotTransactionState(state);
            if (snapshot.kind === 'absent') {
              return Object.freeze({
                result: Object.freeze({ kind: 'alreadyLoggedOut' }),
              });
            }
            if (snapshot.kind === 'invalidGrant') {
              return Object.freeze({
                result: Object.freeze({ kind: 'loggedOut' }),
                deleteLocal: true,
              });
            }
            if (!snapshot.allowedApiOrigins.includes(apiOrigin)) {
              return Object.freeze({
                result: Object.freeze({
                  kind: 'indeterminate',
                  message: INDETERMINATE,
                }),
              });
            }
            const revoked = await revokeCurrent.call(grantApi, {
              apiOrigin,
              accessToken: snapshot.accessToken,
            });
            if (revoked !== 'revoked') {
              return Object.freeze({
                result: Object.freeze({
                  kind: 'indeterminate',
                  message: REMOTE_INDETERMINATE,
                }),
              });
            }
            return Object.freeze({
              result: Object.freeze({ kind: 'loggedOut' }),
              deleteLocal: true,
            });
          },
        )) as LogoutResult;
      } catch (error) {
        let deleteFailure = false;
        try {
          deleteFailure =
            typeof error === 'object' &&
            error !== null &&
            Object.getOwnPropertyDescriptor(error, 'code')?.value ===
              'AUTH_CREDENTIAL_STORE_DELETE_FAILED';
        } catch {
          deleteFailure = false;
        }
        return Object.freeze(
          deleteFailure
            ? { kind: 'incomplete', message: INCOMPLETE }
            : { kind: 'indeterminate', message: INDETERMINATE },
        );
      }
    },
  });
}
