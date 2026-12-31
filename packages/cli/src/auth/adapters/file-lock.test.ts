import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vite-plus/test';

import { createFsSafeCredentialLock } from './file-lock';

const temporaryDirectories: string[] = [];
const childScript = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../testing/file-lock-child.ts',
);

async function temporaryTarget(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'rrweb-file-lock-'));
  temporaryDirectories.push(root);
  return join(root, 'private', 'oauth.lock');
}

function lock(
  targetPath: string,
  input: Partial<{ timeoutMs: number; staleMs: number }> = {},
) {
  return createFsSafeCredentialLock({
    targetPath,
    timeoutMs: input.timeoutMs ?? 1_000,
    staleMs: input.staleMs ?? 30_000,
  });
}

function child(arguments_: string[]) {
  const subprocess = spawn('bun', [childScript, ...arguments_], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  subprocess.stdout.setEncoding('utf8').on('data', (chunk) => {
    stdout += chunk;
  });
  subprocess.stderr.setEncoding('utf8').on('data', (chunk) => {
    stderr += chunk;
  });
  const completion = once(subprocess, 'exit') as Promise<[number]>;
  return {
    completion,
    subprocess,
    stdout: () => stdout,
    stderr: () => stderr,
  };
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error('Timed out waiting for child output');
    }
    await new Promise((resolve_) => setTimeout(resolve_, 10));
  }
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { force: true, recursive: true })),
  );
});

