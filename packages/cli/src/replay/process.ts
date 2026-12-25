import { spawn } from 'node:child_process';

export type ProcessResult = {
  stdout: string;
  stderr: string;
};

export type ProcessRunOptions = Readonly<{
  signal?: AbortSignal;
}>;

export type ProcessDeadline = Readonly<{
  expiresAtMs: number;
  now: () => number;
}>;

export type ProcessRunner = (
  command: string,
  args: readonly string[],
  options?: ProcessRunOptions,
) => Promise<ProcessResult>;

export const runProcess: ProcessRunner = async (command, args, options) =>
  new Promise<ProcessResult>((resolve, reject) => {
    const child = spawn(command, [...args], {
      killSignal: 'SIGKILL',
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(options?.signal === undefined ? {} : { signal: options.signal }),
    });
    let stdout = '';
    let stderr = '';

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.once('error', () => {
      reject(new Error('process: command failed'));
    });
    child.once('close', (code) => {
      if (code !== 0) {
        reject(new Error('process: command failed'));
        return;
      }

      resolve({ stdout, stderr });
    });
  });

const MAX_TIMER_DELAY_MS = 2_147_483_647;

function processFailure(): Error {
  return new Error('process: command failed');
}

export async function runProcessBeforeDeadline(
  runner: ProcessRunner,
  command: string,
  args: readonly string[],
  deadline: ProcessDeadline,
): Promise<ProcessResult> {
  const remaining = deadline.expiresAtMs - deadline.now();
  if (!Number.isFinite(remaining) || remaining <= 0) {
    throw processFailure();
  }

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(processFailure());
    }, Math.min(remaining, MAX_TIMER_DELAY_MS));
  });

  try {
    const result = await Promise.race([
      Promise.resolve().then(() =>
        runner(command, args, { signal: controller.signal }),
      ),
      timeout,
    ]);
    if (deadline.now() >= deadline.expiresAtMs) {
      controller.abort();
      throw processFailure();
    }
    return result;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}
