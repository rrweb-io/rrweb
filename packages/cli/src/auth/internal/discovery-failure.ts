import { AuthError } from '../errors.js';

type DiscoveryIdentity = Readonly<{ issuer: string; clientId: string }>;

const trustedDiscoveryFailures = new WeakMap<AuthError, DiscoveryIdentity>();
const WEAK_MAP_DELETE = WeakMap.prototype.delete;
const WEAK_MAP_GET = WeakMap.prototype.get;
const WEAK_MAP_SET = WeakMap.prototype.set;

export function createTrustedOAuthDiscoveryFailure(
  identity: DiscoveryIdentity,
): AuthError {
  const failure = new AuthError({
    code: 'AUTH_CONFIGURATION_INVALID',
    context: { stage: 'discovery' },
  });
  WEAK_MAP_SET.call(
    trustedDiscoveryFailures,
    failure,
    Object.freeze({ ...identity }),
  );
  return failure;
}

export function consumeTrustedOAuthDiscoveryFailure(
  value: unknown,
  expected: DiscoveryIdentity,
): boolean {
  if (typeof value === 'object' && value !== null) {
    const identity = WEAK_MAP_GET.call(
      trustedDiscoveryFailures,
      value as AuthError,
    ) as DiscoveryIdentity | undefined;
    if (
      identity?.issuer === expected.issuer &&
      identity.clientId === expected.clientId
    ) {
      WEAK_MAP_DELETE.call(trustedDiscoveryFailures, value as AuthError);
      return true;
    }
  }
  return false;
}
