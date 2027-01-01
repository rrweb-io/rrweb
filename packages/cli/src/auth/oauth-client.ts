import { AuthError } from './errors.js';
import {
  consumeTrustedOAuthDiscoveryFailure,
  createTrustedOAuthDiscoveryFailure,
} from './internal/discovery-failure.js';
import {
  createTrustedInvalidGrantFailure,
  registerTrustedOAuthClient,
} from './internal/refresh-failure.js';
import type { SecretRedactor } from './redaction.js';
import {
  GRANTED_OAUTH_SCOPES,
  type AccessAuthorizationScope,
  type GrantedOAuthScope,
} from './types.js';

const AUTHORIZATION_SCOPES = GRANTED_OAUTH_SCOPES.join(' ');
const KNOWN_SCOPES: ReadonlySet<string> = new Set(GRANTED_OAUTH_SCOPES);
const OPENID_CLIENT_MODULE_SPECIFIER: string = 'openid-client';
const ZOD_MODULE_SPECIFIER: string = 'zod';
const MAX_OAUTH_RESPONSE_BODY_BYTES = 64 * 1024;
const MAX_OPERATION_TIMEOUT_MS = 2_147_483_647;
const MAX_RESPONSE_CLEANUP_MS = 100;
const RESPONSE_CLEANUP_PROPAGATION_MS = 25;

export type OAuthUserInfo = {
  readonly userId: string;
  readonly tenantId: string;
};

export type AuthorizationAttempt = {
  readonly authorizationUrl: URL;
  readonly redirectUri: URL;
  readonly expiresAtMs: number;
};

export type AuthorizationCodeResult = {
  readonly accessToken: string;
  /** Absence means the authorization cannot be persisted as a local login. */
  readonly refreshToken?: string;
  readonly tokenType: 'bearer';
  readonly expiresAtMs?: number;
  readonly grantedScopes: readonly GrantedOAuthScope[];
  readonly authorizationScopes: readonly AccessAuthorizationScope[];
};

export type RefreshResult = {
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly tokenType: 'bearer';
  readonly expiresAtMs?: number;
  readonly authorizationScopes: readonly AccessAuthorizationScope[];
};

export type OAuthProtocolConfiguration = {
  readonly issuer: string;
  readonly clientId: string;
};

export type DeviceVerification = Readonly<{
  verificationUri: string;
  userCode: string;
}>;

export type DeviceAuthorizationInput = Readonly<{
  timeoutMs: number;
  onVerification: (verification: DeviceVerification) => Promise<void>;
}>;

export interface OAuthProtocolClient {
  authorizeDevice?(
    input: DeviceAuthorizationInput,
  ): Promise<AuthorizationCodeResult>;
  readonly configuration: OAuthProtocolConfiguration;
  createAuthorizationAttempt(input: {
    redirectUri: URL;
    expiresAtMs: number;
  }): Promise<AuthorizationAttempt>;
  disposeAuthorizationAttempt(attempt: AuthorizationAttempt): void;
  exchangeAuthorizationCode(input: {
    callbackUrl: URL;
    attempt: AuthorizationAttempt;
  }): Promise<AuthorizationCodeResult>;
  refresh(input: { refreshToken: string }): Promise<RefreshResult>;
  fetchUserInfo(input: {
    accessToken: string;
    expectedIdentity?: {
      userId: string;
      tenantId: string;
    };
  }): Promise<OAuthUserInfo>;
}

export type CreateOAuthProtocolClientInput = {
  readonly issuer: URL;
  readonly clientId: string;
  readonly operationTimeoutMs: number;
  readonly redactor: SecretRedactor;
  readonly userAgent?: string;
  readonly now?: () => number;
  /** Permits only a 127.0.0.1/[::1] HTTP issuer for deterministic tests. */
  readonly testOnlyAllowInsecureHttp?: true;
};

type AttemptSecrets = {
  authorizationUrl: URL;
  codeVerifier: string;
  state: string;
  redirectUri: string;
  expiresAtMs: number;
};

