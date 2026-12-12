import type {
  AuthStatus,
  LogoutResult,
  SecretRedactor,
} from '../auth/index.js';

export type CommandWriter = (message: string) => unknown;

export function writeJson(
  writer: CommandWriter,
  value: Readonly<Record<string, unknown>>,
): void {
  writer(`${JSON.stringify(value)}\n`);
}

export function statusOutput(status: AuthStatus): {
  readonly exitCode: number;
  readonly stream: 'stdout' | 'stderr';
  readonly value: Readonly<Record<string, unknown>>;
} {
  if (status.kind === 'authenticated') {
    return Object.freeze({
      exitCode: 0,
      stream: 'stdout',
      value: Object.freeze({
        state: 'authenticated',
        clientId: status.clientId,
        grantedScopes: Object.freeze([...status.scopes]),
        ...(status.expiresAtMs === undefined
          ? {}
          : { expiresAt: new Date(status.expiresAtMs).toISOString() }),
      }),
    });
  }
  if (status.kind === 'loggedOut') {
    return Object.freeze({
      exitCode: 0,
      stream: 'stdout',
      value: Object.freeze({ state: 'loggedOut' }),
    });
  }
  return Object.freeze({
    exitCode: 1,
    stream: 'stderr',
    value: Object.freeze({ state: status.kind }),
  });
}

export function whoamiOutput(status: AuthStatus): {
  readonly exitCode: number;
  readonly stream: 'stdout' | 'stderr';
  readonly value: Readonly<Record<string, unknown>>;
} {
  if (status.kind === 'authenticated') {
    return Object.freeze({
      exitCode: 0,
      stream: 'stdout',
      value: Object.freeze({
        userId: status.userId,
        organizationId: status.tenantId,
      }),
    });
  }
  return Object.freeze({
    exitCode: 1,
    stream: 'stderr',
    value: Object.freeze({ state: status.kind }),
  });
}

export function logoutOutput(result: LogoutResult): {
  readonly exitCode: number;
  readonly stream: 'stdout' | 'stderr';
  readonly value: Readonly<Record<string, unknown>>;
} {
  if (result.kind === 'loggedOut' || result.kind === 'alreadyLoggedOut') {
    return Object.freeze({
      exitCode: 0,
      stream: 'stdout',
      value: Object.freeze({ state: 'loggedOut' }),
    });
  }
  return Object.freeze({
    exitCode: 1,
    stream: 'stderr',
    value: Object.freeze({ state: result.kind }),
  });
}

export function redactAuthorizationUrl(
  value: URL,
  redactor: SecretRedactor,
): { readonly browserUrl: string; readonly displayUrl: string } {
  try {
    const browserUrl = value.href;
    const displayUrl = redactor.redact(browserUrl);
    if (typeof displayUrl !== 'string') throw new TypeError();
    return Object.freeze({ browserUrl, displayUrl });
  } catch {
    throw new TypeError('Authorization URL is invalid.');
  }
}
