import { createHash } from 'node:crypto';

import { parseNonEmptyString } from '../config.js';
import { AuthError } from '../errors.js';
import {
  parseStoredOAuthGrant,
  serializeStoredOAuthGrant,
} from '../stored-grant.js';
import type { CredentialStore } from '../types.js';

const DEFAULT_SERVICE_NAME = 'rrweb-cloud-cli';
const KEYTAR_MODULE_SPECIFIER: string = '@github/keytar';

interface KeytarModule {
  deletePassword(service: string, account: string): Promise<boolean>;
  getPassword(service: string, account: string): Promise<string | null>;
  setPassword(
    service: string,
    account: string,
    password: string,
  ): Promise<void>;
}

let keytarPromise: Promise<KeytarModule> | undefined;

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

function isKeytarModule(value: unknown): value is KeytarModule {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  return (
    typeof Reflect.get(value, 'deletePassword') === 'function' &&
    typeof Reflect.get(value, 'getPassword') === 'function' &&
    typeof Reflect.get(value, 'setPassword') === 'function'
  );
}

async function loadKeytar(): Promise<KeytarModule> {
  keytarPromise ??= import(KEYTAR_MODULE_SPECIFIER).then((module: unknown) => {
    const keytar =
      typeof module === 'object' && module !== null
        ? Reflect.get(module, 'default') ?? module
        : module;
    if (!isKeytarModule(keytar)) {
      throw unavailableError();
    }
    return keytar;
  });

  return keytarPromise;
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

  const loadKeytarBounded = (): Promise<KeytarModule> => runBounded(loadKeytar);

  return {
    async read() {
      let password: unknown;
      try {
        const keytar = await loadKeytarBounded();
        password = await runBounded(() =>
          keytar.getPassword(serviceName, account),
        );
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
      const keytar = await loadKeytarBounded();
      try {
        await keytar.setPassword(serviceName, account, password);
      } catch {
        throw unavailableError();
      }
    },
    async delete() {
      const keytar = await loadKeytarBounded();
      let deleted: unknown;
      try {
        deleted = await keytar.deletePassword(serviceName, account);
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