describe('fs-safe credential lock', () => {
  it('validates target and timing configuration', () => {
    expect(() => lock('relative.lock')).toThrowError(
      expect.objectContaining({
        code: 'AUTH_CONFIGURATION_INVALID',
        context: { field: 'targetPath' },
      }),
    );
    expect(() => lock('/tmp/oauth.lock', { timeoutMs: 0 })).toThrowError(
      expect.objectContaining({
        code: 'AUTH_CONFIGURATION_INVALID',
        context: { field: 'timeoutMs' },
      }),
    );
    expect(() => lock('/tmp/oauth.lock', { staleMs: 0 })).toThrowError(
      expect.objectContaining({
        code: 'AUTH_CONFIGURATION_INVALID',
        context: { field: 'staleMs' },
      }),
    );
  });

  it('serializes child processes', async () => {
    const targetPath = await temporaryTarget();
    const releasePath = `${targetPath}.release`;
    const first = child(['hold', targetPath, releasePath]);
    await waitFor(() => first.stdout().includes('attempting\n'));
    await waitFor(() => first.stdout().includes('acquired\n'));
    const second = child(['contend', targetPath, '', '30000', '100']);
    await waitFor(() => second.stdout().includes('attempting\n'));
    await waitFor(() => second.stdout().includes('blocked\n'));
    expect(second.stdout()).not.toContain('acquired\n');

    await writeFile(releasePath, 'release');
    await waitFor(() => second.stdout().includes('acquired\n'));
    const [firstCode] = await first.completion;
    const [secondCode] = await second.completion;
    expect({ firstCode, stderr: first.stderr() }).toEqual({
      firstCode: 0,
      stderr: '',
    });
    expect({ secondCode, stderr: second.stderr() }).toEqual({
      secondCode: 0,
      stderr: '',
    });
  });

  it('runs the callback after acquisition so it rereads current state', async () => {
    const targetPath = await temporaryTarget();
    const dataPath = `${targetPath}.data`;
    const releasePath = `${targetPath}.release`;
    await mkdir(dirname(targetPath), { mode: 0o700 });
    await writeFile(dataPath, 'old');
    const first = child(['hold', targetPath, releasePath]);
    await waitFor(() => first.stdout().includes('attempting\n'));
    await waitFor(() => first.stdout().includes('acquired\n'));
    const reader = child([
      'contended-read',
      targetPath,
      dataPath,
      '30000',
      '100',
    ]);
    await waitFor(() => reader.stdout().includes('attempting\n'));
    await waitFor(() => reader.stdout().includes('blocked\n'));
    expect(reader.stdout()).not.toContain('acquired\n');
    await writeFile(dataPath, 'new');
    await writeFile(releasePath, 'release');

    await waitFor(() => reader.stdout().includes('value:new\n'));
    const [code] = await reader.completion;
    await first.completion;
    expect({ code, stderr: reader.stderr() }).toEqual({ code: 0, stderr: '' });
  });

  it('detects replacement while held and preserves the replacement', async () => {
    const targetPath = await temporaryTarget();
    const replacer = child(['replace', targetPath]);

    await waitFor(() => replacer.stdout().includes('compromised\n'));
    const [code] = await replacer.completion;
    expect({ code, stderr: replacer.stderr() }).toEqual({
      code: 0,
      stderr: '',
    });
    expect(await readFile(targetPath, 'utf8')).toBe('replacement');
  });

  it('preserves a fresh replacement during guarded stale recovery', async () => {
    const targetPath = await temporaryTarget();
    const releasePath = `${targetPath}.release`;
    const staleOwner = child(['hold', targetPath, releasePath, '10']);
    await waitFor(() => staleOwner.stdout().includes('acquired\n'));
    staleOwner.subprocess.kill('SIGKILL');
    await staleOwner.completion;
    await new Promise((resolve_) => setTimeout(resolve_, 30));

    let callbackRan = false;
    const replacer = child(['replace-on-reclaim', targetPath]);
    await waitFor(() => replacer.stdout().includes('armed\n'));

    const acquisition = lock(targetPath, {
      staleMs: 10,
      timeoutMs: 100,
    })
      .runExclusive(async () => {
        callbackRan = true;
      })
      .then(
        (value) => ({ status: 'fulfilled' as const, value }),
        (error: unknown) => ({ status: 'rejected' as const, error }),
      );
    await waitFor(() => replacer.stdout().includes('replaced\n'));
    await replacer.completion;
    await expect(acquisition).resolves.toMatchObject({
      status: 'rejected',
      error: { code: 'AUTH_CREDENTIAL_STORE_UNAVAILABLE' },
    });
    expect(callbackRan).toBe(false);
    expect(await readFile(targetPath, 'utf8')).toBe('fresh replacement');
  });

  it('preserves errors thrown by the protected operation', async () => {
    const targetPath = await temporaryTarget();
    const operationError = new Error('operation failed');

    await expect(
      lock(targetPath).runExclusive(async () => {
        throw operationError;
      }),
    ).rejects.toBe(operationError);
  });

  it('reports compromise when the operation replaces the lock and throws', async () => {
    const targetPath = await temporaryTarget();
    const operationError = new Error('operation failed');

    await expect(
      lock(targetPath).runExclusive(async () => {
        const replacement = `${targetPath}.replacement`;
        await writeFile(replacement, 'replacement');
        await rename(replacement, targetPath);
        throw operationError;
      }),
    ).rejects.toMatchObject({ code: 'AUTH_CREDENTIAL_STORE_UNAVAILABLE' });
    expect(await readFile(targetPath, 'utf8')).toBe('replacement');
  });

  it('reclaims an unchanged stale lock only after proving its owner is dead', async () => {
    const targetPath = await temporaryTarget();
    const releasePath = `${targetPath}.release`;
    const staleOwner = child(['hold', targetPath, releasePath, '10']);
    await waitFor(() => staleOwner.stdout().includes('acquired\n'));
    staleOwner.subprocess.kill('SIGKILL');
    await staleOwner.completion;
    await new Promise((resolve_) => setTimeout(resolve_, 30));

    await expect(
      lock(targetPath, { staleMs: 10 }).runExclusive(async () => 'reclaimed'),
    ).resolves.toBe('reclaimed');
    await expect(access(targetPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not reclaim a stale-by-age lock whose owner is alive', async () => {
    const targetPath = await temporaryTarget();
    const releasePath = `${targetPath}.release`;
    const liveOwner = child(['hold', targetPath, releasePath, '10']);
    await waitFor(() => liveOwner.stdout().includes('acquired\n'));
    await new Promise((resolve_) => setTimeout(resolve_, 30));

    await expect(
      lock(targetPath, { staleMs: 10, timeoutMs: 100 }).runExclusive(
        async () => 'must-not-run',
      ),
    ).rejects.toMatchObject({ code: 'AUTH_CREDENTIAL_STORE_UNAVAILABLE' });
    await expect(access(targetPath)).resolves.toBeUndefined();
    await writeFile(releasePath, 'release');
    await liveOwner.completion;
  });
});
