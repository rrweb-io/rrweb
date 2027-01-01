import { parseExactHttpOrigin, parseNonEmptyString } from '../auth/config.js';
import { GRANTED_OAUTH_SCOPES } from '../auth/types.js';

export type TrustedCliOAuthConfig = Readonly<{
  issuer: URL;
  clientId: string;
  redirectPath: '/oauth/callback';
  grantScopes: readonly [
    'shareable_links:manage',
    'user:org:read',
    'offline_access',
  ];
  allowedApiOrigins: readonly [string, ...string[]];
}>;

export const RRWEB_API_ORIGINS = Object.freeze([
  'https://api.rrweb.com',
  'https://api.rrwebcloud.com',
] as const);

export const RRWEB_SHARE_ORIGIN = 'https://s.rrweb.com';

/** The short-link origin a trusted API origin issues; none for any other origin. */
export function shareOriginForApiOrigin(apiOrigin: string): string | undefined {
  return RRWEB_API_ORIGINS.some((trusted) => trusted === apiOrigin)
    ? RRWEB_SHARE_ORIGIN
    : undefined;
}

export const RRWEB_PRODUCTION_OAUTH_ISSUER = 'https://clerk.rrweb.com';
export const RRWEB_PRODUCTION_OAUTH_CLIENT_ID = '564FkLcAAP6HJVC8';

const invalidConfiguration = (): TypeError =>
  new TypeError('Trusted CLI OAuth configuration is invalid.');

export function createTrustedCliOAuthConfig(input: {
  readonly issuer: string;
  readonly clientId: string;
  readonly allowedApiOrigins: readonly string[];
}): TrustedCliOAuthConfig {
  try {
    const issuerText = parseExactHttpOrigin(input.issuer, 'issuer');
    const issuer = new URL(issuerText);
    if (issuer.protocol !== 'https:') throw invalidConfiguration();
    const clientId = parseNonEmptyString(input.clientId, 'clientId');
    if (
      !Array.isArray(input.allowedApiOrigins) ||
      input.allowedApiOrigins.length < 1
    ) {
      throw invalidConfiguration();
    }
    const allowedApiOrigins = input.allowedApiOrigins.map((origin) =>
      parseExactHttpOrigin(origin, 'allowedApiOrigins'),
    );
    if (new Set(allowedApiOrigins).size !== allowedApiOrigins.length) {
      throw invalidConfiguration();
    }
    return Object.freeze({
      issuer,
      clientId,
      redirectPath: '/oauth/callback',
      grantScopes: Object.freeze([...GRANTED_OAUTH_SCOPES]) as readonly [
        'shareable_links:manage',
        'user:org:read',
        'offline_access',
      ],
      allowedApiOrigins: Object.freeze(allowedApiOrigins) as readonly [
        string,
        ...string[],
      ],
    });
  } catch {
    throw invalidConfiguration();
  }
}

/**
 * The shipped CLI embeds one immutable production Clerk tuple. Environment
 * variables are intentionally not consulted here.
 */
export function getRrwebProductionCliOAuthConfig(): TrustedCliOAuthConfig {
  return createTrustedCliOAuthConfig({
    issuer: RRWEB_PRODUCTION_OAUTH_ISSUER,
    clientId: RRWEB_PRODUCTION_OAUTH_CLIENT_ID,
    allowedApiOrigins: RRWEB_API_ORIGINS,
  });
}
