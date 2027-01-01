import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseEnv } from 'node:util';
import {
  CREATE_REPLAY_SHARE_DEFAULT_EXPIRY_SECONDS,
  CREATE_REPLAY_SHARE_MIN_EXPIRY_SECONDS,
  CREATE_REPLAY_SHARE_MAX_EXPIRY_SECONDS,
  createReplayShareRequestSchema,
} from '../replay/api-contracts.js';
const RECORDING_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function argumentError(message: string): Error {
  return new Error(`arguments: ${message}`);
}

const expiryKey = 'RRWEB_SHARE_EXPIRES_IN_SECONDS';

const range = `${CREATE_REPLAY_SHARE_MIN_EXPIRY_SECONDS} to ${CREATE_REPLAY_SHARE_MAX_EXPIRY_SECONDS}`;
export const expiryHelp = `override ${expiryKey} (${range}, default ${CREATE_REPLAY_SHARE_DEFAULT_EXPIRY_SECONDS})`;

function projectExpiry(cwd: string): string | undefined {
  function read(directory: string): string | undefined {
    const file = join(directory, '.env');
    try {
      const stat = statSync(file, { throwIfNoEntry: false });
      if (!stat) return undefined;
      if (!stat.isFile()) throw new Error();
      // Never load project credentials or other settings into process.env.
      return parseEnv(readFileSync(file, 'utf8'))[expiryKey];
    } catch {
      throw argumentError(`cannot read ${expiryKey} from .env`);
    }
  }

  const local = read(cwd);
  if (local !== undefined) return local;
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git')))
      return dir === cwd ? undefined : read(dir);
    if (dirname(dir) === dir) return undefined;
  }
}

export function parseExpiry(
  flag: string | undefined,
  env = process.env,
  cwd = process.cwd(),
): number {
  const value = flag ?? env[expiryKey] ?? projectExpiry(cwd);
  if (value === undefined) return CREATE_REPLAY_SHARE_DEFAULT_EXPIRY_SECONDS;
  const parsed = Number(value);
  if (
    !Number.isSafeInteger(parsed) ||
    !createReplayShareRequestSchema.safeParse({ expiresInSeconds: parsed })
      .success
  ) {
    const source = flag === undefined ? expiryKey : '--expires-in-seconds';
    throw argumentError(
      `${source} must be a whole number of seconds from ${range}`,
    );
  }
  return parsed;
}

export function requireProtocol(value: string | undefined): void {
  if (value !== '1') {
    throw argumentError('unsupported or missing --skill-protocol');
  }
}

export function requireRecordingId(value: string | undefined): string {
  if (value === undefined || !RECORDING_ID_PATTERN.test(value)) {
    throw argumentError('--recording-id must be a UUID');
  }
  return value.toLowerCase();
}
