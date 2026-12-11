import type { Command } from 'commander';

import { logoutOutput, writeJson } from './output.js';
import { consumeTrustedRuntimeDiscoveryFailure } from './internal/runtime-discovery-failure.js';
import type { AuthCommandContext } from './runtime-config.js';
import { parseStoreSelection, StoreSelectionError } from './store-selection.js';

type StoreOptions = {
  credentialStore?: string;
  credentialFile?: string;
};

export function registerAuthLogoutCommand(
  auth: Command,
  context: AuthCommandContext,
): void {
  auth
    .command('logout')
    .description('Revoke the current rrweb OAuth grant')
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
        const output = logoutOutput(await runtime.logout.logout());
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
