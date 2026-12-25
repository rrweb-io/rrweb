import { createHash } from 'node:crypto';
import { isProxy } from 'node:util/types';

import type { CredentialLock } from './adapters/file-lock.js';
import {
  createApiKeyAuthorization,
  createOAuthAuthorization,
} from './config.js';
import { AuthError, type AuthErrorCode } from './errors.js';
import { isTrustedInvalidGrantFailure } from './internal/refresh-failure.js';
import type {
  OAuthProtocolClient,
  OAuthUserInfo,
  RefreshResult,
} from './oauth-client.js';
import { parseStoredOAuthGrant } from './stored-grant.js';
import {
  GRANTED_OAUTH_SCOPES,
  type CredentialStore,
  type CredentialStoreRead,
  type ResolvedAuthorization,
  type StoredOAuthGrant,
} from './types.js';

type ApiKeySource = 'configuredFile' | 'direct' | 'environment';

export type CredentialCandidates = Readonly<{
  direct?: readonly string[];
  environment?: readonly string[];
  configuredFile?: readonly string[];
}>;

export interface CredentialProvider {
  /**
   * Resolve a credential only after the exact API origin has been authorized.
   * Callers must resolve separately for every distinct request origin.
   */
  resolve(input: {
    readonly apiOrigin: string;
    readonly candidates?: CredentialCandidates;
  }): Promise<ResolvedAuthorization>;
  /**
   * Run an OAuth-only operation while the provider's credential lock remains
   * held. This is the only surface used by status and remote-first logout.
   */
  runOAuthTransaction<TResult>(
    operation: (
      state: LockedOAuthTransactionState,
    ) => Promise<LockedOAuthTransactionDecision<TResult>>,
  ): Promise<TResult>;
}

export type LockedOAuthTransactionState =
  | { readonly kind: 'absent' }
  | { readonly kind: 'invalidGrant' }
  | {
      readonly kind: 'authenticated';
      readonly authorization: Extract<
        ResolvedAuthorization,
        { readonly kind: 'oauth' }
      >;
    };

export type LockedOAuthTransactionDecision<TResult> = Readonly<{
  readonly result: TResult;
  readonly deleteLocal?: boolean;
}>;

export type CreateCredentialProviderInput = {
  readonly issuer: URL;
  readonly clientId: string;
  readonly store: CredentialStore;
  readonly lock: CredentialLock;
  readonly oauth: OAuthProtocolClient;
  readonly allowedApiOrigins: readonly [string, ...string[]];
  readonly now: () => number;
  readonly refreshBeforeExpiryMs: number;
};

type LockedOutcome =
  | { readonly status: 'error'; readonly code: AuthErrorCode }
  | { readonly status: 'resolved'; readonly value: ResolvedAuthorization }
  | { readonly status: 'transaction'; readonly value: unknown };

type ReadSnapshot =
  | { readonly status: 'absent' }
  | { readonly status: 'invalid' }
  | { readonly status: 'present'; readonly grant: unknown }
  | { readonly status: 'unavailable' };

type DeferredCandidate =
  | { readonly status: 'absent' }
  | { readonly status: 'invalid' }
  | { readonly status: 'present'; readonly value: string };

type ProtocolOperations = {
  readonly fetchUserInfo: OAuthProtocolClient['fetchUserInfo'];
  readonly refresh: OAuthProtocolClient['refresh'];
};

const LOCK_CALLBACK_RESULT = Symbol('credential-provider-lock-callback');
const NATIVE_PROMISE_THEN = Promise.prototype.then;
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

function authError(code: AuthErrorCode, field?: string): AuthError {
  return new AuthError({
    code,
    context: field === undefined ? undefined : { field },
  });
}

function configurationError(field?: string): AuthError {
  return authError('AUTH_CONFIGURATION_INVALID', field);
}

function canonicalIssuer(value: unknown): URL {
  try {
    if (!(value instanceof URL)) throw configurationError('issuer');
    const hrefDescriptor = Object.getOwnPropertyDescriptor(
      URL.prototype,
      'href',
    );
    const hrefGetter = hrefDescriptor?.get;
    if (typeof hrefGetter !== 'function') throw configurationError('issuer');
    const href = hrefGetter.call(value) as unknown;
    if (typeof href !== 'string') throw configurationError('issuer');
    const issuer = new URL(href);
    const isSecureOrLoopback =
      issuer.protocol === 'https:' ||
      (issuer.protocol === 'http:' &&
        (issuer.hostname === '127.0.0.1' || issuer.hostname === '[::1]'));
    if (
      !isSecureOrLoopback ||
      issuer.username.length > 0 ||
      issuer.password.length > 0 ||
      issuer.pathname !== '/' ||
      issuer.search.length > 0 ||
      issuer.hash.length > 0 ||
      href !== `${issuer.origin}/`
    ) {
      throw configurationError('issuer');
    }
    return issuer;
  } catch {
    throw configurationError('issuer');
  }
}

function nonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw configurationError(field);
  }
  return value;
}

function exactOrigin(value: unknown, field: string): string {
  try {
    const text = nonEmptyString(value, field);
    const parsed = new URL(text);
    const isSecureOrLoopback =
      parsed.protocol === 'https:' ||
      (parsed.protocol === 'http:' &&
        (parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]'));
    if (
      !isSecureOrLoopback ||
      parsed.origin === 'null' ||
      text !== parsed.origin ||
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
  } catch {
    throw configurationError(field);
  }
}

function exactDenseArray(
  value: unknown,
  field: string,
  maximumLength: number,
): readonly unknown[] {
  try {
    if (
      !Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Array.prototype
    ) {
      throw configurationError(field);
    }
    const length = Object.getOwnPropertyDescriptor(value, 'length');
    if (
      length === undefined ||
      !Object.hasOwn(length, 'value') ||
      !Number.isSafeInteger(length.value) ||
      length.value < 0 ||
      length.value > maximumLength ||
      Reflect.ownKeys(value).length !== length.value + 1
    ) {
      throw configurationError(field);
    }
    const result: unknown[] = [];
    for (let index = 0; index < length.value; index += 1) {
      const item = Object.getOwnPropertyDescriptor(value, String(index));
      if (
        item === undefined ||
        !item.enumerable ||
        !Object.hasOwn(item, 'value')
      ) {
        throw configurationError(field);
      }
      result.push(item.value);
    }
    return result;
  } catch {
    throw configurationError(field);
  }
}

function parseAllowedOrigins(value: unknown): readonly [string, ...string[]] {
  const values = exactDenseArray(value, 'allowedApiOrigins', 64);
  if (values.length === 0) {
    throw configurationError('allowedApiOrigins');
  }
  const origins = values.map((item) => exactOrigin(item, 'allowedApiOrigins'));
  if (new Set(origins).size !== origins.length) {
    throw configurationError('allowedApiOrigins');
  }
  return origins as [string, ...string[]];
}

function ownDataValue(value: unknown, key: string): unknown {
  try {
    if (typeof value !== 'object' || value === null) {
      throw configurationError(key);
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined) return undefined;
    if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
      throw configurationError(key);
    }
    return descriptor.value;
  } catch {
    throw configurationError(key);
  }
}

function ownMethod<TFunction>(value: unknown, key: string): TFunction {
  const method = ownDataValue(value, key);
  if (typeof method !== 'function') throw configurationError('dependencies');
  return method as TFunction;
}

function protocolConfiguration(oauth: unknown): {
  readonly clientId: string;
  readonly issuer: string;
  readonly operations: ProtocolOperations;
} {
  try {
    if (typeof oauth !== 'object' || oauth === null) {
      throw configurationError('oauth');
    }
    const descriptor = Object.getOwnPropertyDescriptor(oauth, 'configuration');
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
    const configuration = descriptor.value as unknown;
    if (
      typeof configuration !== 'object' ||
      configuration === null ||
      Object.getPrototypeOf(configuration) !== Object.prototype ||
      Reflect.ownKeys(configuration).length !== 2
    ) {
      throw configurationError('oauth');
    }
    const issuer = ownDataValue(configuration, 'issuer');
    const clientId = ownDataValue(configuration, 'clientId');
    if (typeof issuer !== 'string' || typeof clientId !== 'string') {
      throw configurationError('oauth');
    }
    const refresh = ownMethod<OAuthProtocolClient['refresh']>(oauth, 'refresh');
    const fetchUserInfo = ownMethod<OAuthProtocolClient['fetchUserInfo']>(
      oauth,
      'fetchUserInfo',
    );
    return {
      issuer,
      clientId,
      operations: {
        refresh: (input) =>
          refresh.call(oauth, input) as Promise<RefreshResult>,
        fetchUserInfo: (input) =>
          fetchUserInfo.call(oauth, input) as Promise<OAuthUserInfo>,
      },
    };
  } catch {
    throw configurationError('oauth');
  }
}

function readSnapshot(value: unknown): ReadSnapshot {
  try {
    if (
      typeof value !== 'object' ||
      value === null ||
      Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype
    ) {
      return { status: 'invalid' };
    }
    const keys = Reflect.ownKeys(value);
    if (keys.some((key) => typeof key !== 'string')) {
      return { status: 'invalid' };
    }
    const status = ownDataValue(value, 'status');
    if (status === 'absent' && keys.length === 1) return { status: 'absent' };
    if (status === 'present' && keys.length === 2 && keys.includes('grant')) {
      return { status: 'present', grant: ownDataValue(value, 'grant') };
    }
    if (
      status === 'unavailable' &&
      keys.length === 2 &&
      keys.includes('error')
    ) {
      // The adapter's error is intentionally not inspected or propagated.
      ownDataValue(value, 'error');
      return { status: 'unavailable' };
    }
    return { status: 'invalid' };
  } catch {
    return { status: 'invalid' };
  }
}

function refreshSnapshot(
  value: unknown,
  nowMs: number,
): RefreshResult | undefined {
  try {
    if (
      typeof value !== 'object' ||
      value === null ||
      Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype
    ) {
      return undefined;
    }
    const keys = Reflect.ownKeys(value);
    const allowed = new Set([
      'accessToken',
      'refreshToken',
      'tokenType',
      'expiresAtMs',
      'authorizationScopes',
    ]);
    if (
      keys.some((key) => typeof key !== 'string' || !allowed.has(key)) ||
      !keys.includes('accessToken') ||
      !keys.includes('tokenType') ||
      !keys.includes('authorizationScopes')
    ) {
      return undefined;
    }
    const accessToken = ownDataValue(value, 'accessToken');
    const tokenType = ownDataValue(value, 'tokenType');
    const scopes = exactDenseArray(
      ownDataValue(value, 'authorizationScopes'),
      'authorizationScopes',
      1,
    );
    const hasRefreshToken = keys.includes('refreshToken');
    const refreshToken = hasRefreshToken
      ? ownDataValue(value, 'refreshToken')
      : undefined;
    const hasExpiry = keys.includes('expiresAtMs');
    const expiresAtMs = hasExpiry
      ? ownDataValue(value, 'expiresAtMs')
      : undefined;
    if (
      typeof accessToken !== 'string' ||
      accessToken.length === 0 ||
      tokenType !== 'bearer' ||
      (scopes.length !== 0 &&
        (scopes.length !== 1 || scopes[0] !== 'shareable_links:manage')) ||
      (hasRefreshToken &&
        (typeof refreshToken !== 'string' || refreshToken.length === 0)) ||
      (hasExpiry &&
        (typeof expiresAtMs !== 'number' ||
          !Number.isSafeInteger(expiresAtMs) ||
          expiresAtMs <= nowMs))
    ) {
      return undefined;
    }
    const validRefreshToken =
      typeof refreshToken === 'string' ? refreshToken : undefined;
    const validExpiresAtMs =
      typeof expiresAtMs === 'number' ? expiresAtMs : undefined;
    return {
      accessToken,
      tokenType: 'bearer',
      ...(validRefreshToken === undefined
        ? {}
        : { refreshToken: validRefreshToken }),
      ...(validExpiresAtMs === undefined
        ? {}
        : { expiresAtMs: validExpiresAtMs }),
      authorizationScopes:
        scopes.length === 0 ? [] : ['shareable_links:manage'],
    };
  } catch {
    return undefined;
  }
}

function identitySnapshot(value: unknown): OAuthUserInfo | undefined {
  try {
    if (
      typeof value !== 'object' ||
      value === null ||
      Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype ||
      Reflect.ownKeys(value).length !== 2
    ) {
      return undefined;
    }
    const userId = ownDataValue(value, 'userId');
    const tenantId = ownDataValue(value, 'tenantId');
    if (
      typeof userId !== 'string' ||
      userId.trim().length === 0 ||
      typeof tenantId !== 'string' ||
      tenantId.trim().length === 0
    ) {
      return undefined;
    }
    return { userId, tenantId };
  } catch {
    return undefined;
  }
}

function candidateForSource(
  candidates: unknown,
  source: ApiKeySource,
): string | undefined {
  if (candidates === undefined) return undefined;
  try {
    if (
      typeof candidates !== 'object' ||
      candidates === null ||
      Array.isArray(candidates) ||
      Object.getPrototypeOf(candidates) !== Object.prototype
    ) {
      throw configurationError(source);
    }
    const collection = ownDataValue(candidates, source);
    if (collection === undefined) return undefined;
    const values = exactDenseArray(collection, source, 1);
    if (values.length === 0) return undefined;
    return nonEmptyString(values[0], source);
  } catch {
    throw configurationError(source);
  }
}

function deferredCandidateForSource(
  candidates: unknown,
  source: ApiKeySource,
): DeferredCandidate {
  try {
    const value = candidateForSource(candidates, source);
    return Object.freeze(
      value === undefined ? { status: 'absent' } : { status: 'present', value },
    );
  } catch {
    return Object.freeze({ status: 'invalid' });
  }
}

function resolutionOrigin(value: unknown): string {
  try {
    return exactOrigin(ownDataValue(value, 'apiOrigin'), 'apiOrigin');
  } catch {
    throw configurationError('apiOrigin');
  }
}

function hasRequiredGrantScopes(grant: StoredOAuthGrant): boolean {
  return (
    grant.grantedScopes.length === GRANTED_OAUTH_SCOPES.length &&
    GRANTED_OAUTH_SCOPES.every((scope) => grant.grantedScopes.includes(scope))
  );
}

function snapshotStoredGrant(value: unknown): unknown | undefined {
  try {
    if (
      typeof value !== 'object' ||
      value === null ||
      isProxy(value) ||
      Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype
    ) {
      return undefined;
    }
    const keys = Reflect.ownKeys(value);
    if (
      keys.length !== STORED_GRANT_KEYS.length ||
      keys.some(
        (key) =>
          typeof key !== 'string' ||
          !STORED_GRANT_KEYS.includes(
            key as (typeof STORED_GRANT_KEYS)[number],
          ),
      )
    ) {
      return undefined;
    }
    const snapshot: Record<string, unknown> = {};
    for (const key of STORED_GRANT_KEYS) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (
        descriptor === undefined ||
        !descriptor.enumerable ||
        !Object.hasOwn(descriptor, 'value')
      ) {
        return undefined;
      }
      snapshot[key] = descriptor.value;
    }
    const rawScopes = snapshot.grantedScopes;
    if (
      typeof rawScopes !== 'object' ||
      rawScopes === null ||
      isProxy(rawScopes)
    ) {
      return undefined;
    }
    const scopes = exactDenseArray(
      rawScopes,
      'grantedScopes',
      GRANTED_OAUTH_SCOPES.length,
    );
    if (
      scopes.length !== GRANTED_OAUTH_SCOPES.length ||
      new Set(scopes).size !== GRANTED_OAUTH_SCOPES.length ||
      !GRANTED_OAUTH_SCOPES.every((scope) => scopes.includes(scope))
    ) {
      return undefined;
    }
    snapshot.grantedScopes = Object.freeze([...scopes]);
    return Object.freeze(snapshot);
  } catch {
    return undefined;
  }
}

