import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vite-plus/test';

import { createGrantApi } from './grant-api';

const packageDirectory = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../..',
);

describe('grant API', () => {
  it('rejects constructor accessors without invoking them', () => {
    let calls = 0;
    const input = { operationTimeoutMs: 100 } as {
      fetch: typeof globalThis.fetch;
      operationTimeoutMs: number;
    };
    Object.defineProperty(input, 'fetch', {
      enumerable: true,
      get() {
        calls += 1;
        return globalThis.fetch;
      },
    });
    expect(() => createGrantApi(input)).toThrow(TypeError);
    expect(calls).toBe(0);
  });

  it('revokes the current grant with one bounded bearer-only DELETE', async () => {
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.method).toBe('DELETE');
      expect(init?.redirect).toBe('manual');
      expect(init?.headers).toEqual({ Authorization: 'Bearer access-secret' });
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return new Response(null, { status: 204 });
    });
    const api = createGrantApi({
      fetch: fetch as unknown as typeof globalThis.fetch,
      operationTimeoutMs: 1_000,
    });

    await expect(
      api.revokeCurrent({
        apiOrigin: 'https://api.rrweb.com',
        accessToken: 'access-secret',
      }),
    ).resolves.toBe('revoked');
    expect(fetch).toHaveBeenCalledWith(
      'https://api.rrweb.com/oauth/grants/current',
      expect.any(Object),
    );
  });

  it('sends the supplied user agent', async () => {
    const fetch = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(null, { status: 204 }),
    );
    await createGrantApi({
      fetch: fetch as unknown as typeof globalThis.fetch,
      operationTimeoutMs: 1_000,
      userAgent: 'rrweb-cli/9.9.9',
    }).revokeCurrent({
      apiOrigin: 'https://api.rrweb.com',
      accessToken: 'access-secret',
    });
    expect(
      new Headers(fetch.mock.calls[0]?.[1]?.headers).get('user-agent'),
    ).toBe('rrweb-cli/9.9.9');
  });

  it.each([301, 400, 401, 404, 500])(
    'treats HTTP %i as indeterminate and bounds response cleanup',
    async (status) => {
      let cancelled = false;
      const body = new ReadableStream({
        cancel() {
          cancelled = true;
        },
      });
      const api = createGrantApi({
        fetch: async () => new Response(body, { status }),
        operationTimeoutMs: 1_000,
      });
      await expect(
        api.revokeCurrent({
          apiOrigin: 'https://api.rrweb.com',
          accessToken: 'access-secret',
        }),
      ).resolves.toBe('indeterminate');
      expect(cancelled).toBe(true);
    },
  );

  it('treats network and timeout failures as indeterminate without leaking messages', async () => {
    const secret = 'access-secret';
    const network = createGrantApi({
      fetch: async () => {
        throw new Error(`network ${secret}`);
      },
      operationTimeoutMs: 10,
    });
    await expect(
      network.revokeCurrent({
        apiOrigin: 'https://api.rrweb.com',
        accessToken: secret,
      }),
    ).resolves.toBe('indeterminate');

    const timeout = createGrantApi({
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason),
          );
        }),
      operationTimeoutMs: 1,
    });
    await expect(
      timeout.revokeCurrent({
        apiOrigin: 'https://api.rrweb.com',
        accessToken: secret,
      }),
    ).resolves.toBe('indeterminate');
  });

  it('enforces its timeout even when the injected transport ignores abort', async () => {
    const api = createGrantApi({
      fetch: (() => new Promise<Response>(() => undefined)) as typeof fetch,
      operationTimeoutMs: 1,
    });
    const result = api.revokeCurrent({
      apiOrigin: 'https://api.rrweb.com',
      accessToken: 'access-secret',
    });
    await expect(
      Promise.race([
        result,
        new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 25)),
      ]),
    ).resolves.toBe('indeterminate');
  });

  it('keeps Node alive for required request and response-cleanup timers', () => {
    const isolatedPackage = mkdtempSync(join(tmpdir(), 'rrweb-grant-api-'));
    try {
      for (const relativePath of [
        'package.json',
        'tsconfig.json',
        'vite.config.ts',
      ]) {
        cpSync(
          join(packageDirectory, relativePath),
          join(isolatedPackage, relativePath),
        );
      }
      cpSync(join(packageDirectory, 'src'), join(isolatedPackage, 'src'), {
        recursive: true,
      });
      symlinkSync(
        realpathSync(join(packageDirectory, 'node_modules')),
        join(isolatedPackage, 'node_modules'),
        'dir',
      );
      const build = spawnSync('bun', ['run', 'build'], {
        cwd: isolatedPackage,
        encoding: 'utf8',
      });
      expect(build.status, `${build.stdout}\n${build.stderr}`).toBe(0);

      const script = String.raw`
      import { createGrantApi } from './dist/auth/index.js';
      const input = { apiOrigin: 'https://api.rrweb.com', accessToken: 'secret' };
      const ignoredAbort = createGrantApi({
        operationTimeoutMs: 10,
        fetch: () => new Promise(() => undefined),
      });
      console.log(await ignoredAbort.revokeCurrent(input));
      const hangingCleanup = createGrantApi({
        operationTimeoutMs: 1000,
        fetch: async () => new Response(new ReadableStream({
          cancel() { return new Promise(() => undefined); },
        }), { status: 500 }),
      });
      console.log(await hangingCleanup.revokeCurrent(input));
    `;
      const node = spawnSync(
        'node',
        ['--input-type=module', '--eval', script],
        {
          cwd: isolatedPackage,
          encoding: 'utf8',
          timeout: 5_000,
        },
      );
      expect(node.status, `${node.stdout}\n${node.stderr}`).toBe(0);
      expect(node.stdout).toBe('indeterminate\nindeterminate\n');
      expect(node.stderr).toBe('');
    } finally {
      rmSync(isolatedPackage, { force: true, recursive: true });
    }
  });

  it('rejects malformed origins before fetch and never places the token in the URL', async () => {
    const fetch = vi.fn();
    const api = createGrantApi({ fetch, operationTimeoutMs: 100 });
    await expect(
      api.revokeCurrent({
        apiOrigin: 'https://api.rrweb.com/path',
        accessToken: 'access-secret',
      }),
    ).resolves.toBe('indeterminate');
    expect(fetch).not.toHaveBeenCalled();
  });
});
