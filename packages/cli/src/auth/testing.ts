import { createStoredOAuthGrant } from './stored-grant.js';
import type { CredentialStore, StoredOAuthGrant } from './types.js';

export function createMemoryCredentialStore(
  initialGrant?: StoredOAuthGrant,
): CredentialStore {
  let storedGrant =
    initialGrant === undefined
      ? undefined
      : createStoredOAuthGrant(initialGrant);

  return {
    async read() {
      if (storedGrant === undefined) {
        return { status: 'absent' };
      }

      return {
        status: 'present',
        grant: createStoredOAuthGrant(storedGrant),
      };
    },
    async replace(grant) {
      storedGrant = createStoredOAuthGrant(grant);
    },
    async delete() {
      if (storedGrant === undefined) {
        return 'absent';
      }

      storedGrant = undefined;
      return 'deleted';
    },
  };
}
