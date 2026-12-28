import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, it } from 'vite-plus/test';

const packageDirectory = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../..',
);
const loaderPath = join(
  packageDirectory,
  'src/testing/forbid-import-loader.mjs',
);

function guardedNode(script: string) {
  return spawnSync(
    process.execPath,
    ['--import', loaderPath, '--input-type=module', '--eval', script],
    {
      cwd: packageDirectory,
      encoding: 'utf8',
      timeout: 5_000,
    },
  );
}

function guardedBun(script: string) {
  return spawnSync('bun', ['--preload', loaderPath, '--eval', script], {
    cwd: packageDirectory,
    encoding: 'utf8',
    timeout: 5_000,
  });
}

function guardedBunImport(specifier: string) {
  return guardedBun(`
    const guard = globalThis.__RRWEB_AUTH_IMPORT_GUARD_PLUGIN;
    const fixture = {
      name: 'rrweb-auth-import-fixture',
      setup(builder) {
        builder.onResolve({ filter: /^rrweb-auth-import-fixture$/ }, () => ({
          namespace: 'rrweb-auth-import-fixture',
          path: 'entry',
        }));
        builder.onLoad(
          { filter: /.*/, namespace: 'rrweb-auth-import-fixture' },
          () => ({
            contents: ${JSON.stringify(`import ${JSON.stringify(specifier)}`)},
            loader: 'js',
          }),
        );
      },
    };
    const result = await Bun.build({
      entrypoints: ['rrweb-auth-import-fixture'],
      plugins: [guard, fixture],
      target: 'bun',
      write: false,
    });
    if (!result.success) {
      throw new Error('Forbidden import was rejected');
    }
  `);
}

beforeAll(() => {
  const build = spawnSync('bun', ['run', 'build'], {
    cwd: packageDirectory,
    encoding: 'utf8',
  });

  expect(build.status, [build.stdout, build.stderr].join('\n')).toBe(0);
});

describe('@rrweb/cli/auth import boundary', () => {
  it.each([
    'fs',
    'fs/promises',
    'node:fs',
    'node:fs/promises',
    'stream',
    'stream/consumers',
    'stream/promises',
    'stream/web',
    'node:stream',
    'node:stream/consumers',
    'node:stream/promises',
    'node:stream/web',
  ])('attests that the guard rejects the %s built-in import', (specifier) => {
    const forbiddenImport = guardedNode(
      `await import(${JSON.stringify(specifier)})`,
    );

    expect(forbiddenImport.status).not.toBe(0);
  });

  it.each([
    ['fetch read', 'void globalThis.fetch'],
    ['fetch write', 'globalThis.fetch = () => undefined'],
    ['stdin', 'void process.stdin'],
    ['stdout', 'void process.stdout'],
    ['stderr', 'void process.stderr'],
    ['process.on', "process.on('rrweb-test', () => undefined)"],
    [
      'process.addListener',
      "process.addListener('rrweb-test', () => undefined)",
    ],
  ])('attests that the Node guard rejects %s', (_name, script) => {
    expect(guardedNode(script).status).not.toBe(0);
  });

  it('attests that the Bun guard rejects a source graph importing fs', () => {
    expect(
      guardedBun(
        "await import('./src/dependency-contracts/package-exports.test.ts')",
      ).status,
    ).not.toBe(0);
  });

  it.each(['@napi-rs/keyring', 'open'])(
    'attests that the Bun guard rejects the %s import',
    (specifier) => {
      expect(guardedBunImport(specifier).status).not.toBe(0);
    },
  );

  it('attests that the Bun guard rejects global listener registration', () => {
    expect(
      guardedBun("globalThis.addEventListener('rrweb-test', () => undefined)")
        .status,
    ).not.toBe(0);
  });

  it.each([
    './src/replay/publish.ts',
    './src/replay/github.ts',
    './src/commands/program.ts',
  ])('attests that the guard rejects the private %s layer', (specifier) => {
    expect(
      guardedNode(`await import(${JSON.stringify(specifier)})`).status,
    ).not.toBe(0);
    expect(
      guardedBun(`await import(${JSON.stringify(specifier)})`).status,
    ).not.toBe(0);
  });

  it.each([
    ['http', 'http.Server.listen'],
    ['node:http', 'http.Server.listen'],
    ['net', 'net.Server.listen'],
    ['node:net', 'net.Server.listen'],
  ])(
    'allows Node to import %s but rejects its Server.listen operation',
    (specifier, operation) => {
      const result = guardedNode(`
        const { Server } = await import(${JSON.stringify(specifier)});
        const server = new Server();
        try {
          server.listen(0, '127.0.0.1', () => server.close());
        } finally {
          if (server.listening) server.close();
        }
      `);

      expect(result.error).toBeUndefined();
      expect(result.status).not.toBe(0);
      expect([result.stdout, result.stderr].join('\n')).toContain(
        `Forbidden auth import side effect: ${operation}`,
      );
    },
  );

  it.each([
    ['http', 'http.Server.listen'],
    ['node:http', 'http.Server.listen'],
    ['net', 'net.Server.listen'],
    ['node:net', 'net.Server.listen'],
  ])(
    'allows Bun to import %s but rejects its Server.listen operation',
    (specifier, operation) => {
      const imported = guardedBunImport(specifier);
      expect(
        imported.status,
        [imported.stdout, imported.stderr].join('\n'),
      ).toBe(0);

      const result = guardedBun(`
        const { Server } = await import(${JSON.stringify(specifier)});
        const server = new Server();
        try {
          server.listen(0, '127.0.0.1', () => server.close());
        } finally {
          if (server.listening) server.close();
        }
      `);

      expect(result.error).toBeUndefined();
      expect(result.status).not.toBe(0);
      expect([result.stdout, result.stderr].join('\n')).toContain(
        `Forbidden auth import side effect: ${operation}`,
      );
    },
  );

  it('loads the built auth entry with Node without observable side effects', () => {
    const imported = guardedNode("await import('@rrweb/cli/auth')");

    expect(imported.status, [imported.stdout, imported.stderr].join('\n')).toBe(
      0,
    );
  });

  it('loads the source auth entry with Bun without observable side effects', () => {
    const imported = guardedBun("await import('@rrweb/cli/auth')");

    expect(imported.status, [imported.stdout, imported.stderr].join('\n')).toBe(
      0,
    );
  });
});
