import type { Command } from 'commander';

import { consumeTrustedRuntimeDiscoveryFailure } from './internal/runtime-discovery-failure.js';
import { statusOutput, whoamiOutput, writeJson } from './output.js';
import type { AuthCommandContext } from './runtime-config.js';
import { parseStoreSelection, StoreSelectionError } from './store-selection.js';

type StoreOptions = {
  credentialStore?: string;
  credentialFile?: string;
};

export function registerAuthStatusCommand(
  auth: Command,
  context: AuthCommandContext,
): void {
  registerGrantCommand(auth, context, {
    name: 'status',
    description: 'Check the current rrweb OAuth grant',
    toOutput: statusOutput,
  });
}

export function registerAuthWhoamiCommand(
  auth: Command,
  context: AuthCommandContext,
): void {
  registerGrantCommand(auth, context, {
    name: 'whoami',
    description: 'Print the signed-in user and organization IDs',
    toOutput: whoamiOutput,
  });
}

function registerGrantCommand(
  auth: Command,
  context: AuthCommandContext,
  command: {
    readonly name: string;
    readonly description: string;
    readonly toOutput: typeof statusOutput;
  },
): void {
  auth
    .command(command.name)
    .description(command.description)
    .option(
      '--credential-store <system|secure-file>',
      'credential storage backend',
    )
    .option(
      '--credential-file <absolute-path>',
      'secure credential file (secure-file only)',
    )
    .action(async (options: StoreOptions) => {
      let runtime;
      try {
        runtime = await context.createRuntime(parseStoreSelection(options));
      } catch (error) {
        if (error instanceof StoreSelectionError) {
          context.writeStderr(`${error.message}\n`);
          context.setExitCode(2);
        } else if (consumeTrustedRuntimeDiscoveryFailure(error)) {
          writeJson(context.writeStderr, { state: 'indeterminate' });
          context.setExitCode(1);
        } else {
          writeJson(context.writeStderr, { state: 'error' });
          context.setExitCode(1);
        }
        return;
      }

      try {
        const output = command.toOutput(await runtime.status.status());
        writeJson(
          output.stream === 'stdout'
            ? context.writeStdout
            : context.writeStderr,
          output.value,
        );
        context.setExitCode(output.exitCode);
      } catch {
        writeJson(context.writeStderr, { state: 'error' });
        context.setExitCode(1);
      }
    });
}
