import { homedir } from 'node:os';
import { constants } from 'node:fs';
import {
  open,
  readFile as readFileFromDisk,
  stat as statFromDisk,
} from 'node:fs/promises';
import { join } from 'node:path';

export type CredentialKind = 'public' | 'private';

type CredentialOptions = {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  readFile?: (path: string) => Promise<string>;
  stat?: (path: string) => Promise<{ mode: number }>;
};

type CredentialSettings = {
  valueVariable: string;
  fileVariable: string;
  defaultFileName: string;
  acceptedPrefixes: readonly string[];
};

/** No credential is configured in the environment or the default file. */
export class MissingRrwebCredentialError extends Error {}

/**
 * True when a configured key file is missing or unreadable, as opposed to
 * present with invalid contents or permissions.
 */
export function isUnavailableCredentialFileError(error: unknown): boolean {
  return error instanceof CredentialFileError && error.reason === 'unavailable';
}

class CredentialFileError extends Error {
  constructor(readonly reason: 'unavailable' | 'invalid', message: string) {
    super(message);
  }
}

const settingsByKind: Record<CredentialKind, CredentialSettings> = {
  public: {
    valueVariable: 'RRWEB_PUBLIC_API_KEY',
    fileVariable: 'RRWEB_PUBLIC_API_KEY_FILE',
    defaultFileName: 'public-api-key',
    acceptedPrefixes: ['public_key_rr_', 'test_public_key_rr_'],
  },
  private: {
    valueVariable: 'RRWEB_PRIVATE_API_KEY',
    fileVariable: 'RRWEB_PRIVATE_API_KEY_FILE',
    defaultFileName: 'private-api-key',
    acceptedPrefixes: ['secret_key_rr_', 'test_secret_key_rr_'],
  },
};

function validateCredential(
  value: string,
  source: string,
  settings: CredentialSettings,
): string {
  if (
    !settings.acceptedPrefixes.some(
      (prefix) => value.startsWith(prefix) && value.length > prefix.length,
    )
  ) {
    throw new Error(`Invalid rrweb credential in ${source}`);
  }

  return value;
}

export function parsePrivateApiKeyCandidate(
  value: string,
  source: string,
): string {
  return validateCredential(value.trim(), source, settingsByKind.private);
}

export function privateApiKeyFromEnvironment(
  env: NodeJS.ProcessEnv,
): string | undefined {
  const value = env.RRWEB_PRIVATE_API_KEY?.trim();
  return value
    ? parsePrivateApiKeyCandidate(value, 'RRWEB_PRIVATE_API_KEY')
    : undefined;
}

export async function resolveConfiguredPrivateApiKey(
  options: Omit<CredentialOptions, 'env'> & { env?: NodeJS.ProcessEnv } = {},
): Promise<string> {
  const file = options.env?.RRWEB_PRIVATE_API_KEY_FILE;
  return resolveRrwebCredential('private', {
    ...options,
    env: file === undefined ? {} : { RRWEB_PRIVATE_API_KEY_FILE: file },
  });
}

async function readCredentialFile(
  path: string,
  settings: CredentialSettings,
  readFile: (path: string) => Promise<string>,
  stat: (path: string) => Promise<{ mode: number }>,
): Promise<string> {
  let fileMode: number;
  try {
    fileMode = (await stat(path)).mode;
  } catch {
    throw new CredentialFileError(
      'unavailable',
      `Unable to read rrweb credential file ${path}`,
    );
  }

  if (process.platform !== 'win32' && (fileMode & 0o777) !== 0o600) {
    throw new CredentialFileError(
      'invalid',
      `rrweb credential file ${path} must use mode 0600`,
    );
  }

  let value: string;
  try {
    value = (await readFile(path)).trim();
  } catch {
    throw new CredentialFileError(
      'unavailable',
      `Unable to read rrweb credential file ${path}`,
    );
  }

  if (value.length === 0) {
    throw new CredentialFileError(
      'invalid',
      `rrweb credential file ${path} is empty`,
    );
  }

  return validateCredential(value, path, settings);
}

async function readCredentialFileSecurely(
  path: string,
  settings: CredentialSettings,
): Promise<string> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    throw new CredentialFileError(
      'unavailable',
      `Unable to read rrweb credential file ${path}`,
    );
  }

  try {
    let fileStats;
    try {
      fileStats = await handle.stat();
    } catch {
      throw new CredentialFileError(
        'unavailable',
        `Unable to read rrweb credential file ${path}`,
      );
    }
    if (!fileStats.isFile()) {
      throw new CredentialFileError(
        'invalid',
        `rrweb credential file ${path} must be a regular file`,
      );
    }
    if (process.platform !== 'win32' && (fileStats.mode & 0o777) !== 0o600) {
      throw new CredentialFileError(
        'invalid',
        `rrweb credential file ${path} must use mode 0600`,
      );
    }

    let value: string;
    try {
      value = (await handle.readFile({ encoding: 'utf8' })).trim();
    } catch {
      throw new CredentialFileError(
        'unavailable',
        `Unable to read rrweb credential file ${path}`,
      );
    }
    if (value.length === 0) {
      throw new CredentialFileError(
        'invalid',
        `rrweb credential file ${path} is empty`,
      );
    }

    return validateCredential(value, path, settings);
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export async function resolveRrwebCredential(
  kind: CredentialKind,
  options: CredentialOptions = {},
): Promise<string> {
  const settings = settingsByKind[kind];
  const env = options.env ?? process.env;
  const environmentValue = env[settings.valueVariable]?.trim();

  if (environmentValue) {
    return validateCredential(
      environmentValue,
      settings.valueVariable,
      settings,
    );
  }

  const explicitFile = env[settings.fileVariable]?.trim();
  const defaultPath = join(
    options.homeDir ?? homedir(),
    '.config',
    'rrweb',
    'pr-replay',
    settings.defaultFileName,
  );
  const filePath = explicitFile || defaultPath;

  try {
    if (options.readFile || options.stat) {
      const readFile =
        options.readFile ?? ((path: string) => readFileFromDisk(path, 'utf8'));
      const stat = options.stat ?? statFromDisk;
      return await readCredentialFile(filePath, settings, readFile, stat);
    }

    return await readCredentialFileSecurely(filePath, settings);
  } catch (error) {
    if (explicitFile) {
      throw error;
    }

    if (error instanceof CredentialFileError && error.reason === 'invalid') {
      throw error;
    }

    throw new MissingRrwebCredentialError(
      `Missing ${settings.valueVariable}; unable to use default credential file ${defaultPath}`,
    );
  }
}