function storedGrantMatches(
  value: unknown,
  expected: StoredOAuthGrant,
): boolean {
  try {
    const snapshot = snapshotStoredGrant(value);
    if (snapshot === undefined) return false;
    const candidate = parseStoredOAuthGrant(snapshot);
    return (
      candidate.version === expected.version &&
      candidate.issuer === expected.issuer &&
      candidate.clientId === expected.clientId &&
      candidate.refreshToken === expected.refreshToken &&
      candidate.tenantId === expected.tenantId &&
      candidate.userId === expected.userId &&
      candidate.updatedAt === expected.updatedAt &&
      candidate.grantedScopes.length === expected.grantedScopes.length &&
      candidate.grantedScopes.every(
        (scope, index) => scope === expected.grantedScopes[index],
      )
    );
  } catch {
    return false;
  }
}

function frozenAuthorization(
  value: ResolvedAuthorization,
): ResolvedAuthorization {
  Object.freeze(value.allowedApiOrigins);
  if (value.kind === 'oauth') Object.freeze(value.scopes);
  return Object.freeze(value);
}

function transactionDecisionSnapshot(
  value: unknown,
): { readonly result: unknown; readonly deleteLocal: boolean } | undefined {
  try {
    if (
      typeof value !== 'object' ||
      value === null ||
      Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype
    ) {
      return undefined;
    }
    const keys = Reflect.ownKeys(value);
    if (
      keys.some(
        (key) =>
          typeof key !== 'string' ||
          (key !== 'result' && key !== 'deleteLocal'),
      ) ||
      !keys.includes('result')
    ) {
      return undefined;
    }
    const result = ownDataValue(value, 'result');
    const deleteLocal = keys.includes('deleteLocal')
      ? ownDataValue(value, 'deleteLocal')
      : false;
    if (typeof deleteLocal !== 'boolean') return undefined;
    return Object.freeze({ result, deleteLocal });
  } catch {
    return undefined;
  }
}