type OAuthServerMetadata = {
  readonly authorization_endpoint?: unknown;
  readonly device_authorization_endpoint?: unknown;
  readonly token_endpoint?: unknown;
  readonly userinfo_endpoint?: unknown;
};

type OAuthConfiguration = {
  serverMetadata(): OAuthServerMetadata;
};

type OAuthTokenResponse = {
  readonly access_token?: unknown;
  readonly refresh_token?: unknown;
  readonly token_type?: unknown;
  readonly expires_in?: unknown;
  readonly scope?: unknown;
};

type OAuthCustomFetchOptions = {
  readonly body: unknown;
  readonly headers: Record<string, string>;
  readonly method: string;
  readonly redirect: 'manual';
  readonly signal?: AbortSignal;
  readonly duplex?: 'half';
};

type OAuthCustomFetch = (
  url: string,
  options: OAuthCustomFetchOptions,
) => Promise<Response>;

type OAuthDeviceResponse = {
  device_code: string;
  user_code: string;
  verification_uri: string;
  expires_in: number;
  interval?: number;
};

type OAuthRuntimeModule = {
  initiateDeviceAuthorization(
    configuration: OAuthConfiguration,
    parameters: Record<string, string>,
  ): Promise<OAuthDeviceResponse>;
  pollDeviceAuthorizationGrant(
    configuration: OAuthConfiguration,
    response: OAuthDeviceResponse,
    parameters: undefined,
    options: { signal: AbortSignal },
  ): Promise<OAuthTokenResponse>;
  readonly ResponseBodyError: Function;
  readonly customFetch: symbol;
  allowInsecureRequests(configuration: OAuthConfiguration): void;
  None(): unknown;
  discovery(
    issuer: URL,
    clientId: string,
    metadata: Record<string, string>,
    clientAuthentication: unknown,
    options: {
      readonly timeout: number;
      readonly execute?: Array<(configuration: OAuthConfiguration) => void>;
      readonly [key: symbol]: unknown;
    },
  ): Promise<OAuthConfiguration>;
  randomPKCECodeVerifier(): string;
  calculatePKCECodeChallenge(verifier: string): Promise<string>;
  randomState(): string;
  buildAuthorizationUrl(
    configuration: OAuthConfiguration,
    parameters: Record<string, string>,
  ): URL;
  authorizationCodeGrant(
    configuration: OAuthConfiguration,
    callbackUrl: URL,
    checks: {
      readonly expectedState: string;
      readonly pkceCodeVerifier: string;
    },
    parameters: { readonly redirect_uri: string },
  ): Promise<OAuthTokenResponse>;
  refreshTokenGrant(
    configuration: OAuthConfiguration,
    refreshToken: string,
  ): Promise<OAuthTokenResponse>;
};

type ZodStringBuilder = {
  trim(): ZodStringBuilder;
  min(length: number): unknown;
};

type ZodRuntimeModule = {
  readonly z: {
    string(): ZodStringBuilder;
    object(fields: { readonly sub: unknown; readonly org_id: unknown }): {
      parse(value: unknown): { readonly sub: string; readonly org_id: string };
    };
  };
};

type OAuthUserInfoSchema = {
  parse(value: unknown): { readonly sub: string; readonly org_id: string };
};

const authError = (
  code:
    | 'AUTH_CONFIGURATION_INVALID'
    | 'AUTH_LOGIN_FAILED'
    | 'AUTH_LOGIN_TIMED_OUT'
    | 'AUTH_REFRESH_FAILED',
  context?: Readonly<Record<string, boolean | number | string | null>>,
): AuthError => new AuthError({ code, context });

const isTrustedInvalidGrant = (
  error: unknown,
  oauth: OAuthRuntimeModule,
): boolean => {
  try {
    if (
      typeof oauth.ResponseBodyError !== 'function' ||
      !(error instanceof oauth.ResponseBodyError)
    ) {
      return false;
    }
    const descriptor = Object.getOwnPropertyDescriptor(error, 'error');
    return (
      descriptor !== undefined &&
      Object.hasOwn(descriptor, 'value') &&
      descriptor.value === 'invalid_grant'
    );
  } catch {
    return false;
  }
};

