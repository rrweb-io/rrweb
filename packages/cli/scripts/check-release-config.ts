import {
  RRWEB_API_ORIGINS,
  RRWEB_PRODUCTION_OAUTH_CLIENT_ID,
  RRWEB_PRODUCTION_OAUTH_ISSUER,
  createTrustedCliOAuthConfig,
  getRrwebProductionCliOAuthConfig,
  type TrustedCliOAuthConfig,
} from '../src/config/rrweb.js';

export const PASS_LINE = 'PASS rrweb-cli-release-config';
export const FAILURE_LINE = 'FAIL rrweb-cli-release-config';

type ReleaseConfigurationResult =
  | Readonly<{ ok: true; line: typeof PASS_LINE }>
  | Readonly<{ ok: false; line: typeof FAILURE_LINE }>;

export function checkRrwebCliReleaseConfiguration(
  loadConfiguration: () => TrustedCliOAuthConfig = getRrwebProductionCliOAuthConfig,
): ReleaseConfigurationResult {
  try {
    const configuration = loadConfiguration();
    if (
      !Object.isFrozen(configuration) ||
      !Object.isFrozen(configuration.grantScopes) ||
      !Object.isFrozen(configuration.allowedApiOrigins) ||
      !(configuration.issuer instanceof URL)
    ) {
      throw new TypeError();
    }
    const issuer = new URL(configuration.issuer.href);
    if (issuer.protocol !== 'https:' || issuer.href !== `${issuer.origin}/`) {
      throw new TypeError();
    }
    const expected = createTrustedCliOAuthConfig({
      issuer: RRWEB_PRODUCTION_OAUTH_ISSUER,
      clientId: RRWEB_PRODUCTION_OAUTH_CLIENT_ID,
      allowedApiOrigins: RRWEB_API_ORIGINS,
    });
    if (
      issuer.href !== expected.issuer.href ||
      configuration.clientId !== expected.clientId ||
      configuration.redirectPath !== expected.redirectPath ||
      configuration.grantScopes.length !== expected.grantScopes.length ||
      configuration.grantScopes.some(
        (scope, index) => scope !== expected.grantScopes[index],
      ) ||
      configuration.allowedApiOrigins.length !==
        expected.allowedApiOrigins.length ||
      configuration.allowedApiOrigins.some(
        (origin, index) => origin !== expected.allowedApiOrigins[index],
      )
    ) {
      throw new TypeError();
    }
    return Object.freeze({ ok: true, line: PASS_LINE });
  } catch {
    return Object.freeze({ ok: false, line: FAILURE_LINE });
  }
}
