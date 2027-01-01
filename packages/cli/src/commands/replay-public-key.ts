import type { Command } from 'commander';
import { createPrivateDirectory } from '@openclaw/fs-safe/permissions';
import { root } from '@openclaw/fs-safe/root';
import type { OpenResult, Root } from '@openclaw/fs-safe/root';
import { lstat, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { AuthError } from '../auth/index.js';
import type { ResolvedAuthorization } from '../auth/types.js';
import { cliUserAgent } from '../cli-version.js';
import {
  isUnavailableCredentialFileError,
  MissingRrwebCredentialError,
} from '../replay/credentials.js';
import {
  createReplayAuthorizationResolver,
  type ReplayCredentialDependencies,
} from './replay-authorization.js';
import { requireProtocol } from './replay-options.js';

const TIMEOUT_MS = 30_000;
const publicKeyPattern = /^(?:test_)?public_key_rr_[A-Za-z0-9._~-]+$/u;
// Stable error code the API returns when the organization has no public key.
const NO_PUBLIC_API_KEY_CODE = 'no_public_api_key';
const errorResponseSchema = z.object({ error: z.object({ code: z.string() }) });
const publicApiKeyResponseSchema = z.object({
  publicApiKey: z.string().regex(publicKeyPattern),
});

export const LOGIN_REQUIRED_MESSAGE =
  'public-key: rrweb login required. Run `npx --yes @rrweb/cli auth login --device`, select your organization, then retry.\n';

/** Thrown for failures the operator fixes by logging in again. */
export class PublicKeyLoginRequiredError extends Error {
  constructor() {
    super('public-key: login required');
  }
}

type PublicKeyOptions = {
  check?: boolean;
  skillProtocol?: string;
  output?: string;
  credentialStore?: string;
  credentialFile?: string;
};

export type PublicKeyDependencies = ReplayCredentialDependencies & {
  fetch?: typeof globalThis.fetch;
  homeDir?: string;
  writeStdout: (message: string) => unknown;
};

export function defaultPublicKeyPath(homeDir = homedir()): string {
  return join(homeDir, '.config', 'rrweb', 'pr-replay', 'public-api-key');
}

const LOGIN_FIXABLE_AUTH_CODES = new Set([
  'AUTH_STORED_GRANT_INVALID',
  'AUTH_REFRESH_INVALID_GRANT',
]);

/**
 * True when no stored grant or configured key exists, or the stored grant is
 * no longer valid. Credential-store, network and configuration failures are
 * reported as-is because logging in again would not fix them.
 */
function needsLogin(error: unknown): boolean {
  if (error instanceof AuthError) {
    return LOGIN_FIXABLE_AUTH_CODES.has(error.code);
  }
  // The configured-key fallback found no OAuth grant and no private key file.
  return (
    error instanceof MissingRrwebCredentialError ||
    isUnavailableCredentialFileError(error)
  );
}

async function fetchPublicApiKey(
  apiOrigin: string,
  authorization: ResolvedAuthorization,
  fetch: typeof globalThis.fetch,
): Promise<string> {
  // One deadline covers the request and reading its body, so a stalled
  // response can't hang the command.
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), TIMEOUT_MS);
  try {
    let response: Response;
    let body: string;
    try {
      response = await fetch(new URL('/public-api-key', apiOrigin), {
        headers: {
          authorization: `Bearer ${authorization.bearerToken}`,
          'user-agent': cliUserAgent,
        },
        redirect: 'manual',
        signal: abortController.signal,
      });
      body = await response.text();
    } catch {
      throw new Error('public-key: the rrweb API could not be reached');
    }
    if (response.status === 401 || response.status === 403) {
      // An environment or direct API key takes precedence over OAuth, so
      // logging in can't fix it. A private key file is only a fallback for a
      // missing login, so logging in does replace it.
      if (
        authorization.kind === 'apiKey' &&
        authorization.source !== 'configuredFile'
      ) {
        throw new Error(
          body.includes('missing scope read:recordingEvents')
            ? 'public-key: the configured private API key needs read:recordingEvents'
            : 'public-key: the configured private API key was rejected',
        );
      }
      throw new PublicKeyLoginRequiredError();
    }
    if (response.status === 404) {
      throw new Error(
        errorCode(body) === NO_PUBLIC_API_KEY_CODE
          ? 'public-key: your organization has no public API key; create one in the rrweb dashboard'
          : 'public-key: the rrweb API does not support this command',
      );
    }
    if (response.status !== 200) {
      throw new Error(
        `public-key: the rrweb API returned an error (${response.status})`,
      );
    }
    try {
      return publicApiKeyResponseSchema.parse(JSON.parse(body)).publicApiKey;
    } catch {
      throw new Error('public-key: the rrweb API response was malformed');
    }
  } finally {
    clearTimeout(timer);
  }
}

function errorCode(body: string): string | undefined {
  try {
    return errorResponseSchema.parse(JSON.parse(body)).error.code;
  } catch {
    return undefined;
  }
}

const MAX_EXISTING_BYTES = 4096;

function isMissing(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = Reflect.get(error, 'code');
  return code === 'ENOENT' || code === 'not-found';
}