const ownErrorField = (error: unknown, field: string): unknown => {
  if (typeof error !== 'object' || error === null) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(error, field);
  return descriptor !== undefined && Object.hasOwn(descriptor, 'value')
    ? descriptor.value
    : undefined;
};

// The device code expired: our own deadline passed, openid-client aborted the
// poll (`OAUTH_TIMEOUT`), or the server reported `expired_token`.
const isDeviceAuthorizationTimeout = (
  error: unknown,
  oauth: OAuthRuntimeModule,
): boolean => {
  try {
    if (error instanceof AuthError)
      return error.code === 'AUTH_LOGIN_TIMED_OUT';
    if (ownErrorField(error, 'code') === 'OAUTH_TIMEOUT') return true;
    return (
      typeof oauth.ResponseBodyError === 'function' &&
      error instanceof oauth.ResponseBodyError &&
      ownErrorField(error, 'error') === 'expired_token'
    );
  } catch {
    return false;
  }
};

const isLoopback = (url: URL): boolean =>
  url.hostname === '127.0.0.1' || url.hostname === '[::1]';

const validateIssuer = (input: CreateOAuthProtocolClientInput): URL => {
  const issuer = new URL(input.issuer.href);
  const insecureFixture =
    input.testOnlyAllowInsecureHttp === true &&
    issuer.protocol === 'http:' &&
    isLoopback(issuer);
  if (
    (issuer.protocol !== 'https:' && !insecureFixture) ||
    issuer.username.length > 0 ||
    issuer.password.length > 0 ||
    issuer.pathname !== '/' ||
    issuer.search.length > 0 ||
    issuer.hash.length > 0
  ) {
    throw authError('AUTH_CONFIGURATION_INVALID', { field: 'issuer' });
  }
  return issuer;
};

const validateEndpoint = (value: unknown, issuer: URL, field: string): URL => {
  if (typeof value !== 'string' || value.length === 0) {
    throw authError('AUTH_CONFIGURATION_INVALID', { field });
  }
  let endpoint: URL;
  try {
    endpoint = new URL(value);
  } catch {
    throw authError('AUTH_CONFIGURATION_INVALID', { field });
  }
  if (
    endpoint.origin !== issuer.origin ||
    endpoint.protocol !== issuer.protocol ||
    endpoint.username.length > 0 ||
    endpoint.password.length > 0 ||
    endpoint.hash.length > 0
  ) {
    throw authError('AUTH_CONFIGURATION_INVALID', { field });
  }
  return endpoint;
};

const validateRedirectUri = (value: URL): URL => {
  const redirectUri = new URL(value.href);
  if (
    redirectUri.protocol !== 'http:' ||
    redirectUri.hostname !== '127.0.0.1' ||
    redirectUri.port.length === 0 ||
    redirectUri.port === '0' ||
    redirectUri.username.length > 0 ||
    redirectUri.password.length > 0 ||
    redirectUri.search.length > 0 ||
    redirectUri.hash.length > 0
  ) {
    throw authError('AUTH_LOGIN_FAILED', { stage: 'redirect' });
  }
  return redirectUri;
};

const disposeResponse = async (
  reader: ReadableStreamDefaultReader<Uint8Array> | undefined,
  controller: AbortController,
): Promise<void> => {
  let cleanupTimeout: ReturnType<typeof setTimeout> | undefined;
  let cancellation: Promise<void> = Promise.resolve();
  if (reader !== undefined) {
    try {
      cancellation = reader.cancel().catch(() => undefined);
    } catch {
      // Aborting below remains the transport-level cleanup fallback.
    }
  }
  controller.abort();
  try {
    await Promise.race([
      cancellation,
      new Promise<void>((resolve) => {
        cleanupTimeout = setTimeout(resolve, MAX_RESPONSE_CLEANUP_MS);
      }),
    ]);
    // Cancellation promises may settle before the socket-close event reaches
    // the peer, so keep failure settlement behind a short bounded grace.
    await new Promise<void>((resolve) =>
      setTimeout(resolve, RESPONSE_CLEANUP_PROPAGATION_MS),
    );
  } finally {
    if (cleanupTimeout !== undefined) clearTimeout(cleanupTimeout);
  }
};

