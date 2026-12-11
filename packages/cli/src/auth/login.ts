import type { CredentialLock } from './adapters/file-lock.js';
import { parseExactHttpOrigin, parseNonEmptyString } from './config.js';
import { AuthError } from './errors.js';
import type {
  listenForOAuthCallback,
  OAuthCallbackSession,
} from './loopback-callback.js';
import type {
  AuthorizationCodeResult,
  AuthorizationAttempt,
  OAuthProtocolClient,
  OAuthUserInfo,
  DeviceAuthorizationInput,
} from './oauth-client.js';
import { createSecretRedactor } from './redaction.js';
import { createStoredOAuthGrant } from './stored-grant.js';
import {
  GRANTED_OAUTH_SCOPES,
  type CredentialStore,
  type GrantedOAuthScope,
  type StoredOAuthGrant,
} from './types.js';

export type LoginInput =
  | {
      readonly mode?: 'browser';
      readonly timeoutMs: number;
      readonly onAuthorizationUrl: (url: URL) => Promise<void>;
    }
  | ({ readonly mode: 'device' } & DeviceAuthorizationInput);

export interface LoginService {
  login(input: LoginInput): Promise<StoredOAuthGrant>;
}

export type CreateLoginServiceInput = {
  /** Trusted OAuth issuer configured by the command layer. */
  readonly issuer: URL;
  readonly clientId: string;
  readonly oauth: OAuthProtocolClient;
  readonly store: CredentialStore;
  readonly lock: CredentialLock;
  readonly listen: typeof listenForOAuthCallback;
  readonly now: () => number;
};

const loginError = (): AuthError =>
  new AuthError({ code: 'AUTH_LOGIN_FAILED' });

const configurationError = (field: string): AuthError =>
  new AuthError({
    code: 'AUTH_CONFIGURATION_INVALID',
    context: { field },
  });

const PRESERVED_LOGIN_ERROR_CODES = new Set([
  'AUTH_CREDENTIAL_STORE_UNAVAILABLE',
  'AUTH_CREDENTIAL_STORE_WRITE_FAILED',
  'AUTH_LOGIN_TIMED_OUT',
] as const);

type PreservedLoginErrorCode = typeof PRESERVED_LOGIN_ERROR_CODES extends Set<
  infer Code
>
  ? Code
  : never;

function normalizeLoginFailure(error: unknown): AuthError {
  try {
    if (!(error instanceof AuthError)) return loginError();
    const codeDescriptor = Object.getOwnPropertyDescriptor(error, 'code');
    if (
      codeDescriptor !== undefined &&
      Object.hasOwn(codeDescriptor, 'value') &&
      typeof codeDescriptor.value === 'string' &&
      PRESERVED_LOGIN_ERROR_CODES.has(
        codeDescriptor.value as PreservedLoginErrorCode,
      )
    ) {
      return new AuthError({
        code: codeDescriptor.value as PreservedLoginErrorCode,
      });
    }
  } catch {
    // Never inspect an adversarial thrown value again.
  }
  return loginError();
}

function ownDataValues(
  value: unknown,
  input: {
    readonly allowedKeys: readonly string[];
    readonly requiredKeys: readonly string[];
  },
): Readonly<Record<string, unknown>> {
  try {
    if (
      typeof value !== 'object' ||
      value === null ||
      Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype
    ) {
      throw loginError();
    }
    const keys = Reflect.ownKeys(value);
    if (
      keys.some(
        (key) => typeof key !== 'string' || !input.allowedKeys.includes(key),
      ) ||
      input.requiredKeys.some((key) => !keys.includes(key))
    ) {
      throw loginError();
    }
    const result: Record<string, unknown> = {};
    for (const key of keys as string[]) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (
        descriptor === undefined ||
        !descriptor.enumerable ||
        !Object.hasOwn(descriptor, 'value')
      ) {
        throw loginError();
      }
      result[key] = descriptor.value;
    }
    return result;
  } catch {
    throw loginError();
  }
}

function exactDenseArray(value: unknown, length: number): readonly unknown[] {
  try {
    if (
      !Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Array.prototype
    ) {
      throw loginError();
    }
    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length');
    const keys = Reflect.ownKeys(value);
    if (
      lengthDescriptor === undefined ||
      !Object.hasOwn(lengthDescriptor, 'value') ||
      lengthDescriptor.value !== length ||
      keys.length !== length + 1
    ) {
      throw loginError();
    }
    const result: unknown[] = [];
    for (let index = 0; index < length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (
        descriptor === undefined ||
        !descriptor.enumerable ||
        !Object.hasOwn(descriptor, 'value')
      ) {
        throw loginError();
      }
      result.push(descriptor.value);
    }
    return result;
  } catch {
    throw loginError();
  }
}

