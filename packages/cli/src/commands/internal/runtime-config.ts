import { isAbsolute, join } from 'node:path';

import {
  createCredentialProvider,
  createGrantApi,
  createLoginService,
  createLogoutService,
  createOAuthProtocolClient,
  createSecretRedactor,
  createStatusService,
  credentialLockKey,
  type OAuthProtocolClient,
} from '../../auth/index.js';
import { createFsSafeCredentialLock } from '../../auth/adapters/file-lock.js';
import { createKeyringCredentialStore } from '../../auth/adapters/keyring.js';
import { createSecureFileCredentialStore } from '../../auth/adapters/secure-file.js';
import { consumeTrustedOAuthDiscoveryFailure } from '../../auth/internal/discovery-failure.js';
import {
  createTrustedCliOAuthConfig,
  type TrustedCliOAuthConfig,
} from '../../config/rrweb.js';
import type {
  CliDependencies,
  RrwebCliRuntimeInput,
} from '../runtime-config.js';
import { cliUserAgent } from '../../cli-version.js';
import { createTrustedRuntimeDiscoveryFailure } from './runtime-discovery-failure.js';

const OPERATION_TIMEOUT_MS = 30_000;
const LOGIN_TIMEOUT_MS = 5 * 60_000;
const LOCK_STALE_MS = 10 * 60_000;
const REFRESH_BEFORE_EXPIRY_MS = 60_000;

export type RrwebCliRuntimeInternals = Readonly<{
  createOAuthProtocolClient: typeof createOAuthProtocolClient;
  createGrantApi?: typeof createGrantApi;
}>;

function validateRuntimeInput(input: RrwebCliRuntimeInput): {
  readonly configuration: TrustedCliOAuthConfig;
  readonly storeSelection: 'system' | { readonly secureFile: string };
  readonly stateDirectory: string;
} {
  try {
    if (!(input.configuration.issuer instanceof URL)) throw new TypeError();
    const issuer = new URL(input.configuration.issuer.href);
    if (
      issuer.protocol !== 'https:' ||
      issuer.href !== `${issuer.origin}/` ||
      input.configuration.redirectPath !== '/oauth/callback' ||
      input.configuration.grantScopes.length !== 3 ||
      input.configuration.grantScopes[0] !== 'shareable_links:manage' ||
      input.configuration.grantScopes[1] !== 'user:org:read' ||
      input.configuration.grantScopes[2] !== 'offline_access' ||
      !isAbsolute(input.stateDirectory) ||
      input.stateDirectory.includes('\0')
    ) {
      throw new TypeError();
    }
    const configuration = createTrustedCliOAuthConfig({
      issuer: issuer.origin,
      clientId: input.configuration.clientId,
      allowedApiOrigins: input.configuration.allowedApiOrigins,
    });
    if (input.storeSelection === 'system') {
      return {
        configuration,
        storeSelection: 'system',
        stateDirectory: input.stateDirectory,
      };
    }
    if (
      typeof input.storeSelection !== 'object' ||
      input.storeSelection === null ||
      !isAbsolute(input.storeSelection.secureFile) ||
      input.storeSelection.secureFile.includes('\0')
    ) {
      throw new TypeError();
    }
    return {
      configuration,
      storeSelection: Object.freeze({
        secureFile: input.storeSelection.secureFile,
      }),
      stateDirectory: input.stateDirectory,
    };
  } catch {
    throw new TypeError('CLI runtime configuration is invalid.');
  }
}

export async function createRrwebCliRuntimeInternal(
  input: RrwebCliRuntimeInput,
  internals: RrwebCliRuntimeInternals = {
    createOAuthProtocolClient,
  },
): Promise<CliDependencies> {
  const validated = validateRuntimeInput(input);
  const issuer = new URL(validated.configuration.issuer.href);
  const clientId = validated.configuration.clientId;
  const allowedApiOrigins = Object.freeze([
    ...validated.configuration.allowedApiOrigins,
  ]) as readonly [string, ...string[]];
  const redactor = createSecretRedactor();
  const store =
    validated.storeSelection === 'system'
      ? createKeyringCredentialStore({
          issuer,
          clientId,
          operationTimeoutMs: OPERATION_TIMEOUT_MS,
        })
      : createSecureFileCredentialStore({
          filePath: validated.storeSelection.secureFile,
          operationTimeoutMs: OPERATION_TIMEOUT_MS,
        });
  const lock = createFsSafeCredentialLock({
    targetPath: join(
      validated.stateDirectory,
      `${credentialLockKey({ issuer, clientId })}.lock`,
    ),
    timeoutMs: OPERATION_TIMEOUT_MS,
    staleMs: LOCK_STALE_MS,
  });
  let oauth: OAuthProtocolClient;
  const protocolFactory = internals.createOAuthProtocolClient;
  const usesBuiltInProtocolFactory =
    protocolFactory === createOAuthProtocolClient;
  try {
    oauth = await protocolFactory({
      issuer,
      clientId,
      operationTimeoutMs: OPERATION_TIMEOUT_MS,
      redactor,
      userAgent: cliUserAgent,
    });
  } catch (error) {
    if (
      usesBuiltInProtocolFactory &&
      consumeTrustedOAuthDiscoveryFailure(error, {
        issuer: issuer.origin,
        clientId,
      })
    ) {
      throw createTrustedRuntimeDiscoveryFailure();
    }
    throw error;
  }
  const provider = createCredentialProvider({
    issuer,
    clientId,
    store,
    lock,
    oauth,
    allowedApiOrigins,
    now: Date.now,
    refreshBeforeExpiryMs: REFRESH_BEFORE_EXPIRY_MS,
  });
  const grantApi = (internals.createGrantApi ?? createGrantApi)({
    fetch: globalThis.fetch.bind(globalThis),
    operationTimeoutMs: OPERATION_TIMEOUT_MS,
    userAgent: cliUserAgent,
  });
  return Object.freeze({
    redactor,
    credentials: provider,
    login: createLoginService({
      issuer,
      clientId,
      oauth,
      store,
      lock,
      listen: (await import('../../auth/loopback-callback.js'))
        .listenForOAuthCallback,
      now: Date.now,
    }),
    status: createStatusService({ provider }),
    logout: createLogoutService({
      provider,
      grantApi,
      apiOrigin: allowedApiOrigins[0],
    }),
    loginTimeoutMs: LOGIN_TIMEOUT_MS,
  });
}

export function createDefaultRrwebCliRuntime(
  input: RrwebCliRuntimeInput,
): Promise<CliDependencies> {
  return createRrwebCliRuntimeInternal(input);
}
