import { createHash } from 'node:crypto';

import { parseNonEmptyString } from '../config.js';
import { AuthError } from '../errors.js';
import {
  parseStoredOAuthGrant,
  serializeStoredOAuthGrant,
} from '../stored-grant.js';
import type { CredentialStore } from '../types.js';

const DEFAULT_SERVICE_NAME = 'rrweb-cloud-cli';
const KEYRING_MODULE: string = '@napi-rs/keyring';

interface PasswordEntry {
  deletePassword(): Promise<boolean>;
  getPassword(): Promise<string | null>;
  setPassword(password: string): Promise<void>;
}

function unavailableError(): AuthError {
  return new AuthError({ code: 'AUTH_CREDENTIAL_STORE_UNAVAILABLE' });
}

function invalidStoredGrantError(): AuthError {
  return new AuthError({ code: 'AUTH_STORED_GRANT_INVALID' });
}

function configurationError(field: string): AuthError {
  return new AuthError({
    code: 'AUTH_CONFIGURATION_INVALID',
    context: { field },
  });
}

async function openEntry(
  service: string,
  account: string,
): Promise<PasswordEntry> {
  // Keep the optional native package out of the consumer's type graph.
  const { AsyncEntry } = await import(KEYRING_MODULE);
  if (process.platform === 'win32') {
    // Keytar used service/account as the Windows target and stored UTF-8 bytes.
    const entry = AsyncEntry.withTarget(
      `${service}/${account}`,
      service,
      account,
    );
    return {
      async getPassword() {
        const secret: unknown = await entry.getSecret();
        if (secret === null) return null;
        if (!Array.isArray(secret)) throw invalidStoredGrantError();
        return Buffer.from(secret).toString('utf8');
      },
      setPassword: (password) => entry.setSecret(Buffer.from(password)),
      deletePassword: () => entry.deleteCredential(),
    };
  }
  // Never silently fall back to a volatile kernel keyring on Linux.
  return new AsyncEntry(service, account, {
    linux: { store: 'secret-service' },
  });
}

function sha256Base64Url(value: string): string {
  return createHash('sha256').update(value).digest('base64url');
}

export function keyringAccountKey(input: {
  readonly issuer: URL;
  readonly clientId: string;
}): string {
  return `oauth:${sha256Base64Url(`${input.issuer.href}\0${input.clientId}`)}`;
}

function parseStoredPassword(password: unknown) {
  if (typeof password !== 'string') {
    throw invalidStoredGrantError();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(password);
  } catch {
    throw invalidStoredGrantError();
  }

  return parseStoredOAuthGrant(parsed);
}

export function createKeyringCredentialStore(input: {
  readonly issuer: URL;
  readonly clientId: string;
  readonly operationTimeoutMs: number;
  readonly serviceName?: 'rrweb-cloud-cli';
}): CredentialStore {
  if (
    !Number.isSafeInteger(input.operationTimeoutMs) ||
    input.operationTimeoutMs <= 0
  ) {
    throw configurationError('operationTimeoutMs');
  }

  const clientId = parseNonEmptyString(input.clientId, 'clientId');
  const serviceName = input.serviceName ?? DEFAULT_SERVICE_NAME;
  const account = keyringAccountKey({ issuer: input.issuer, clientId });

  async function runBounded<T>(operation: () => Promise<T>): Promise<T> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(
        () => reject(unavailableError()),
        input.operationTimeoutMs,
      );
    });

    try {
      return await Promise.race([operation(), timedOut]);
    } catch {
      throw unavailableError();
    } finally {
      if (timeout !== undefined) {
        clearTimeout(timeout);
      }
    }
  }

  const loadEntry = () => runBounded(() => openEntry(serviceName, account));

  return {
    async read() {
      let password: unknown;
      try {
        const entry = await loadEntry();
        password = await runBounded(() => entry.getPassword());
      } catch (error) {
        return {
          status: 'unavailable',
          error: error instanceof AuthError ? error : unavailableError(),
        };
      }

      if (password === null) {
        return { status: 'absent' };
      }

      try {
        return {
          status: 'present',
          grant: parseStoredPassword(password),
        };
      } catch (error) {
        return {
          status: 'unavailable',
          error:
            error instanceof AuthError &&
            error.code === 'AUTH_STORED_GRANT_INVALID'
              ? error
              : invalidStoredGrantError(),
        };
      }
    },
    async replace(grant) {
      const password = serializeStoredOAuthGrant(grant);
      const entry = await loadEntry();
      try {
        await entry.setPassword(password);
      } catch {
        throw unavailableError();
      }
    },
    async delete() {
      const entry = await loadEntry();
      let deleted: unknown;
      try {
        deleted = await entry.deletePassword();
      } catch {
        throw unavailableError();
      }
      if (deleted === true) {
        return 'deleted';
      }
      if (deleted === false) {
        return 'absent';
      }
      throw unavailableError();
    },
  };
}