function snapshotAuthorizationResult(
  value: AuthorizationCodeResult,
): AuthorizationCodeResult & { readonly refreshToken: string } {
  const values = ownDataValues(value, {
    allowedKeys: [
      'accessToken',
      'refreshToken',
      'tokenType',
      'expiresAtMs',
      'grantedScopes',
      'authorizationScopes',
    ],
    requiredKeys: [
      'accessToken',
      'refreshToken',
      'tokenType',
      'grantedScopes',
      'authorizationScopes',
    ],
  });
  const grantedScopes = exactDenseArray(values.grantedScopes, 3);
  const authorizationScopes = exactDenseArray(values.authorizationScopes, 1);
  const grantedScopeSet = new Set(grantedScopes);
  const hasExpiresAtMs = Object.hasOwn(values, 'expiresAtMs');
  if (
    typeof values.accessToken !== 'string' ||
    values.accessToken.length === 0 ||
    typeof values.refreshToken !== 'string' ||
    values.refreshToken.length === 0 ||
    values.tokenType !== 'bearer' ||
    grantedScopeSet.size !== GRANTED_OAUTH_SCOPES.length ||
    !GRANTED_OAUTH_SCOPES.every((scope) => grantedScopeSet.has(scope)) ||
    authorizationScopes[0] !== 'shareable_links:manage' ||
    (hasExpiresAtMs &&
      (typeof values.expiresAtMs !== 'number' ||
        !Number.isSafeInteger(values.expiresAtMs) ||
        values.expiresAtMs <= 0))
  ) {
    throw loginError();
  }
  return Object.freeze({
    accessToken: values.accessToken,
    refreshToken: values.refreshToken,
    tokenType: 'bearer',
    ...(!hasExpiresAtMs ? {} : { expiresAtMs: values.expiresAtMs as number }),
    grantedScopes: Object.freeze(grantedScopes as GrantedOAuthScope[]),
    authorizationScopes: Object.freeze(['shareable_links:manage'] as const),
  });
}

function validateUserInfo(value: OAuthUserInfo): OAuthUserInfo {
  try {
    return {
      userId: parseNonEmptyString(value.userId, 'userId'),
      tenantId: parseNonEmptyString(value.tenantId, 'tenantId'),
    };
  } catch {
    throw loginError();
  }
}

function protocolConfiguration(input: OAuthProtocolClient): {
  readonly issuer: string;
  readonly clientId: string;
} {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(input, 'configuration');
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !Object.hasOwn(descriptor, 'value') ||
      descriptor.writable !== false ||
      descriptor.configurable !== false ||
      !Object.isFrozen(descriptor.value)
    ) {
      throw configurationError('oauth');
    }
    const values = ownDataValues(descriptor.value, {
      allowedKeys: ['issuer', 'clientId'],
      requiredKeys: ['issuer', 'clientId'],
    });
    if (
      Reflect.ownKeys(values).length !== 2 ||
      typeof values.issuer !== 'string' ||
      typeof values.clientId !== 'string'
    ) {
      throw configurationError('oauth');
    }
    return { issuer: values.issuer, clientId: values.clientId };
  } catch {
    throw configurationError('oauth');
  }
}

function validateConstructorInput(input: CreateLoginServiceInput): {
  readonly issuer: string;
  readonly clientId: string;
  readonly oauth: OAuthProtocolClient;
  readonly store: CredentialStore;
  readonly lock: CredentialLock;
  readonly listen: typeof listenForOAuthCallback;
  readonly now: () => number;
} {
  let issuer: string;
  try {
    if (
      input.issuer.pathname !== '/' ||
      input.issuer.search.length > 0 ||
      input.issuer.hash.length > 0 ||
      input.issuer.username.length > 0 ||
      input.issuer.password.length > 0
    ) {
      throw configurationError('issuer');
    }
    issuer = parseExactHttpOrigin(input.issuer.origin, 'issuer');
  } catch {
    throw configurationError('issuer');
  }

  let clientId: string;
  try {
    clientId = parseNonEmptyString(input.clientId, 'clientId');
  } catch {
    throw configurationError('clientId');
  }
  let oauth: OAuthProtocolClient;
  let store: CredentialStore;
  let lock: CredentialLock;
  let listen: typeof listenForOAuthCallback;
  let now: () => number;
  try {
    oauth = input.oauth;
    store = input.store;
    lock = input.lock;
    listen = input.listen;
    now = input.now;
    if (
      typeof oauth !== 'object' ||
      oauth === null ||
      typeof oauth.createAuthorizationAttempt !== 'function' ||
      typeof oauth.disposeAuthorizationAttempt !== 'function' ||
      typeof oauth.exchangeAuthorizationCode !== 'function' ||
      typeof oauth.fetchUserInfo !== 'function' ||
      typeof store !== 'object' ||
      store === null ||
      typeof store.replace !== 'function' ||
      typeof lock !== 'object' ||
      lock === null ||
      typeof lock.runExclusive !== 'function' ||
      typeof listen !== 'function' ||
      typeof now !== 'function'
    ) {
      throw configurationError('dependencies');
    }
  } catch {
    throw configurationError('dependencies');
  }
  const configured = protocolConfiguration(oauth);
  if (configured.issuer !== issuer || configured.clientId !== clientId) {
    throw configurationError('oauth');
  }
  return { issuer, clientId, oauth, store, lock, listen, now };
}

