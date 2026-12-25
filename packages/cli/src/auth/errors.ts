export const AUTH_ERROR_CODES = [
  'AUTH_CONFIGURATION_INVALID',
  'AUTH_STORED_GRANT_INVALID',
  'AUTH_CREDENTIAL_STORE_UNAVAILABLE',
  'AUTH_CREDENTIAL_STORE_READ_FAILED',
  'AUTH_CREDENTIAL_STORE_WRITE_FAILED',
  'AUTH_CREDENTIAL_STORE_DELETE_FAILED',
  'AUTH_LOGIN_FAILED',
  'AUTH_LOGIN_TIMED_OUT',
  'AUTH_REFRESH_INVALID_GRANT',
  'AUTH_REFRESH_FAILED',
  'AUTH_LOGOUT_FAILED',
] as const;

export type AuthErrorCode = (typeof AUTH_ERROR_CODES)[number];

export type RedactedAuthErrorContext = Readonly<
  Record<string, boolean | number | string | null>
>;

const ERROR_MESSAGES = {
  AUTH_CONFIGURATION_INVALID: 'Authentication configuration is invalid.',
  AUTH_STORED_GRANT_INVALID: 'The stored OAuth grant is invalid.',
  AUTH_CREDENTIAL_STORE_UNAVAILABLE: 'The credential store is unavailable.',
  AUTH_CREDENTIAL_STORE_READ_FAILED: 'The credential store could not be read.',
  AUTH_CREDENTIAL_STORE_WRITE_FAILED:
    'The credential store could not be updated.',
  AUTH_CREDENTIAL_STORE_DELETE_FAILED:
    'The credential store entry could not be deleted.',
  AUTH_LOGIN_FAILED: 'OAuth login failed.',
  AUTH_LOGIN_TIMED_OUT: 'OAuth login was not approved in time.',
  AUTH_REFRESH_INVALID_GRANT: 'The OAuth grant is no longer valid.',
  AUTH_REFRESH_FAILED: 'The OAuth grant could not be refreshed.',
  AUTH_LOGOUT_FAILED: 'OAuth logout failed.',
} satisfies Record<AuthErrorCode, string>;

export class AuthError extends Error {
  readonly code: AuthErrorCode;
  readonly context: RedactedAuthErrorContext;

  constructor(input: {
    readonly code: AuthErrorCode;
    readonly context?: RedactedAuthErrorContext;
  }) {
    super(ERROR_MESSAGES[input.code]);
    this.name = 'AuthError';
    this.code = input.code;
    this.context = Object.freeze({ ...input.context });
  }
}

export function createAuthError(input: {
  readonly code: AuthErrorCode;
  readonly context?: RedactedAuthErrorContext;
}): AuthError {
  return new AuthError(input);
}
