import type { Command } from 'commander';

import { AuthError } from '../auth/index.js';
import { redactAuthorizationUrl, writeJson } from './output.js';
import type { AuthCommandContext } from './runtime-config.js';
import { consumeTrustedRuntimeDiscoveryFailure } from './internal/runtime-discovery-failure.js';
import { parseStoreSelection, StoreSelectionError } from './store-selection.js';

type StoreOptions = {
  device?: boolean;
  credentialStore?: string;
  credentialFile?: string;
};

function addStoreOptions(command: Command): Command {
  return command
    .option(
      '--credential-store <system|secure-file>',
      'credential storage backend',
    )
    .option(
      '--credential-file <absolute-path>',
      'secure credential file (secure-file only)',
    );
}

export function registerAuthLoginCommand(
  auth: Command,
  context: AuthCommandContext,
): void {
  addStoreOptions(
    auth
      .command('login')
      .description('Authorize the rrweb CLI')
      .option('--device', 'authorize from another browser using a device code'),
  ).action(async (options: StoreOptions) => {
    let runtime;
    try {
      runtime = await context.createRuntime(parseStoreSelection(options));
    } catch (error) {
      if (error instanceof StoreSelectionError) {
        context.writeStderr(`${error.message}\n`);
        context.setExitCode(2);
      } else {
        consumeTrustedRuntimeDiscoveryFailure(error);
        writeJson(context.writeStderr, { state: 'error' });
        context.setExitCode(1);
      }
      return;
    }

    try {
      if (options.device) {
        await runtime.login.login({
          mode: 'device',
          timeoutMs: runtime.deviceLoginTimeoutMs ?? 10 * 60_000,
          onVerification: async ({ verificationUri, userCode }) => {
            // These are the public verification instructions, not the private device code.
            context.writeStdout(
              `Authorize rrweb: ${verificationUri}\nEnter code: ${userCode}\nWaiting for approval…\n`,
            );
          },
        });
      } else {
        await runtime.login.login({
          timeoutMs: runtime.loginTimeoutMs ?? 5 * 60_000,
          onAuthorizationUrl: async (url) => {
            const authorizationUrl = redactAuthorizationUrl(
              url,
              runtime.redactor,
            );
            context.writeStdout(
              `Authorize rrweb: ${authorizationUrl.displayUrl}\n`,
            );
            try {
              await context.openBrowser(authorizationUrl.browserUrl);
            } catch {
              context.writeStderr(
                'The browser could not be opened; continue with the URL above.\n',
              );
            }
          },
        });
      }
      context.writeStdout('Signed in to rrweb Cloud.\n');
    } catch (error) {
      if (error instanceof AuthError && error.code === 'AUTH_LOGIN_TIMED_OUT') {
        context.writeStderr(
          'Sign-in was not approved in time. Run the command again for a new code.\n',
        );
        writeJson(context.writeStderr, { state: 'timedOut' });
        context.setExitCode(1);
        return;
      }
      writeJson(context.writeStderr, { state: 'error' });
      context.setExitCode(1);
    }
  });
}
