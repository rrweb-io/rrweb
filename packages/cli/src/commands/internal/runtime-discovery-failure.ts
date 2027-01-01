const trustedRuntimeDiscoveryFailures = new WeakSet<object>();
const WEAK_SET_ADD = WeakSet.prototype.add;
const WEAK_SET_DELETE = WeakSet.prototype.delete;

export function createTrustedRuntimeDiscoveryFailure(): TypeError {
  const failure = new TypeError('OAuth discovery is unavailable.');
  WEAK_SET_ADD.call(trustedRuntimeDiscoveryFailures, failure);
  return failure;
}

export function consumeTrustedRuntimeDiscoveryFailure(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    WEAK_SET_DELETE.call(trustedRuntimeDiscoveryFailures, value)
  );
}
