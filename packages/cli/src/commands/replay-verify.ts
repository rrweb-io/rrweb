import { open } from 'node:fs/promises';
import type { Command } from 'commander';
import { replayShareCreationResponseSchema } from '../replay/api-contracts.js';
import {
  captureReceiptSchema,
  browserVerificationSettingsSchema,
  verificationExpectationsSchema,
} from '../replay/verification-contracts.js';
import { verifyReplay } from '../replay/verification.js';
import { readShareFromStdin } from './replay-share.js';

async function readJson(path: string): Promise<unknown> {
  const handle = await open(path, 'r');
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size > 64 * 1024) throw new Error();
    const text = await handle.readFile('utf8');
    if (Buffer.byteLength(text) > 64 * 1024) throw new Error();
    return JSON.parse(text) as unknown;
  } finally {
    await handle.close();
  }
}
type VerifyOptions = {
  expect?: string;
  captureReceipt?: string;
  browser?: boolean;
  maxDurationSeconds?: string;
};
type VerifyContext = {
  writeStdout: (text: string) => unknown;
  writeStderr: (text: string) => unknown;
  setExitCode: (code: number) => void;
  readStdin?: () => Promise<string>;
  fetch?: typeof globalThis.fetch;
  browserVerifier?: Parameters<typeof verifyReplay>[0]['browserVerifier'];
};
export async function runReplayVerifyCommand(
  options: VerifyOptions,
  context: VerifyContext,
): Promise<void> {
  let input;
  try {
    const text = await (context.readStdin ?? readShareFromStdin)();
    if (Buffer.byteLength(text) > 16_384) throw new Error();
    input = {
      artifact: replayShareCreationResponseSchema.parse(JSON.parse(text)),
      expectations: verificationExpectationsSchema.parse(
        options.expect
          ? await readJson(options.expect)
          : { schemaVersion: 'rrweb.expectations/1' },
      ),
      ...(options.captureReceipt
        ? {
            receipt: captureReceiptSchema.parse(
              await readJson(options.captureReceipt),
            ),
          }
        : {}),
      browser: options.browser ?? false,
      ...browserVerificationSettingsSchema.parse({
        ...(options.maxDurationSeconds === undefined
          ? {}
          : {
              maxDurationSeconds: /^\d+$/.test(options.maxDurationSeconds)
                ? Number(options.maxDurationSeconds)
                : NaN,
            }),
      }),
    };
  } catch {
    context.writeStderr(
      'arguments: expected valid share, expectations, capture receipt and duration limit\n',
    );
    context.setExitCode(2);
    return;
  }
  try {
    const report = await verifyReplay({
      ...input,
      fetch: context.fetch,
      browserVerifier: context.browserVerifier,
    });
    context.writeStdout(`${JSON.stringify(report)}\n`);
    context.setExitCode(report.status === 'passed' ? 0 : 1);
  } catch {
    context.writeStderr('Replay verification could not complete.\n');
    context.setExitCode(1);
  }
}
export function registerReplayVerifyCommand(
  replay: Command,
  context: VerifyContext,
): void {
  replay
    .command('verify')
    .description(
      'Verify existing share JSON on stdin without authentication or mutations',
    )
    .requiredOption('--stdin', 'read protocol-1 share JSON from stdin')
    .option('--expect <path>', 'versioned replay expectations JSON')
    .option('--capture-receipt <path>', 'versioned capture receipt JSON')
    .option(
      '--max-duration-seconds <seconds>',
      'recording duration limit, 1 through 86400; default 3600',
    )
    .option(
      '--browser',
      'run signed-out Chromium playback checks using optional Playwright',
    )
    .action((options: VerifyOptions) =>
      runReplayVerifyCommand(options, context),
    );
}
