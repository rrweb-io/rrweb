import { Writable } from 'node:stream';
import { replayShareCreationResponseSchema } from '../replay/api-contracts.js';
import { CommanderError } from 'commander';

import { createSecretRedactor } from '../auth/redaction.js';
import { getRrwebProductionCliOAuthConfig } from '../config/rrweb.js';
import { createProgram } from './program.js';
import {
  createRrwebCliRuntime,
  type BrowserLauncher,
  type CliRuntimeFactory,
} from './runtime-config.js';
import { resolveStoreSelection } from './store-selection.js';

interface CliOutputStream {
  write(message: string): unknown;
}

type EnvPathsModule = {
  readonly default: (name: string) => { readonly data: string };
};

type OpenModule = {
  readonly default: (url: string) => Promise<unknown>;
};

const ENV_PATHS_MODULE_SPECIFIER: string = 'env-paths';
const OPEN_MODULE_SPECIFIER: string = 'open';

export interface RunCliFromProcessOptions {
  argv?: readonly string[];
  createRuntime?: CliRuntimeFactory;
  openBrowser?: BrowserLauncher;
  stderr?: CliOutputStream;
  stdout?: CliOutputStream;
}

const defaultRuntimeFactory: CliRuntimeFactory = async (selection) => {
  const { default: envPaths } = (await import(
    ENV_PATHS_MODULE_SPECIFIER
  )) as EnvPathsModule;
  const paths = envPaths('rrweb');
  const resolved = resolveStoreSelection({
    selection,
    paths: { data: paths.data },
  });
  return createRrwebCliRuntime({
    configuration: getRrwebProductionCliOAuthConfig(),
    storeSelection: resolved.storeSelection,
    stateDirectory: resolved.stateDirectory,
  });
};

const defaultBrowserLauncher: BrowserLauncher = async (url) => {
  const { default: open } = (await import(OPEN_MODULE_SPECIFIER)) as OpenModule;
  return open(url);
};

export async function runCliFromProcess({
  argv = process.argv,
  createRuntime = defaultRuntimeFactory,
  openBrowser = defaultBrowserLauncher,
  stderr = process.stderr,
  stdout = process.stdout,
}: RunCliFromProcessOptions = {}): Promise<number> {
  let commandExitCode = 0;
  const boundaryRedactor = createSecretRedactor();
  const writeRedacted = (stream: CliOutputStream, message: string): void => {
    const redacted = boundaryRedactor.redact(message);
    stream.write(typeof redacted === 'string' ? redacted : '[REDACTED]\n');
  };
  const program = createProgram({
    createRuntime,
    openBrowser,
    // Explicit share output is a public bearer URL, not diagnostic text. Keep
    // credential/share-token redaction enabled for every ordinary output path.
    writeReplayShare: async (artifact) => {
      const text = `${JSON.stringify(
        replayShareCreationResponseSchema.parse(artifact),
      )}\n`;
      if (!(stdout instanceof Writable)) return stdout.write(text);
      // Await the actual write so a broken pipe can trigger share revocation.
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => {
          reject(error);
        };
        stdout.once('error', onError);
        stdout.write(text, (error) => {
          if (error) {
            reject(error);
            return;
          }
          stdout.off('error', onError);
          resolve();
        });
      });
    },
    writeErr(message) {
      writeRedacted(stderr, message);
    },
    writeOut(message) {
      writeRedacted(stdout, message);
    },
    setExitCode(exitCode) {
      commandExitCode = exitCode;
    },
  });
  program.exitOverride();

  try {
    await program.parseAsync([...argv]);
    return commandExitCode;
  } catch (error) {
    if (error instanceof CommanderError) {
      return error.exitCode === 0 ? 0 : 2;
    }

    writeRedacted(stderr, '{"state":"error"}\n');
    return 1;
  }
}
