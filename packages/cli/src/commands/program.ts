import { createRequire } from 'node:module';
import { registerReplayVerifyCommand } from './replay-verify.js';
import { registerReplayShareCommands } from './replay-share.js';
import { registerReplayPublicKeyCommand } from './replay-public-key.js';
import {
  replayShareCreationResponseSchema,
  type ReplayArtifact,
} from '../replay/api-contracts.js';
import { Command } from 'commander';
import { z } from 'zod';

import { registerAuthLoginCommand } from './auth-login.js';
import { registerAuthLogoutCommand } from './auth-logout.js';
import {
  registerAuthStatusCommand,
  registerAuthWhoamiCommand,
} from './auth-status.js';
import { registerReplayPublishCommand } from './replay-publish.js';
import type { BrowserLauncher, CliRuntimeFactory } from './runtime-config.js';

const { version: cliVersion } = z
  .object({ version: z.string().min(1) })
  .parse(createRequire(import.meta.url)('@rrweb/cli/package.json'));

export type CreateProgramOptions = Readonly<{
  createRuntime?: CliRuntimeFactory;
  openBrowser?: BrowserLauncher;
  setExitCode?: (exitCode: number) => void;
  writeOut?: (message: string) => unknown;
  writeErr?: (message: string) => unknown;
  writeReplayShare?: (artifact: ReplayArtifact) => unknown;
}>;

const unavailableRuntime: CliRuntimeFactory = async () => {
  throw new TypeError('CLI runtime is unavailable.');
};

const unavailableBrowser: BrowserLauncher = async () => {
  throw new TypeError('Browser launcher is unavailable.');
};

function overrideCommandExits(command: Command): void {
  command.exitOverride();
  for (const child of command.commands) overrideCommandExits(child);
}

export function createProgram(options: CreateProgramOptions = {}): Command {
  const program = new Command()
    .name('rrweb')
    .description('Command-line tools for rrweb Cloud')
    .version(cliVersion)
    .helpOption('-h, --help', 'display help for command');
  if (options.writeOut !== undefined || options.writeErr !== undefined) {
    program.configureOutput({
      ...(options.writeOut === undefined ? {} : { writeOut: options.writeOut }),
      ...(options.writeErr === undefined ? {} : { writeErr: options.writeErr }),
    });
  }

  const context = Object.freeze({
    createRuntime: options.createRuntime ?? unavailableRuntime,
    openBrowser: options.openBrowser ?? unavailableBrowser,
    writeStdout: (message: string) =>
      program.configureOutput().writeOut?.(message),
    writeStderr: (message: string) =>
      program.configureOutput().writeErr?.(message),
    setExitCode: options.setExitCode ?? (() => undefined),
  });
  const auth = program.command('auth').description('Manage rrweb OAuth access');
  registerAuthLoginCommand(auth, context);
  registerAuthStatusCommand(auth, context);
  registerAuthWhoamiCommand(auth, context);
  registerAuthLogoutCommand(auth, context);
  const replay = program.command('replay').description('Manage rrweb replays');
  registerReplayPublishCommand(replay, context);
  registerReplayVerifyCommand(replay, context);
  registerReplayPublicKeyCommand(replay, context);
  registerReplayShareCommands(replay, {
    ...context,
    writeReplayShare:
      options.writeReplayShare ??
      ((artifact) =>
        context.writeStdout(
          `${JSON.stringify(
            replayShareCreationResponseSchema.parse(artifact),
          )}\n`,
        )),
  });
  overrideCommandExits(program);
  return program;
}
