import type { Command } from 'commander';
import {
  replayShareCreationResponseSchema,
  validateCanonicalArtifact,
  type ReplayArtifact,
} from '../replay/api-contracts.js';
import {
  createReplayShare,
  revokeReplayArtifact,
  ReplayRevocationUnconfirmedError,
  type CreateReplayShareDependencies,
} from '../replay/share.js';
import {
  createReplayAuthorizationResolver,
  type ReplayCredentialDependencies,
} from './replay-authorization.js';
import {
  expiryHelp,
  parseExpiry,
  requireProtocol,
  requireRecordingId,
} from './replay-options.js';

const TIMEOUT_MS = 30_000;
const REVOCATION_TIMEOUT_MS = 5_000;
const MAX_STDIN_BYTES = 16_384;

type ShareOptions = {
  check?: boolean;
  skillProtocol?: string;
  recordingId?: string;
  expiresInSeconds?: string;
  json?: boolean;
  credentialStore?: string;
  credentialFile?: string;
};

type ShareDependencies = ReplayCredentialDependencies &
  CreateReplayShareDependencies & {
    fetch?: typeof globalThis.fetch;
    writeReplayShare: (artifact: ReplayArtifact) => unknown;
    writeStdout: (message: string) => unknown;
  };

export async function runReplayShareCommand(
  options: ShareOptions,
  dependencies: ShareDependencies,
): Promise<void> {
  requireProtocol(options.skillProtocol);
  if (options.check) {
    dependencies.writeStdout('rrweb replay share protocol 1 ready\n');
    return;
  }
  if (!options.json)
    throw new Error('arguments: --json is required to return the share URL');
  const recordingId = requireRecordingId(options.recordingId);
  const expiresInSeconds = parseExpiry(
    options.expiresInSeconds,
    dependencies.env,
  );
  const { apiOrigin, resolveAuthorization } = createReplayAuthorizationResolver(
    options,
    dependencies,
  );
  const authorization = await resolveAuthorization(apiOrigin);
  const fetch = dependencies.fetch ?? globalThis.fetch;
  const artifact = await createReplayShare(
    {
      recordingId,
      apiBaseUrl: apiOrigin,
      expiresInSeconds,
      authorization,
      deadlineMs: TIMEOUT_MS,
      fetch,
      now: Date.now,
      sleep: (milliseconds) =>
        new Promise((resolve) => setTimeout(resolve, milliseconds)),
    },
    dependencies,
  );
  try {
    // This is the only output that deliberately carries the validated bearer URL.
    await dependencies.writeReplayShare(artifact);
  } catch {
    try {
      await (dependencies.revokeArtifact ?? revokeReplayArtifact)({
        artifact,
        apiBaseUrl: apiOrigin,
        authorization,
        timeoutMs: REVOCATION_TIMEOUT_MS,
        fetch,
      });
    } catch {
      throw new ReplayRevocationUnconfirmedError();
    }
    throw new Error('output: share output failed; share revoked');
  }
}

export async function readShareFromStdin(): Promise<string> {
  if (process.stdin.isTTY)
    throw new Error('arguments: provide share JSON on stdin');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += bytes.length;
    if (size > MAX_STDIN_BYTES)
      throw new Error('arguments: share JSON is too large');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function runReplayRevokeCommand(
  options: Pick<
    ShareOptions,
    'skillProtocol' | 'credentialStore' | 'credentialFile'
  >,
  dependencies: Omit<ShareDependencies, 'writeReplayShare'> & {
    readStdin?: () => Promise<string>;
  },
): Promise<void> {
  requireProtocol(options.skillProtocol);
  let artifact: ReplayArtifact;
  try {
    const text = await (dependencies.readStdin ?? readShareFromStdin)();
    if (Buffer.byteLength(text) > MAX_STDIN_BYTES) throw new Error();
    artifact = replayShareCreationResponseSchema.parse(JSON.parse(text));
  } catch {
    throw new Error('arguments: expected share JSON on stdin');
  }
  const { apiOrigin, resolveAuthorization } = createReplayAuthorizationResolver(
    options,
    dependencies,
  );
  if (!validateCanonicalArtifact(artifact, apiOrigin))
    throw new Error(
      'arguments: share URL must belong to the configured API origin',
    );
  const authorization = await resolveAuthorization(apiOrigin);
  await (dependencies.revokeArtifact ?? revokeReplayArtifact)({
    artifact,
    apiBaseUrl: apiOrigin,
    authorization,
    timeoutMs: REVOCATION_TIMEOUT_MS,
    fetch: dependencies.fetch ?? globalThis.fetch,
  });
  dependencies.writeStdout('{"revoked":true}\n');
}

export type ReplayShareCommandContext = ShareDependencies & {
  readStdin?: () => Promise<string>;
  writeStderr: (message: string) => unknown;
  setExitCode: (code: number) => void;
};

export function registerReplayShareCommands(
  replay: Command,
  context: ReplayShareCommandContext,
): void {
  const handle = async (
    stage: 'sharing' | 'revocation',
    operation: () => Promise<void>,
  ): Promise<void> => {
    try {
      await operation();
    } catch (error) {
      const argumentFailure =
        error instanceof Error && error.message.startsWith('arguments:');
      context.writeStderr(
        argumentFailure
          ? `${error.message}\n`
          : error instanceof ReplayRevocationUnconfirmedError
          ? 'Replay sharing failed; share revocation could not be confirmed.\n'
          : stage === 'revocation'
          ? 'Replay revocation failed; revocation could not be confirmed.\n'
          : 'Replay sharing failed.\n',
      );
      context.setExitCode(argumentFailure ? 2 : 1);
    }
  };
  const credentials = (command: Command): Command =>
    command
      .option('--skill-protocol <version>', 'skill protocol version')
      .option(
        '--credential-store <system|secure-file>',
        'credential storage backend',
      )
      .option(
        '--credential-file <absolute-path>',
        'secure credential file (secure-file only)',
      );
  credentials(
    replay
      .command('share')
      .description(
        'Create a validated replay share without updating a development platform',
      ),
  )
    .option('--check', 'check the skill protocol without operational work')
    .option('--recording-id <uuid>', 'recording identifier')
    .option('--expires-in-seconds <seconds>', expiryHelp)
    .option(
      '--json',
      'return recordingId, URL, and expiresAt as JSON; the URL grants replay access',
    )
    .action((options: ShareOptions) =>
      handle('sharing', () => runReplayShareCommand(options, context)),
    );
  credentials(
    replay
      .command('revoke')
      .description('Revoke a replay share supplied as JSON on stdin'),
  ).action((options: ShareOptions) =>
    handle('revocation', () => runReplayRevokeCommand(options, context)),
  );
}
