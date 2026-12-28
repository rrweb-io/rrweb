import {
  expiryHelp,
  parseExpiry,
  requireProtocol,
  requireRecordingId,
} from './replay-options.js';
import {
  createReplayAuthorizationResolver,
  type ReplayCredentialDependencies,
} from './replay-authorization.js';
import { validateReplayCaption } from '../replay/pr-body.js';
import type { Command } from 'commander';

import { type ReplayArtifact } from '../replay/api-contracts.js';

import {
  ReplayRevocationUnconfirmedError,
  publishReplayArtifact,
  type PublishReplayArtifactDependencies,
  type PublishReplayArtifactInput,
} from '../replay/publish.js';
import {
  PullRequestReplayCleanupError,
  PullRequestReplayOperationCleanupError,
  PullRequestReplayUpdateUnconfirmedError,
} from '../replay/github.js';
import { type TrustedCliOAuthConfig } from '../config/rrweb.js';
import type { CliRuntimeFactory } from './runtime-config.js';

const DEFAULT_TIMEOUT_MS = 30_000;
export const REPLAY_PUBLISH_PROTOCOL_READY =
  'rrweb replay publish protocol 1 ready\n';

export type ReplayPublishCommandOptions = Readonly<{
  check?: boolean;
  skillProtocol?: string;
  recordingId?: string;
  caption?: string;
  pr?: string;
  expiresInSeconds?: string;
  publicRepositoryApproved?: boolean;
  credentialStore?: string;
  credentialFile?: string;
}>;

export type ReplayPublishCommandDependencies = ReplayCredentialDependencies &
  Readonly<{
    onShareCreated?: (artifact: ReplayArtifact) => void | Promise<void>;
    publish?: (
      input: PublishReplayArtifactInput,
      dependencies: PublishReplayArtifactDependencies,
    ) => Promise<void>;
    writeStdout: (message: string) => unknown;
  }>;

export async function runReplayPublishCommand(
  options: ReplayPublishCommandOptions,
  dependencies: ReplayPublishCommandDependencies,
): Promise<void> {
  requireProtocol(options.skillProtocol);
  if (options.check === true) {
    dependencies.writeStdout(REPLAY_PUBLISH_PROTOCOL_READY);
    return;
  }

  validateReplayCaption(options.caption);
  const recordingId = requireRecordingId(options.recordingId);
  const expiresInSeconds = parseExpiry(
    options.expiresInSeconds,
    dependencies.env,
  );
  const { apiOrigin, resolveAuthorization } = createReplayAuthorizationResolver(
    options,
    dependencies,
  );

  await (dependencies.publish ?? publishReplayArtifact)(
    {
      recordingId,
      ...(options.caption === undefined ? {} : { caption: options.caption }),
      ...(options.pr === undefined ? {} : { pr: options.pr }),
      publicRepositoryApproved: options.publicRepositoryApproved === true,
      apiBaseUrl: apiOrigin,
      expiresInSeconds,
      timeoutMs: DEFAULT_TIMEOUT_MS,
    },
    {
      resolveAuthorization,
      ...(dependencies.onShareCreated === undefined
        ? {}
        : { onShareCreated: dependencies.onShareCreated }),
    },
  );
  dependencies.writeStdout('Replay published to pull request.\n');
}

export type ReplayCommandContext = Readonly<{
  configuration?: TrustedCliOAuthConfig;
  createRuntime: CliRuntimeFactory;
  onShareCreated?: ReplayPublishCommandDependencies['onShareCreated'];
  publish?: ReplayPublishCommandDependencies['publish'];
  writeStdout: (message: string) => unknown;
  writeStderr: (message: string) => unknown;
  setExitCode: (exitCode: number) => void;
}>;

export function registerReplayPublishCommand(
  replay: Command,
  context: ReplayCommandContext,
): void {
  replay
    .command('publish')
    .description('Publish a replay to a pull request')
    .option('--check', 'check the skill protocol without operational work')
    .option('--skill-protocol <version>', 'skill protocol version')
    .option('--recording-id <uuid>', 'recording identifier')
    .option(
      '--caption <text>',
      'verified flow and visible result (1-500 characters)',
    )
    .option('--pr <number-or-url>', 'pull request selector')
    .option('--expires-in-seconds <seconds>', expiryHelp)
    .option(
      '--public-repository-approved',
      'approve publishing to a public repository',
    )
    .option(
      '--credential-store <system|secure-file>',
      'credential storage backend',
    )
    .option(
      '--credential-file <absolute-path>',
      'secure credential file (secure-file only)',
    )
    .action(async (options: ReplayPublishCommandOptions) => {
      try {
        await runReplayPublishCommand(options, {
          ...(context.configuration === undefined
            ? {}
            : { configuration: context.configuration }),
          createRuntime: context.createRuntime,
          ...(context.onShareCreated === undefined
            ? {}
            : { onShareCreated: context.onShareCreated }),
          ...(context.publish === undefined
            ? {}
            : { publish: context.publish }),
          writeStdout: context.writeStdout,
        });
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('arguments:')) {
          context.writeStderr(`${error.message}\n`);
          context.setExitCode(2);
          return;
        }
        if (error instanceof ReplayRevocationUnconfirmedError) {
          context.writeStderr(
            error.temporaryPullRequestBodyCleanupUnconfirmed
              ? 'Replay publication failed; share revocation and temporary PR-body cleanup could not be confirmed.\n'
              : 'Replay publication failed; share revocation could not be confirmed.\n',
          );
          context.setExitCode(1);
          return;
        }
        if (error instanceof PullRequestReplayUpdateUnconfirmedError) {
          context.writeStderr(
            'Replay publication could not be confirmed, so its share was kept. Check the PR description, and revoke the share if the link is missing.\n',
          );
          context.setExitCode(1);
          return;
        }
        if (error instanceof PullRequestReplayOperationCleanupError) {
          context.writeStderr(
            'Replay publication failed and its share was revoked, but temporary PR-body cleanup could not be confirmed.\n',
          );
          context.setExitCode(1);
          return;
        }
        if (error instanceof PullRequestReplayCleanupError) {
          context.writeStderr(
            'Replay published, but temporary PR-body cleanup could not be confirmed.\n',
          );
          context.setExitCode(1);
          return;
        }
        context.writeStderr('Replay publication failed.\n');
        context.setExitCode(1);
      }
    });
}