export function createLoginService(
  input: CreateLoginServiceInput,
): LoginService {
  const { issuer, clientId, oauth, store, lock, listen, now } =
    validateConstructorInput(input);

  return {
    async login(loginInput) {
      let session: OAuthCallbackSession | undefined;
      let attempt: AuthorizationAttempt | undefined;
      let callbackUrl: URL | undefined;
      let completedGrant: StoredOAuthGrant | undefined;
      let failure: AuthError | undefined;
      try {
        const timeoutMs = loginInput.timeoutMs;
        if (
          !Number.isSafeInteger(timeoutMs) ||
          timeoutMs <= 0 ||
          (loginInput.mode === 'device'
            ? typeof loginInput.onVerification !== 'function'
            : typeof loginInput.onAuthorizationUrl !== 'function')
        ) {
          throw loginError();
        }
        const startedAtMs = now();
        const expiresAtMs = startedAtMs + timeoutMs;
        if (
          !Number.isSafeInteger(startedAtMs) ||
          !Number.isSafeInteger(expiresAtMs)
        ) {
          throw loginError();
        }

        let authorization: AuthorizationCodeResult;
        if (loginInput.mode === 'device') {
          if (!oauth.authorizeDevice) throw loginError();
          authorization = snapshotAuthorizationResult(
            await oauth.authorizeDevice(loginInput),
          );
        } else {
          session = await listen({
            callbackPath: '/oauth/callback',
            expiresAtMs,
            redactor: createSecretRedactor(),
            now,
          });
          attempt = await oauth.createAuthorizationAttempt({
            redirectUri: session.redirectUri,
            expiresAtMs,
          });
          await loginInput.onAuthorizationUrl(
            new URL(attempt.authorizationUrl),
          );
          callbackUrl = await session.waitForCallback();
          authorization = snapshotAuthorizationResult(
            await oauth.exchangeAuthorizationCode({ callbackUrl, attempt }),
          );
        }
        const identity = validateUserInfo(
          await oauth.fetchUserInfo({ accessToken: authorization.accessToken }),
        );
        const updatedAtMs = now();
        if (!Number.isSafeInteger(updatedAtMs)) throw loginError();
        const grant = createStoredOAuthGrant({
          version: 1,
          issuer,
          clientId,
          refreshToken: authorization.refreshToken,
          tenantId: identity.tenantId,
          userId: identity.userId,
          grantedScopes: [...GRANTED_OAUTH_SCOPES],
          updatedAt: new Date(updatedAtMs).toISOString(),
        });

        let lockOperationCalls = 0;
        let lockOperationSettled = false;
        let lockOperationSucceeded = false;
        await lock.runExclusive(async () => {
          lockOperationCalls += 1;
          if (lockOperationCalls !== 1) throw loginError();
          try {
            await store.replace(createStoredOAuthGrant(grant));
            lockOperationSucceeded = true;
          } finally {
            lockOperationSettled = true;
          }
        });
        if (
          lockOperationCalls !== 1 ||
          !lockOperationSettled ||
          !lockOperationSucceeded
        ) {
          throw loginError();
        }
        completedGrant = createStoredOAuthGrant(grant);
      } catch (error) {
        failure = normalizeLoginFailure(error);
      } finally {
        if (callbackUrl !== undefined) {
          try {
            callbackUrl.search = '';
            callbackUrl.hash = '';
          } catch {
            // The callback is caller-owned cleanup after a stable outcome.
          }
        }
        if (attempt !== undefined) {
          try {
            oauth.disposeAuthorizationAttempt(attempt);
          } catch (error) {
            failure ??= normalizeLoginFailure(error);
          }
        }
        if (session !== undefined) {
          try {
            await session.close();
          } catch (error) {
            failure ??= normalizeLoginFailure(error);
          }
        }
      }
      if (failure !== undefined) throw failure;
      if (completedGrant === undefined) throw loginError();
      return completedGrant;
    },
  };
}