const createGuardedFetch =
  (input: {
    issuer: URL;
    clientId: string;
    operationTimeoutMs: number;
    userAgent: string | undefined;
    onTransportFailure: () => void;
  }): OAuthCustomFetch =>
  async (resource, init) => {
    let requestUrl: URL;
    try {
      requestUrl = new URL(resource);
    } catch {
      throw authError('AUTH_CONFIGURATION_INVALID', { field: 'endpoint' });
    }
    if (
      requestUrl.origin !== input.issuer.origin ||
      requestUrl.username.length > 0 ||
      requestUrl.password.length > 0 ||
      requestUrl.hash.length > 0
    ) {
      throw authError('AUTH_CONFIGURATION_INVALID', { field: 'endpoint' });
    }

    const timeoutController = new AbortController();
    const timeout = setTimeout(
      () => timeoutController.abort(),
      input.operationTimeoutMs,
    );
    const signal = init?.signal
      ? AbortSignal.any([init.signal, timeoutController.signal])
      : timeoutController.signal;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const response = await fetch(resource, {
        ...init,
        headers: {
          ...init.headers,
          connection: 'close',
          ...(input.userAgent === undefined
            ? {}
            : { 'user-agent': input.userAgent }),
        },
        redirect: 'manual',
        signal,
      } as RequestInit);
      if (response.status >= 300 && response.status < 400) {
        reader = response.body?.getReader();
        throw authError('AUTH_CONFIGURATION_INVALID', { field: 'redirect' });
      }
      if (response.body === null) return response;

      reader = response.body.getReader();
      const bytes = new Uint8Array(MAX_OAUTH_RESPONSE_BODY_BYTES);
      let byteLength = 0;
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        if (
          chunk.value.byteLength >
          MAX_OAUTH_RESPONSE_BODY_BYTES - byteLength
        ) {
          throw authError('AUTH_CONFIGURATION_INVALID', {
            field: 'responseBody',
          });
        }
        bytes.set(chunk.value, byteLength);
        byteLength += chunk.value.byteLength;
      }

      const bounded = new Response(bytes.slice(0, byteLength), {
        headers: response.headers,
        status: response.status,
        statusText: response.statusText,
      });
      Object.defineProperty(bounded, 'url', {
        configurable: true,
        value: response.url,
      });
      return bounded;
    } catch (error) {
      await disposeResponse(reader, timeoutController);
      if (error instanceof AuthError) throw error;
      input.onTransportFailure();
      throw createTrustedOAuthDiscoveryFailure({
        issuer: input.issuer.origin,
        clientId: input.clientId,
      });
    } finally {
      clearTimeout(timeout);
    }
  };

const parseScopes = (
  value: unknown,
  whenOmitted: readonly GrantedOAuthScope[],
): readonly GrantedOAuthScope[] => {
  if (value === undefined) return [...whenOmitted];
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.trim() !== value ||
    value.includes('  ') ||
    /[^\x21-\x7e ]/.test(value)
  ) {
    throw new Error('invalid scope');
  }
  const result: GrantedOAuthScope[] = [];
  const seen = new Set<GrantedOAuthScope>();
  for (const scope of value.split(' ')) {
    if (KNOWN_SCOPES.has(scope)) {
      const known = scope as GrantedOAuthScope;
      if (!seen.has(known)) {
        seen.add(known);
        result.push(known);
      }
    }
  }
  return result;
};

const authorizationScopes = (
  scopes: readonly GrantedOAuthScope[],
): readonly AccessAuthorizationScope[] =>
  scopes.includes('shareable_links:manage') ? ['shareable_links:manage'] : [];

