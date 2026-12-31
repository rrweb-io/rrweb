import {
  AuthError,
  createApiKeyAuthorization,
  type CredentialProvider,
  type ResolvedAuthorization,
} from '../auth/index.js';
import {
  getRrwebProductionCliOAuthConfig,
  type TrustedCliOAuthConfig,
} from '../config/rrweb.js';
import {
  parsePrivateApiKeyCandidate,
  privateApiKeyFromEnvironment,
  resolveConfiguredPrivateApiKey,
} from '../replay/credentials.js';
import {
  parseStoreSelection,
  type RuntimeStoreSelection,
} from './store-selection.js';

export type ReplayCredentialDependencies = Readonly<{
  configuration?: TrustedCliOAuthConfig;
  createRuntime: (
    selection: RuntimeStoreSelection,
  ) => Promise<Readonly<{ credentials?: CredentialProvider }>>;
  directApiKey?: string;
  env?: NodeJS.ProcessEnv;
  readConfiguredPrivateApiKey?: (env: NodeJS.ProcessEnv) => Promise<string>;
}>;
type ReplayCredentialRuntime = Awaited<
  ReturnType<ReplayCredentialDependencies['createRuntime']>
>;
function configuredFileFallback(error: unknown): boolean {
  return (
    error instanceof AuthError &&
    error.code === 'AUTH_CONFIGURATION_INVALID' &&
    Object.keys(error.context).length === 0
  );
}

export function createReplayAuthorizationResolver(
  options: { credentialStore?: string; credentialFile?: string },
  dependencies: ReplayCredentialDependencies,
): {
  apiOrigin: string;
  resolveAuthorization: (apiOrigin: string) => Promise<ResolvedAuthorization>;
} {
  const storeSelection = parseStoreSelection(options);
  const configuration =
    dependencies.configuration ?? getRrwebProductionCliOAuthConfig();
  const apiOrigin = configuration.allowedApiOrigins[0];
  const env = dependencies.env ?? process.env;
  const configuredFileEnvironment: NodeJS.ProcessEnv = Object.freeze(
    env.RRWEB_PRIVATE_API_KEY_FILE === undefined
      ? {}
      : { RRWEB_PRIVATE_API_KEY_FILE: env.RRWEB_PRIVATE_API_KEY_FILE },
  );
  const directApiKey =
    dependencies.directApiKey === undefined
      ? undefined
      : parsePrivateApiKeyCandidate(dependencies.directApiKey, 'direct');
  const environmentApiKey =
    directApiKey === undefined ? privateApiKeyFromEnvironment(env) : undefined;
  let runtimePromise: Promise<ReplayCredentialRuntime> | undefined;
  const runtime = (): Promise<ReplayCredentialRuntime> =>
    (runtimePromise ??= dependencies.createRuntime(storeSelection));

  const resolveAuthorization = async (
    requestedOrigin: string,
  ): Promise<ResolvedAuthorization> => {
    if (requestedOrigin !== apiOrigin) {
      throw new AuthError({
        code: 'AUTH_CONFIGURATION_INVALID',
        context: { field: 'apiOrigin' },
      });
    }
    if (directApiKey !== undefined) {
      return createApiKeyAuthorization({
        source: 'direct',
        bearerToken: directApiKey,
        allowedApiOrigins: configuration.allowedApiOrigins,
      });
    }
    if (environmentApiKey !== undefined) {
      return createApiKeyAuthorization({
        source: 'environment',
        bearerToken: environmentApiKey,
        allowedApiOrigins: configuration.allowedApiOrigins,
      });
    }

    const credentialProvider = (await runtime()).credentials;
    if (credentialProvider === undefined) {
      throw new AuthError({ code: 'AUTH_CREDENTIAL_STORE_UNAVAILABLE' });
    }
    try {
      return await credentialProvider.resolve({ apiOrigin: requestedOrigin });
    } catch (error) {
      if (!configuredFileFallback(error)) throw error;
    }

    const configuredApiKey = await (
      dependencies.readConfiguredPrivateApiKey ??
      ((environment) => resolveConfiguredPrivateApiKey({ env: environment }))
    )(configuredFileEnvironment);
    return credentialProvider.resolve({
      apiOrigin: requestedOrigin,
      candidates: { configuredFile: [configuredApiKey] },
    });
  };

  return { apiOrigin, resolveAuthorization };
}