async function ensureParentDirectory(directory: string): Promise<void> {
  try {
    await lstat(directory);
    return;
  } catch (error) {
    if (!isMissing(error)) {
      throw new Error(`public-key: unable to inspect ${directory}`);
    }
  }
  // A new parent is private. An existing one keeps its mode.
  if (process.platform === 'win32') {
    await createPrivateDirectory(directory);
  } else {
    await mkdir(directory, { recursive: true, mode: 0o700 });
  }
}

/**
 * Only ever replace a missing or blank file, or an earlier public key. This
 * protects every other file, including the CLI's own credentials, whatever
 * path, alias or symlinked directory points at it.
 */
async function assertReplaceable(
  keyRoot: Root,
  name: string,
  path: string,
): Promise<void> {
  let existing: OpenResult;
  try {
    existing = await keyRoot.open(name);
  } catch (error) {
    if (isMissing(error)) return;
    throw new Error(`public-key: ${path} exists and is not a regular file`);
  }
  try {
    if (!existing.stat.isFile()) {
      throw new Error(`public-key: ${path} exists and is not a regular file`);
    }
    if (existing.stat.size === 0) return;
    // A public key file is tiny; anything larger is something else.
    const current =
      existing.stat.size > MAX_EXISTING_BYTES
        ? undefined
        : (await existing.handle.readFile({ encoding: 'utf8' })).trim();
    if (
      current === undefined ||
      (current !== '' && !publicKeyPattern.test(current))
    ) {
      throw new Error(
        `public-key: ${path} exists and does not contain a public API key; refusing to overwrite it`,
      );
    }
  } finally {
    await existing.handle.close();
  }
}

/**
 * Atomically replace `path` with `value` (mode 0600) through fs-safe, which
 * rejects symlinks and hard links and leaves an existing parent's mode alone.
 */
async function writePrivateFile(path: string, value: string): Promise<void> {
  const directory = dirname(path);
  const name = basename(path);
  await ensureParentDirectory(directory);
  const keyRoot = await root(directory, {
    hardlinks: 'reject',
    symlinks: 'reject',
  });
  await assertReplaceable(keyRoot, name, path);
  await keyRoot.write(name, `${value}\n`, { mode: 0o600, overwrite: true });
}

export async function runReplayPublicKeyCommand(
  options: PublicKeyOptions,
  dependencies: PublicKeyDependencies,
): Promise<void> {
  requireProtocol(options.skillProtocol);
  if (options.check) {
    dependencies.writeStdout('rrweb replay public-key protocol 1 ready\n');
    return;
  }
  if (options.output !== undefined && !isAbsolute(options.output)) {
    throw new Error('arguments: --output must be an absolute path');
  }
  const path = options.output ?? defaultPublicKeyPath(dependencies.homeDir);
  let apiOrigin: string;
  let authorization: ResolvedAuthorization;
  try {
    const resolver = createReplayAuthorizationResolver(options, dependencies);
    apiOrigin = resolver.apiOrigin;
    authorization = await resolver.resolveAuthorization(apiOrigin);
  } catch (error) {
    if (needsLogin(error)) throw new PublicKeyLoginRequiredError();
    throw new Error(
      `public-key: no rrweb credential is available (${
        error instanceof Error ? error.message : 'unknown error'
      })`,
    );
  }
  const publicKey = await fetchPublicApiKey(
    apiOrigin,
    authorization,
    dependencies.fetch ?? globalThis.fetch,
  );
  try {
    await writePrivateFile(path, publicKey);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('public-key:')) {
      throw error;
    }
    throw new Error(`public-key: unable to write ${path}`);
  }
  // Report the location only; the key itself never reaches stdout.
  dependencies.writeStdout(`${JSON.stringify({ path })}\n`);
}

export type ReplayPublicKeyCommandContext = PublicKeyDependencies & {
  writeStderr: (message: string) => unknown;
  setExitCode: (code: number) => void;
};

export function registerReplayPublicKeyCommand(
  replay: Command,
  context: ReplayPublicKeyCommandContext,
): void {
  replay
    .command('public-key')
    .description(
      "Save your organization's public API key for recording a replay",
    )
    .option('--check', 'check the skill protocol without operational work')
    .option('--skill-protocol <version>', 'skill protocol version')
    .option(
      '--output <absolute-path>',
      'file to write (default ~/.config/rrweb/pr-replay/public-api-key)',
    )
    .option(
      '--credential-store <system|secure-file>',
      'credential storage backend',
    )
    .option(
      '--credential-file <absolute-path>',
      'secure credential file (secure-file only)',
    )
    .action(async (options: PublicKeyOptions) => {
      try {
        await runReplayPublicKeyCommand(options, context);
      } catch (error) {
        if (error instanceof PublicKeyLoginRequiredError) {
          context.writeStderr(LOGIN_REQUIRED_MESSAGE);
          context.setExitCode(3);
          return;
        }
        const message =
          error instanceof Error &&
          (error.message.startsWith('arguments:') ||
            error.message.startsWith('public-key:'))
            ? error.message
            : 'public-key: failed';
        context.writeStderr(`${message}\n`);
        context.setExitCode(message.startsWith('arguments:') ? 2 : 1);
      }
    });
}
