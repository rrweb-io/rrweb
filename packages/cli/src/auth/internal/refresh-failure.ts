import { AuthError } from '../errors.js';

const trustedOAuthClients = new WeakSet<object>();
const trustedInvalidGrantOwners = new WeakMap<AuthError, object>();
const WEAK_SET_ADD = WeakSet.prototype.add;
const WEAK_SET_HAS = WeakSet.prototype.has;
const WEAK_MAP_GET = WeakMap.prototype.get;
const WEAK_MAP_SET = WeakMap.prototype.set;

export function registerTrustedOAuthClient(client: object): void {
  WEAK_SET_ADD.call(trustedOAuthClients, client);
}

export function createTrustedInvalidGrantFailure(owner: object): AuthError {
  const failure = new AuthError({ code: 'AUTH_REFRESH_INVALID_GRANT' });
  if (WEAK_SET_HAS.call(trustedOAuthClients, owner)) {
    WEAK_MAP_SET.call(trustedInvalidGrantOwners, failure, owner);
  }
  return failure;
}

export function isTrustedInvalidGrantFailure(
  value: unknown,
  owner: object,
): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    WEAK_SET_HAS.call(trustedOAuthClients, owner) &&
    WEAK_MAP_GET.call(trustedInvalidGrantOwners, value as AuthError) === owner
  );
}