function sha256Base64Url(value: string): string {
  return createHash('sha256').update(value).digest('base64url');
}

export function credentialLockKey(input: {
  readonly issuer: URL;
  readonly clientId: string;
}): string {
  const issuer = canonicalIssuer(ownDataValue(input, 'issuer'));
  const clientId = nonEmptyString(ownDataValue(input, 'clientId'), 'clientId');
  return `oauth-${sha256Base64Url(`${issuer.href}\0${clientId}`)}`;
}

export function createCredentialProvider(
  input: CreateCredentialProviderInput,
): CredentialProvider {
  let issuer: URL;
  let clientId: string;
  let allowedApiOrigins: readonly [string, ...string[]];
  let refreshBeforeExpiryMs: number;
  let now: () => number;
  let storeRead: CredentialStore['read'];
  let storeReplace: CredentialStore['replace'];
  let storeDelete: CredentialStore['delete'];
  let lockRunExclusive: CredentialLock['runExclusive'];
  let store: CredentialStore;
  let lock: CredentialLock;
  let operations: ProtocolOperations;
  let oauthClientIdentity: OAuthProtocolClient;
  try {
    issuer = canonicalIssuer(ownDataValue(input, 'issuer'));
    clientId = nonEmptyString(ownDataValue(input, 'clientId'), 'clientId');
    allowedApiOrigins = Object.freeze([
      ...parseAllowedOrigins(ownDataValue(input, 'allowedApiOrigins')),
    ]) as readonly [string, ...string[]];
    refreshBeforeExpiryMs = ownDataValue(
      input,
      'refreshBeforeExpiryMs',
    ) as number;
    now = ownDataValue(input, 'now') as () => number;
    if (
      !Number.isSafeInteger(refreshBeforeExpiryMs) ||
      refreshBeforeExpiryMs < 0 ||
      typeof now !== 'function'
    ) {
      throw configurationError('refreshBeforeExpiryMs');
    }
    const oauth = ownDataValue(input, 'oauth');
    const configured = protocolConfiguration(oauth);
    if (
      configured.issuer !== issuer.origin ||
      configured.clientId !== clientId
    ) {
      throw configurationError('oauth');
    }
    oauthClientIdentity = oauth as OAuthProtocolClient;
    operations = configured.operations;
    store = ownDataValue(input, 'store') as CredentialStore;
    lock = ownDataValue(input, 'lock') as CredentialLock;
    storeRead = ownMethod<CredentialStore['read']>(store, 'read');
    storeReplace = ownMethod<CredentialStore['replace']>(store, 'replace');
    storeDelete = ownMethod<CredentialStore['delete']>(store, 'delete');
    lockRunExclusive = ownMethod<CredentialLock['runExclusive']>(
      lock,
      'runExclusive',
    );
  } catch {
    throw configurationError();
  }

  let cachedOAuth:
    | Extract<ResolvedAuthorization, { kind: 'oauth' }>
    | undefined;
  let highestObservedNowMs: number | undefined;
  let processTail: Promise<void> = Promise.resolve();

  const safeNow = (): number | undefined => {
    try {
      const value = now();
      if (!Number.isSafeInteger(value) || value <= 0) return undefined;
      highestObservedNowMs =
        highestObservedNowMs === undefined
          ? value
          : Math.max(highestObservedNowMs, value);
      return highestObservedNowMs;
    } catch {
      return undefined;
    }
  };

  const clearCachedOAuth = (): void => {
    cachedOAuth = undefined;
  };

  const deleteLocalGrantAndVerify = async (
    expected: StoredOAuthGrant,
    isBoundaryActive: () => boolean,
  ): Promise<'deleted' | 'failed' | 'inactive'> => {
    let beforeDelete: CredentialStoreRead;
    try {
      beforeDelete = await storeRead.call(store);
    } catch {
      return 'failed';
    }
    if (!isBoundaryActive()) return 'inactive';
    const before = readSnapshot(beforeDelete);
    if (
      before.status !== 'present' ||
      !storedGrantMatches(before.grant, expected)
    ) {
      return 'failed';
    }
    try {
      await storeDelete.call(store);
    } catch {
      if (!isBoundaryActive()) return 'inactive';
      try {
        await storeRead.call(store);
      } catch {
        // A failed deletion remains incomplete regardless of re-read outcome.
      }
      return 'failed';
    }
    if (!isBoundaryActive()) return 'inactive';
    let readValue: CredentialStoreRead;
    try {
      readValue = await storeRead.call(store);
    } catch {
      return 'failed';
    }
    if (!isBoundaryActive()) return 'inactive';
    return readSnapshot(readValue).status === 'absent' ? 'deleted' : 'failed';
  };

  const cachedIfSafe = (): typeof cachedOAuth => {
    const cached = cachedOAuth;
    if (cached?.expiresAtMs === undefined) {
      clearCachedOAuth();
      return undefined;
    }
    const nowMs = safeNow();
    if (
      nowMs === undefined ||
      cached.expiresAtMs - refreshBeforeExpiryMs <= nowMs
    ) {
      clearCachedOAuth();
      return undefined;
    }
    return cached;
  };

  const apiKeyAuthorization = (
    source: ApiKeySource,
    token: string,
  ): ResolvedAuthorization =>
    frozenAuthorization(
      createApiKeyAuthorization({
        source,
        bearerToken: token,
        allowedApiOrigins: [...allowedApiOrigins],
      }),
    );

  const coordinator = {
    async run<TResult>(
      resolveValue: {
        readonly apiOrigin: string;
        readonly candidates?: CredentialCandidates;
      },
      transaction?: (
        state: LockedOAuthTransactionState,
      ) => Promise<LockedOAuthTransactionDecision<TResult>>,
    ): Promise<ResolvedAuthorization | TResult> {
      const apiOrigin = resolutionOrigin(resolveValue);
      if (!allowedApiOrigins.includes(apiOrigin)) {
        throw configurationError('apiOrigin');
      }
      const candidates = ownDataValue(resolveValue, 'candidates');

      const direct =
        transaction === undefined
          ? candidateForSource(candidates, 'direct')
          : undefined;
      if (direct !== undefined) return apiKeyAuthorization('direct', direct);
      const environment =
        transaction === undefined
          ? candidateForSource(candidates, 'environment')
          : undefined;
      if (environment !== undefined) {
        return apiKeyAuthorization('environment', environment);
      }
      const configuredFile =
        transaction === undefined
          ? deferredCandidateForSource(candidates, 'configuredFile')
          : Object.freeze({ status: 'absent' } as const);

      const cached = transaction === undefined ? cachedIfSafe() : undefined;
      if (cached !== undefined) return cached;

      const previousProcess = processTail;
      let releaseProcess!: () => void;
      processTail = new Promise<void>((resolve) => {
        releaseProcess = resolve;
      });
      await previousProcess;
      try {
        let callbackCalls = 0;
        let callbackSettled = false;
        let callbackOutcome: LockedOutcome | undefined;
        let lockCompleted = false;
        let boundaryActive = true;
        let releaseCallbackGate!: () => void;
        const callbackGate = new Promise<void>((resolve) => {
          releaseCallbackGate = resolve;
        });
        const finishCallback = (outcome: LockedOutcome): symbol => {
          if (boundaryActive && callbackCalls === 1) {
            callbackOutcome = Object.freeze(outcome);
          }
          return LOCK_CALLBACK_RESULT;
        };
        try {
          let observedLock: Promise<boolean> | undefined;
          try {
            const lockResult = lockRunExclusive.call(lock, async () => {
              callbackCalls += 1;
              const callbackCall = callbackCalls;
              await callbackGate;
              if (
                callbackCall !== 1 ||
                callbackCalls !== 1 ||
                !boundaryActive
              ) {
                return LOCK_CALLBACK_RESULT;
              }
              let outcome: LockedOutcome;
              try {
                const cachedInsideLock =
                  transaction === undefined ? cachedIfSafe() : undefined;
                if (cachedInsideLock !== undefined) {
                  outcome = { status: 'resolved', value: cachedInsideLock };
                } else {
                  let readValue: CredentialStoreRead;
                  try {
                    readValue = await storeRead.call(store);
                  } catch {
                    outcome = {
                      status: 'error',
                      code: 'AUTH_CREDENTIAL_STORE_READ_FAILED',
                    };
                    return finishCallback(outcome);
                  }
                  if (!boundaryActive) return LOCK_CALLBACK_RESULT;
                  const read = readSnapshot(readValue);
                  if (read.status === 'absent') {
                    if (transaction !== undefined) {
                      let decisionValue: LockedOAuthTransactionDecision<TResult>;
                      try {
                        decisionValue = await transaction(
                          Object.freeze({ kind: 'absent' }),
                        );
                      } catch {
                        outcome = {
                          status: 'error',
                          code: 'AUTH_LOGOUT_FAILED',
                        };
                        return finishCallback(outcome);
                      }
                      if (!boundaryActive) return LOCK_CALLBACK_RESULT;
                      const decision =
                        transactionDecisionSnapshot(decisionValue);
                      if (decision === undefined || decision.deleteLocal) {
                        outcome = {
                          status: 'error',
                          code: 'AUTH_LOGOUT_FAILED',
                        };
                      } else {
                        outcome = {
                          status: 'transaction',
                          value: decision.result,
                        };
                      }
                      return finishCallback(outcome);
                    }
                    if (configuredFile.status === 'invalid') {
                      outcome = {
                        status: 'error',
                        code: 'AUTH_CONFIGURATION_INVALID',
                      };
                      return finishCallback(outcome);
                    }
                    outcome =
                      configuredFile.status === 'absent'
                        ? {
                            status: 'error',
                            code: 'AUTH_CONFIGURATION_INVALID',
                          }
                        : {
                            status: 'resolved',
                            value: apiKeyAuthorization(
                              'configuredFile',
                              configuredFile.value,
                            ),
                          };
                  } else if (read.status === 'unavailable') {
                    outcome = {
                      status: 'error',
                      code: 'AUTH_CREDENTIAL_STORE_UNAVAILABLE',
                    };
                  } else if (read.status === 'invalid') {
                    outcome = {
                      status: 'error',
                      code: 'AUTH_CREDENTIAL_STORE_READ_FAILED',
                    };
                  } else {
                    let stored: StoredOAuthGrant;
                    try {
                      const storedSnapshot = snapshotStoredGrant(read.grant);
                      if (storedSnapshot === undefined) {
                        throw authError('AUTH_STORED_GRANT_INVALID');
                      }
                      stored = parseStoredOAuthGrant(storedSnapshot);
                    } catch {
                      outcome = {
                        status: 'error',
                        code: 'AUTH_STORED_GRANT_INVALID',
                      };
                      return finishCallback(outcome);
                    }
                    if (
                      stored.issuer !== issuer.origin ||
                      stored.clientId !== clientId ||
                      !hasRequiredGrantScopes(stored)
                    ) {
                      outcome = {
                        status: 'error',
                        code: 'AUTH_STORED_GRANT_INVALID',
                      };
                      return finishCallback(outcome);
                    }
                    const nowMs = safeNow();
                    if (nowMs === undefined) {
                      outcome = {
                        status: 'error',
                        code: 'AUTH_REFRESH_FAILED',
                      };
                      return finishCallback(outcome);
                    }
                    if (!boundaryActive) return LOCK_CALLBACK_RESULT;
                    let refreshValue: RefreshResult;
                    try {
                      refreshValue = await operations.refresh({
                        refreshToken: stored.refreshToken,
                      });
                    } catch (error) {
                      const invalidGrant = isTrustedInvalidGrantFailure(
                        error,
                        oauthClientIdentity,
                      );
                      if (transaction === undefined || !invalidGrant) {
                        outcome = {
                          status: 'error',
                          code: invalidGrant
                            ? 'AUTH_REFRESH_INVALID_GRANT'
                            : 'AUTH_REFRESH_FAILED',
                        };
                        return finishCallback(outcome);
                      }
                      let decisionValue: LockedOAuthTransactionDecision<TResult>;
                      try {
                        decisionValue = await transaction(
                          Object.freeze({ kind: 'invalidGrant' }),
                        );
                      } catch {
                        outcome = {
                          status: 'error',
                          code: 'AUTH_LOGOUT_FAILED',
                        };
                        return finishCallback(outcome);
                      }
                      if (!boundaryActive) return LOCK_CALLBACK_RESULT;
                      const decision =
                        transactionDecisionSnapshot(decisionValue);
                      if (decision === undefined) {
                        outcome = {
                          status: 'error',
                          code: 'AUTH_LOGOUT_FAILED',
                        };
                        return finishCallback(outcome);
                      }
                      if (decision.deleteLocal) {
                        const deletion = await deleteLocalGrantAndVerify(
                          stored,
                          () => boundaryActive,
                        );
                        if (deletion === 'inactive') {
                          return LOCK_CALLBACK_RESULT;
                        }
                        if (deletion === 'failed') {
                          outcome = {
                            status: 'error',
                            code: 'AUTH_CREDENTIAL_STORE_DELETE_FAILED',
                          };
                          return finishCallback(outcome);
                        }
                      }
                      outcome = {
                        status: 'transaction',
                        value: decision.result,
                      };
                      return finishCallback(outcome);
                    }
                    if (!boundaryActive) return LOCK_CALLBACK_RESULT;
                    const refreshed = refreshSnapshot(refreshValue, nowMs);
                    if (refreshed === undefined) {
                      outcome = {
                        status: 'error',
                        code: 'AUTH_REFRESH_FAILED',
                      };
                      return finishCallback(outcome);
                    }
                    if (!boundaryActive) return LOCK_CALLBACK_RESULT;
                    const nextRefreshToken =
                      refreshed.refreshToken ?? stored.refreshToken;
                    if (nextRefreshToken !== stored.refreshToken) {
                      const updatedAtMs = safeNow();
                      if (updatedAtMs === undefined) {
                        outcome = {
                          status: 'error',
                          code: 'AUTH_REFRESH_FAILED',
                        };
                        return finishCallback(outcome);
                      }
                      if (!boundaryActive) return LOCK_CALLBACK_RESULT;
                      const replacement: StoredOAuthGrant = {
                        ...stored,
                        refreshToken: nextRefreshToken,
                        updatedAt: new Date(updatedAtMs).toISOString(),
                      };
                      try {
                        await storeReplace.call(store, replacement);
                      } catch {
                        outcome = {
                          status: 'error',
                          code: 'AUTH_CREDENTIAL_STORE_WRITE_FAILED',
                        };
                        return finishCallback(outcome);
                      }
                      if (!boundaryActive) return LOCK_CALLBACK_RESULT;
                      stored = parseStoredOAuthGrant(replacement);
                    }
                    if (!boundaryActive) return LOCK_CALLBACK_RESULT;
                    let userInfoValue: OAuthUserInfo;
                    try {
                      userInfoValue = await operations.fetchUserInfo({
                        accessToken: refreshed.accessToken,
                        expectedIdentity: {
                          userId: stored.userId,
                          tenantId: stored.tenantId,
                        },
                      });
                    } catch {
                      outcome = {
                        status: 'error',
                        code: 'AUTH_REFRESH_FAILED',
                      };
                      return finishCallback(outcome);
                    }
                    if (!boundaryActive) return LOCK_CALLBACK_RESULT;
                    const identity = identitySnapshot(userInfoValue);
                    if (
                      identity === undefined ||
                      identity.userId !== stored.userId ||
                      identity.tenantId !== stored.tenantId
                    ) {
                      outcome = {
                        status: 'error',
                        code: 'AUTH_REFRESH_FAILED',
                      };
                      return finishCallback(outcome);
                    }
                    if (!boundaryActive) return LOCK_CALLBACK_RESULT;
                    const hasShareManagementAuthorization =
                      refreshed.authorizationScopes.length === 1;
                    if (
                      transaction === undefined &&
                      !hasShareManagementAuthorization
                    ) {
                      outcome = {
                        status: 'error',
                        code: 'AUTH_REFRESH_FAILED',
                      };
                      return finishCallback(outcome);
                    }
                    const authorization = frozenAuthorization(
                      createOAuthAuthorization({
                        bearerToken: refreshed.accessToken,
                        tenantId: stored.tenantId,
                        userId: stored.userId,
                        clientId,
                        scopes: hasShareManagementAuthorization
                          ? [...GRANTED_OAUTH_SCOPES]
                          : GRANTED_OAUTH_SCOPES.filter(
                              (scope) => scope !== 'shareable_links:manage',
                            ),
                        ...(refreshed.expiresAtMs === undefined
                          ? {}
                          : { expiresAtMs: refreshed.expiresAtMs }),
                        allowedApiOrigins: [...allowedApiOrigins],
                      }),
                    ) as Extract<ResolvedAuthorization, { kind: 'oauth' }>;
                    if (transaction === undefined) {
                      outcome = { status: 'resolved', value: authorization };
                    } else {
                      let decisionValue: LockedOAuthTransactionDecision<TResult>;
                      try {
                        decisionValue = await transaction(
                          Object.freeze({
                            kind: 'authenticated',
                            authorization,
                          }),
                        );
                      } catch {
                        outcome = {
                          status: 'error',
                          code: 'AUTH_LOGOUT_FAILED',
                        };
                        return finishCallback(outcome);
                      }
                      if (!boundaryActive) return LOCK_CALLBACK_RESULT;
                      const decision =
                        transactionDecisionSnapshot(decisionValue);
                      if (decision === undefined) {
                        outcome = {
                          status: 'error',
                          code: 'AUTH_LOGOUT_FAILED',
                        };
                        return finishCallback(outcome);
                      }
                      if (decision.deleteLocal) {
                        const deletion = await deleteLocalGrantAndVerify(
                          stored,
                          () => boundaryActive,
                        );
                        if (deletion === 'inactive') {
                          return LOCK_CALLBACK_RESULT;
                        }
                        if (deletion === 'failed') {
                          outcome = {
                            status: 'error',
                            code: 'AUTH_CREDENTIAL_STORE_DELETE_FAILED',
                          };
                          return finishCallback(outcome);
                        }
                      }
                      outcome = {
                        status: 'transaction',
                        value: decision.result,
                      };
                    }
                  }
                }
              } catch {
                outcome = { status: 'error', code: 'AUTH_REFRESH_FAILED' };
              }
              return finishCallback(outcome);
            });
            observedLock = NATIVE_PROMISE_THEN.call(
              lockResult,
              (value: unknown) => {
                boundaryActive = false;
                return value === LOCK_CALLBACK_RESULT;
              },
              () => {
                boundaryActive = false;
                return false;
              },
            ) as Promise<boolean>;
          } catch {
            boundaryActive = false;
          }
          releaseCallbackGate();
          lockCompleted = (await observedLock) ?? false;
        } catch {
          // The lock boundary is untrusted; only locally recorded outcomes survive.
        } finally {
          boundaryActive = false;
          callbackSettled = callbackOutcome !== undefined;
        }

        if (
          !lockCompleted ||
          callbackCalls !== 1 ||
          !callbackSettled ||
          callbackOutcome === undefined
        ) {
          clearCachedOAuth();
          throw authError('AUTH_CREDENTIAL_STORE_UNAVAILABLE');
        }
        if (callbackOutcome.status === 'error') {
          clearCachedOAuth();
          throw authError(callbackOutcome.code);
        }
        if (callbackOutcome.status === 'transaction') {
          clearCachedOAuth();
          return callbackOutcome.value as TResult;
        }
        if (callbackOutcome.value.kind === 'oauth') {
          const expiresAtMs = callbackOutcome.value.expiresAtMs;
          const nowMs = safeNow();
          if (
            expiresAtMs !== undefined &&
            (nowMs === undefined || expiresAtMs <= nowMs)
          ) {
            clearCachedOAuth();
            throw authError('AUTH_REFRESH_FAILED');
          }
          cachedOAuth =
            expiresAtMs !== undefined &&
            nowMs !== undefined &&
            expiresAtMs - refreshBeforeExpiryMs > nowMs
              ? callbackOutcome.value
              : undefined;
        }
        return callbackOutcome.value;
      } finally {
        releaseProcess();
      }
    },
  };

  const provider: CredentialProvider = Object.freeze({
    resolve(resolveValue: {
      readonly apiOrigin: string;
      readonly candidates?: CredentialCandidates;
    }) {
      return coordinator.run(resolveValue) as Promise<ResolvedAuthorization>;
    },
    runOAuthTransaction<TResult>(
      operation: (
        state: LockedOAuthTransactionState,
      ) => Promise<LockedOAuthTransactionDecision<TResult>>,
    ) {
      return coordinator.run(
        { apiOrigin: allowedApiOrigins[0] },
        operation,
      ) as Promise<TResult>;
    },
  });
  return provider;
}