const requiredToken = (value: unknown): string => {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error('invalid token');
  }
  return value;
};

const optionalToken = (value: unknown): string | undefined => {
  if (value === undefined) return undefined;
  return requiredToken(value);
};

const expiresAt = (value: unknown, now: () => number): number | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('invalid expiry');
  }
  const expiration = now() + value * 1_000;
  if (!Number.isSafeInteger(expiration) || expiration <= 0) {
    throw new Error('invalid expiry');
  }
  return expiration;
};

const validateCallbackUrl = (callbackUrl: URL): void => {
  const code = callbackUrl.searchParams.getAll('code');
  const state = callbackUrl.searchParams.getAll('state');
  const error = callbackUrl.searchParams.getAll('error');
  const errorDescription = callbackUrl.searchParams.getAll('error_description');
  const errorUri = callbackUrl.searchParams.getAll('error_uri');
  if (
    state.length !== 1 ||
    state[0] === '' ||
    errorDescription.length > 1 ||
    errorUri.length > 1 ||
    ((code.length !== 1 || code[0] === '' || error.length !== 0) &&
      (error.length !== 1 || error[0] === '' || code.length !== 0))
  ) {
    throw new Error('invalid callback');
  }
};

export const createOAuthProtocolClient = async (
  input: CreateOAuthProtocolClientInput,
): Promise<OAuthProtocolClient> => {
  let issuer: URL;
  let clientId: string;
  let operationTimeoutMs: number;
  let redactor: SecretRedactor;
  let userAgent: string | undefined;
  let now: () => number;
  try {
    issuer = validateIssuer(input);
    clientId = input.clientId;
    operationTimeoutMs = input.operationTimeoutMs;
    redactor = input.redactor;
    userAgent = input.userAgent;
    now = input.now ?? Date.now;
    if (
      typeof clientId !== 'string' ||
      clientId.trim().length === 0 ||
      !Number.isSafeInteger(operationTimeoutMs) ||
      operationTimeoutMs < 1 ||
      operationTimeoutMs > MAX_OPERATION_TIMEOUT_MS ||
      typeof redactor !== 'object' ||
      redactor === null ||
      typeof redactor.register !== 'function' ||
      typeof now !== 'function'
    ) {
      throw new Error('invalid configuration');
    }
  } catch {
    throw authError('AUTH_CONFIGURATION_INVALID');
  }
  let discoveryTransportFailed = false;
  const guardedFetch = createGuardedFetch({
    issuer,
    clientId,
    operationTimeoutMs,
    userAgent,
    onTransportFailure: () => {
      discoveryTransportFailed = true;
    },
  });

  let oauth: OAuthRuntimeModule;
  let userInfoSchema: OAuthUserInfoSchema;
  try {
    const [oauthModule, zodModule] = await Promise.all([
      import(OPENID_CLIENT_MODULE_SPECIFIER),
      import(ZOD_MODULE_SPECIFIER),
    ]);
    oauth = oauthModule as OAuthRuntimeModule;
    const zod = zodModule as ZodRuntimeModule;
    if (typeof oauth.ResponseBodyError !== 'function') {
      throw new Error('invalid oauth dependency');
    }
    userInfoSchema = zod.z.object({
      sub: zod.z.string().trim().min(1),
      org_id: zod.z.string().trim().min(1),
    });
  } catch {
    throw authError('AUTH_CONFIGURATION_INVALID', { stage: 'dependency' });
  }

  let configuration: OAuthConfiguration;
  try {
    configuration = await oauth.discovery(
      issuer,
      clientId,
      { token_endpoint_auth_method: 'none' },
      oauth.None(),
      {
        [oauth.customFetch]: guardedFetch,
        timeout: Math.max(1, Math.ceil(operationTimeoutMs / 1_000)),
        ...(issuer.protocol === 'http:'
          ? { execute: [oauth.allowInsecureRequests] }
          : {}),
      },
    );
  } catch (error) {
    const discoveryIdentity = { issuer: issuer.origin, clientId };
    if (
      discoveryTransportFailed ||
      consumeTrustedOAuthDiscoveryFailure(error, discoveryIdentity)
    ) {
      throw createTrustedOAuthDiscoveryFailure(discoveryIdentity);
    }
    throw authError('AUTH_CONFIGURATION_INVALID', { stage: 'discovery' });
  }

  let userInfoEndpoint: URL;
  try {
    const metadata = configuration.serverMetadata();
    validateEndpoint(
      metadata.authorization_endpoint,
      issuer,
      'authorizationEndpoint',
    );
    validateEndpoint(metadata.token_endpoint, issuer, 'tokenEndpoint');
    userInfoEndpoint = validateEndpoint(
      metadata.userinfo_endpoint,
      issuer,
      'userInfoEndpoint',
    );
  } catch {
    throw authError('AUTH_CONFIGURATION_INVALID', { stage: 'metadata' });
  }
  const secrets = new WeakMap<AuthorizationAttempt, AttemptSecrets>();

  const clearAttemptSecrets = (context: AttemptSecrets): void => {
    context.codeVerifier = '';
    context.state = '';
    try {
      context.authorizationUrl.search = '';
      context.authorizationUrl.hash = '';
    } catch {
      // The package-owned URL is best-effort cleanup after consumption.
    }
  };

  const consumeAuthorizationAttempt = (
    attempt: AuthorizationAttempt,
  ): AttemptSecrets | undefined => {
    try {
      const context = secrets.get(attempt);
      if (context !== undefined) {
        secrets.delete(attempt);
        try {
          context.authorizationUrl.search = '';
          context.authorizationUrl.hash = '';
        } catch {
          // The package-owned URL is best-effort cleanup after consumption.
        }
      }
      return context;
    } catch {
      return undefined;
    }
  };

  const protocolConfiguration = Object.freeze({
    issuer: issuer.origin,
    clientId,
  });

  const loginTokens = (tokens: OAuthTokenResponse): AuthorizationCodeResult => {
    const accessToken = requiredToken(tokens.access_token);
    redactor.register(accessToken);
    const refreshToken = optionalToken(tokens.refresh_token);
    if (refreshToken !== undefined) redactor.register(refreshToken);
    if (
      typeof tokens.token_type !== 'string' ||
      tokens.token_type.toLowerCase() !== 'bearer'
    ) {
      throw new Error('invalid token type');
    }
    const grantedScopes = parseScopes(tokens.scope, GRANTED_OAUTH_SCOPES);
    const expiration = expiresAt(tokens.expires_in, now);
    return Object.freeze({
      accessToken,
      ...(refreshToken === undefined ? {} : { refreshToken }),
      tokenType: 'bearer',
      ...(expiration === undefined ? {} : { expiresAtMs: expiration }),
      grantedScopes: Object.freeze(grantedScopes),
      authorizationScopes: Object.freeze(authorizationScopes(grantedScopes)),
    });
  };

  const protocolClient: OAuthProtocolClient = Object.freeze({
    configuration: protocolConfiguration,
    async authorizeDevice(deviceInput) {
      try {
        if (
          !Number.isSafeInteger(deviceInput.timeoutMs) ||
          deviceInput.timeoutMs <= 0 ||
          deviceInput.timeoutMs > MAX_OPERATION_TIMEOUT_MS
        ) {
          throw new Error('invalid device deadline');
        }
        validateEndpoint(
          configuration.serverMetadata().device_authorization_endpoint,
          issuer,
          'deviceAuthorizationEndpoint',
        );
        const startedAt = now();
        const response = await oauth.initiateDeviceAuthorization(
          configuration,
          { scope: AUTHORIZATION_SCOPES },
        );
        redactor.register(requiredToken(response.device_code));
        redactor.register(requiredToken(response.user_code));
        if (
          !/^[A-Za-z0-9-]{1,128}$/.test(response.user_code) ||
          !Number.isSafeInteger(response.expires_in) ||
          response.expires_in <= 0 ||
          !Number.isSafeInteger(response.interval ?? 5) ||
          (response.interval ?? 5) <= 0 ||
          (response.interval ?? 5) * 1000 > MAX_OPERATION_TIMEOUT_MS
        ) {
          throw new Error('invalid device response');
        }
        const verification = new URL(response.verification_uri);
        if (
          verification.protocol !== 'https:' ||
          verification.username ||
          verification.password ||
          verification.hash
        ) {
          throw new Error('invalid verification URL');
        }
        const deadline =
          startedAt +
          Math.min(deviceInput.timeoutMs, response.expires_in * 1000);
        await deviceInput.onVerification(
          Object.freeze({
            verificationUri: verification.href,
            userCode: response.user_code,
          }),
        );
        const remaining = deadline - now();
        if (!Number.isSafeInteger(remaining) || remaining <= 0)
          throw authError('AUTH_LOGIN_TIMED_OUT', { stage: 'device' });
        const tokens = await oauth.pollDeviceAuthorizationGrant(
          configuration,
          response,
          undefined,
          { signal: AbortSignal.timeout(remaining) },
        );
        return loginTokens(tokens);
      } catch (error) {
        if (isDeviceAuthorizationTimeout(error, oauth)) {
          throw authError('AUTH_LOGIN_TIMED_OUT', { stage: 'device' });
        }
        throw authError('AUTH_LOGIN_FAILED', { stage: 'device' });
      }
    },
    async createAuthorizationAttempt(attemptInput) {
      let codeVerifier = '';
      let state = '';
      try {
        const redirectUri = validateRedirectUri(attemptInput.redirectUri);
        const expiresAtMs = attemptInput.expiresAtMs;
        if (!Number.isSafeInteger(expiresAtMs) || expiresAtMs <= now()) {
          throw new Error('invalid authorization deadline');
        }
        codeVerifier = oauth.randomPKCECodeVerifier();
        redactor.register(codeVerifier);
        const codeChallenge = await oauth.calculatePKCECodeChallenge(
          codeVerifier,
        );
        state = oauth.randomState();
        const authorizationUrl = oauth.buildAuthorizationUrl(configuration, {
          redirect_uri: redirectUri.href,
          response_type: 'code',
          scope: AUTHORIZATION_SCOPES,
          code_challenge: codeChallenge,
          code_challenge_method: 'S256',
          state,
        });
        const attempt = Object.freeze({
          authorizationUrl,
          redirectUri,
          expiresAtMs,
        });
        secrets.set(attempt, {
          authorizationUrl,
          codeVerifier,
          state,
          redirectUri: redirectUri.href,
          expiresAtMs,
        });
        return attempt;
      } catch {
        codeVerifier = '';
        state = '';
        throw authError('AUTH_LOGIN_FAILED', { stage: 'authorization' });
      }
    },

    disposeAuthorizationAttempt(attempt) {
      const context = consumeAuthorizationAttempt(attempt);
      if (context !== undefined) clearAttemptSecrets(context);
    },

    async exchangeAuthorizationCode(exchangeInput) {
      let attempt: AuthorizationAttempt | undefined;
      let callbackUrl: URL | undefined;
      let context: AttemptSecrets | undefined;
      try {
        attempt = exchangeInput.attempt;
        context = consumeAuthorizationAttempt(attempt);
        if (context === undefined) {
          throw new Error('invalid attempt');
        }
        callbackUrl = exchangeInput.callbackUrl;
        const codes = callbackUrl.searchParams.getAll('code');
        for (const code of codes) redactor.register(code);
        if (
          context.expiresAtMs <= now() ||
          callbackUrl.origin !== new URL(context.redirectUri).origin ||
          callbackUrl.pathname !== new URL(context.redirectUri).pathname ||
          callbackUrl.hash.length > 0
        ) {
          throw new Error('invalid attempt');
        }
        validateCallbackUrl(callbackUrl);
        const tokens = await oauth.authorizationCodeGrant(
          configuration,
          callbackUrl,
          {
            expectedState: context.state,
            pkceCodeVerifier: context.codeVerifier,
          },
          { redirect_uri: context.redirectUri },
        );
        return loginTokens(tokens);
      } catch {
        throw authError('AUTH_LOGIN_FAILED', { stage: 'exchange' });
      } finally {
        if (context !== undefined) {
          clearAttemptSecrets(context);
          if (attempt !== undefined) consumeAuthorizationAttempt(attempt);
        }
        if (callbackUrl !== undefined) {
          try {
            callbackUrl.search = '';
            callbackUrl.hash = '';
          } catch {
            // The caller-owned URL is best-effort cleanup after stable failure.
          }
        }
      }
    },

    async refresh(refreshInput) {
      let callerRefreshToken: string;
      try {
        callerRefreshToken = refreshInput.refreshToken;
        if (typeof callerRefreshToken !== 'string') {
          throw new Error('invalid refresh token');
        }
        redactor.register(callerRefreshToken);
      } catch {
        throw authError('AUTH_REFRESH_FAILED', { stage: 'refresh' });
      }

      let tokens: OAuthTokenResponse;
      try {
        tokens = await oauth.refreshTokenGrant(
          configuration,
          callerRefreshToken,
        );
      } catch (error) {
        if (isTrustedInvalidGrant(error, oauth)) {
          throw createTrustedInvalidGrantFailure(protocolClient);
        }
        throw authError('AUTH_REFRESH_FAILED', { stage: 'refresh' });
      }

      try {
        const accessToken = requiredToken(tokens.access_token);
        redactor.register(accessToken);
        const refreshToken =
          optionalToken(tokens.refresh_token) ?? callerRefreshToken;
        redactor.register(refreshToken);
        if (
          typeof tokens.token_type !== 'string' ||
          tokens.token_type.toLowerCase() !== 'bearer'
        ) {
          throw new Error('invalid token type');
        }
        const scopes = parseScopes(tokens.scope, GRANTED_OAUTH_SCOPES);
        const expiration = expiresAt(tokens.expires_in, now);
        return Object.freeze({
          accessToken,
          refreshToken,
          tokenType: 'bearer',
          ...(expiration === undefined ? {} : { expiresAtMs: expiration }),
          authorizationScopes: Object.freeze(authorizationScopes(scopes)),
        });
      } catch {
        throw authError('AUTH_REFRESH_FAILED', { stage: 'refresh' });
      }
    },

    async fetchUserInfo(userInfoInput) {
      let errorCode: 'AUTH_LOGIN_FAILED' | 'AUTH_REFRESH_FAILED' =
        'AUTH_LOGIN_FAILED';
      try {
        const accessToken = userInfoInput.accessToken;
        const expectedIdentity = userInfoInput.expectedIdentity;
        errorCode =
          expectedIdentity === undefined
            ? 'AUTH_LOGIN_FAILED'
            : 'AUTH_REFRESH_FAILED';
        if (typeof accessToken !== 'string') {
          throw new Error('invalid access token');
        }
        redactor.register(accessToken);
        const response = await guardedFetch(userInfoEndpoint.href, {
          body: undefined,
          headers: { authorization: `Bearer ${accessToken}` },
          method: 'GET',
          redirect: 'manual',
        });
        if (!response.ok) throw new Error('userinfo failed');
        const parsed = userInfoSchema.parse(await response.json());
        const userInfo = { userId: parsed.sub, tenantId: parsed.org_id };
        if (
          expectedIdentity !== undefined &&
          (userInfo.userId !== expectedIdentity.userId ||
            userInfo.tenantId !== expectedIdentity.tenantId)
        ) {
          throw new Error('identity mismatch');
        }
        return userInfo;
      } catch {
        throw authError(errorCode, { stage: 'userinfo' });
      }
    },
  } satisfies OAuthProtocolClient);
  registerTrustedOAuthClient(protocolClient);
  return protocolClient;
};
