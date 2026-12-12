import type { AuthError } from './errors.js';

export const GRANTED_OAUTH_SCOPES = [
  'shareable_links:manage',
  'user:org:read',
  'offline_access',
] as const;

export type GrantedOAuthScope = (typeof GRANTED_OAUTH_SCOPES)[number];

export type AccessAuthorizationScope = 'shareable_links:manage';

export type StoredOAuthGrant = {
  readonly version: 1;
  readonly issuer: string;
  readonly clientId: string;
  readonly refreshToken: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly grantedScopes: readonly GrantedOAuthScope[];
  readonly updatedAt: string;
};

export type CredentialStoreRead =
  | { readonly status: 'absent' }
  | { readonly status: 'present'; readonly grant: StoredOAuthGrant }
  | { readonly status: 'unavailable'; readonly error: AuthError };

export interface CredentialStore {
  read(): Promise<CredentialStoreRead>;
  replace(grant: StoredOAuthGrant): Promise<void>;
  delete(): Promise<'deleted' | 'absent'>;
}

export type AllowedApiOrigins = readonly [string, ...string[]];

export type ResolvedAuthorization =
  | {
      readonly kind: 'apiKey';
      readonly source: 'direct' | 'environment' | 'configuredFile';
      readonly bearerToken: string;
      readonly allowedApiOrigins: AllowedApiOrigins;
    }
  | {
      readonly kind: 'oauth';
      readonly bearerToken: string;
      readonly tenantId: string;
      readonly userId: string;
      readonly clientId: string;
      readonly scopes: readonly GrantedOAuthScope[];
      readonly expiresAtMs?: number;
      readonly allowedApiOrigins: AllowedApiOrigins;
    };
