import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vite-plus/test';

const packageDirectory = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../..',
);
const packageJson: unknown = JSON.parse(
  readFileSync(join(packageDirectory, 'package.json'), 'utf8'),
);
const workspaceDirectory = resolve(packageDirectory, '../..');
const temporaryDirectories: string[] = [];
function installedDependency(relativePath: string): string {
  const localPath = join(packageDirectory, 'node_modules', relativePath);
  return realpathSync(
    existsSync(localPath)
      ? localPath
      : join(workspaceDirectory, 'node_modules', relativePath),
  );
}

const typescriptExecutable = installedDependency('.bin/tsc');

function makeTemporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'rrweb-cli-contract-'));
  temporaryDirectories.push(directory);
  return directory;
}

function makeIsolatedPackageDirectory(): string {
  const directory = join(makeTemporaryDirectory(), 'package');
  mkdirSync(directory);

  for (const relativePath of [
    'package.json',
    'README.md',
    'LICENSE',
    'VERIFICATION.md',
    'tsconfig.json',
    'vite.config.ts',
  ]) {
    cpSync(join(packageDirectory, relativePath), join(directory, relativePath));
  }
  cpSync(join(packageDirectory, 'src'), join(directory, 'src'), {
    recursive: true,
  });
  symlinkSync(
    realpathSync(join(workspaceDirectory, 'node_modules')),
    join(dirname(directory), 'node_modules'),
    'dir',
  );

  const localDependencies = join(packageDirectory, 'node_modules');
  if (existsSync(localDependencies)) {
    symlinkSync(
      realpathSync(localDependencies),
      join(directory, 'node_modules'),
      'dir',
    );
  }

  return directory;
}

function writeNodeNextConsumer(
  consumerDirectory: string,
  installedPackageDirectory: string,
): void {
  mkdirSync(join(consumerDirectory, 'node_modules/@rrweb'), {
    recursive: true,
  });
  symlinkSync(
    installedPackageDirectory,
    join(consumerDirectory, 'node_modules/@rrweb/cli'),
    'dir',
  );
  mkdirSync(join(consumerDirectory, 'node_modules/@types'), {
    recursive: true,
  });
  symlinkSync(
    installedDependency('@types/node'),
    join(consumerDirectory, 'node_modules/@types/node'),
    'dir',
  );
  writeFileSync(
    join(consumerDirectory, 'index.ts'),
    [
      "import { createProgram, runCliFromProcess } from '@rrweb/cli';",
      "import '@rrweb/cli/auth';",
      "import { createKeyringCredentialStore, keyringAccountKey } from '@rrweb/cli/auth/keyring';",
      "import { createSecureFileCredentialStore } from '@rrweb/cli/auth/secure-file';",
      "import { createFsSafeCredentialLock } from '@rrweb/cli/auth/file-lock';",
      '',
      'void createProgram;',
      'void runCliFromProcess;',
      'void createKeyringCredentialStore;',
      'void keyringAccountKey;',
      'void createSecureFileCredentialStore;',
      'void createFsSafeCredentialLock;',
      '',
    ].join('\n'),
  );
  writeFileSync(
    join(consumerDirectory, 'package.json'),
    `${JSON.stringify({ private: true, type: 'module' }, undefined, 2)}\n`,
  );
  writeFileSync(
    join(consumerDirectory, 'tsconfig.json'),
    `${JSON.stringify(
      {
        compilerOptions: {
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          noEmit: true,
          strict: true,
          target: 'ES2022',
          types: ['node'],
        },
        files: ['index.ts'],
      },
      undefined,
      2,
    )}\n`,
  );
}

function run(
  command: string,
  arguments_: string[],
  workingDirectory: string,
): { stderr: string; stdout: string } {
  const result = spawnSync(command, arguments_, {
    cwd: workingDirectory,
    encoding: 'utf8',
  });

  expect(
    result.status,
    [
      `Command failed: ${command} ${arguments_.join(' ')}`,
      result.stdout,
      result.stderr,
    ].join('\n'),
  ).toBe(0);

  return {
    stderr: result.stderr,
    stdout: result.stdout,
  };
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

describe('package exports', () => {
  it('packs Node entry points and keeps source entry points usable by Bun and TypeScript', () => {
    const isolatedPackageDirectory = makeIsolatedPackageDirectory();
    expect(existsSync(join(isolatedPackageDirectory, 'dist'))).toBe(false);
    run('npm', ['run', 'build'], isolatedPackageDirectory);

    const expectedBuildFiles = [
      'dist/index.js',
      'dist/index.d.ts',
      'dist/bin/rrweb.js',
      'dist/bin/rrweb.d.ts',
      'dist/auth/index.js',
      'dist/auth/index.d.ts',
      'dist/auth/adapters/keyring.js',
      'dist/auth/adapters/keyring.d.ts',
      'dist/auth/adapters/secure-file.js',
      'dist/auth/adapters/secure-file.d.ts',
      'dist/auth/adapters/file-lock.js',
      'dist/auth/adapters/file-lock.d.ts',
    ];

    for (const relativePath of expectedBuildFiles) {
      expect(
        existsSync(join(isolatedPackageDirectory, relativePath)),
        relativePath,
      ).toBe(true);
    }

    const rootDeclarations = readFileSync(
      join(isolatedPackageDirectory, 'dist/index.d.ts'),
      'utf8',
    );
    expect(rootDeclarations).not.toContain('RrwebCliRuntimeInternals');
    expect(rootDeclarations).not.toContain('createGrantApi');

    expect(packageJson).toMatchObject({
      name: '@rrweb/cli',
      license: 'MIT',
      publishConfig: {
        access: 'public',
        registry: 'https://registry.npmjs.org',
      },
      type: 'module',
      sideEffects: false,
      files: ['dist', 'src', 'README.md', 'VERIFICATION.md'],
      bin: {
        rrweb: './dist/bin/rrweb.js',
      },
      engines: {
        node: '>=22',
      },
      dependencies: {
        commander: '^14.0.3',
      },
    });
    expect(packageJson).not.toHaveProperty('private');
    expect(packageJson).toHaveProperty('exports', {
      '.': {
        types: './src/index.ts',
        bun: './src/index.ts',
        import: './dist/index.js',
      },
      './verification': {
        types: './src/verification.ts',
        bun: './src/verification.ts',
        default: './dist/verification.js',
      },
      './auth': {
        types: './src/auth/index.ts',
        bun: './src/auth/index.ts',
        import: './dist/auth/index.js',
      },
      './auth/keyring': {
        types: './src/auth/adapters/keyring.ts',
        bun: './src/auth/adapters/keyring.ts',
        import: './dist/auth/adapters/keyring.js',
      },
      './auth/secure-file': {
        types: './src/auth/adapters/secure-file.ts',
        bun: './src/auth/adapters/secure-file.ts',
        import: './dist/auth/adapters/secure-file.js',
      },
      './auth/file-lock': {
        types: './src/auth/adapters/file-lock.ts',
        bun: './src/auth/adapters/file-lock.ts',
        import: './dist/auth/adapters/file-lock.js',
      },
      './package.json': './package.json',
    });

    run(
      typescriptExecutable,
      [
        '--noEmit',
        '--module',
        'NodeNext',
        '--moduleResolution',
        'NodeNext',
        '--target',
        'ES2022',
        '--types',
        'node',
        join(isolatedPackageDirectory, 'dist/index.d.ts'),
        join(isolatedPackageDirectory, 'dist/auth/index.d.ts'),
      ],
      isolatedPackageDirectory,
    );
    run(
      typescriptExecutable,
      [
        '--noEmit',
        '--module',
        'NodeNext',
        '--moduleResolution',
        'NodeNext',
        '--target',
        'ES2022',
        '--types',
        'node',
        join(isolatedPackageDirectory, 'src/bin/rrweb.ts'),
      ],
      isolatedPackageDirectory,
    );

    const temporaryDirectory = makeTemporaryDirectory();
    const packedArchiveName = run(
      'npm',
      ['pack', '--ignore-scripts', '--pack-destination', temporaryDirectory],
      isolatedPackageDirectory,
    ).stdout.trim();
    const archivePath = join(temporaryDirectory, packedArchiveName);

    const archiveEntries = run(
      'tar',
      ['-tzf', archivePath],
      isolatedPackageDirectory,
    )
      .stdout.trim()
      .split('\n');

    expect(archiveEntries).toEqual(
      expect.arrayContaining([
        'package/LICENSE',
        'package/README.md',
        'package/VERIFICATION.md',
        'package/package.json',
        'package/dist/index.js',
        'package/dist/index.d.ts',
        'package/dist/auth/index.js',
        'package/dist/auth/index.d.ts',
        'package/dist/auth/adapters/keyring.js',
        'package/dist/auth/adapters/keyring.d.ts',
        'package/dist/auth/adapters/secure-file.js',
        'package/dist/auth/adapters/secure-file.d.ts',
        'package/dist/auth/adapters/file-lock.js',
        'package/dist/auth/adapters/file-lock.d.ts',
        'package/dist/bin/rrweb.js',
        'package/dist/bin/rrweb.d.ts',
        'package/src/index.ts',
        'package/src/verification.ts',
        'package/dist/verification.js',
        'package/dist/verification.d.ts',
        'package/src/auth/index.ts',
        'package/src/auth/adapters/keyring.ts',
        'package/src/auth/adapters/secure-file.ts',
        'package/src/auth/adapters/file-lock.ts',
        'package/src/auth/testing.ts',
        'package/src/commands/replay-publish.ts',
        'package/src/replay/api-contracts.ts',
        'package/src/replay/publish.ts',
      ]),
    );

    expect(
      archiveEntries.filter(
        (entry) =>
          entry.endsWith('.test.ts') ||
          entry.startsWith('package/src/dependency-contracts/') ||
          entry.startsWith('package/src/testing/'),
      ),
    ).toEqual([]);

    const consumerDirectory = join(temporaryDirectory, 'consumer');
    const installedPackageDirectory = join(
      consumerDirectory,
      'node_modules/@rrweb/cli',
    );
    mkdirSync(installedPackageDirectory, { recursive: true });
    run(
      'tar',
      [
        '-xzf',
        archivePath,
        '--strip-components=1',
        '-C',
        installedPackageDirectory,
      ],
      isolatedPackageDirectory,
    );

    const commanderLink = join(consumerDirectory, 'node_modules/commander');
    mkdirSync(dirname(commanderLink), { recursive: true });
    symlinkSync(installedDependency('commander'), commanderLink, 'dir');
    const fsSafeLink = join(
      consumerDirectory,
      'node_modules/@openclaw/fs-safe',
    );
    mkdirSync(dirname(fsSafeLink), { recursive: true });
    symlinkSync(installedDependency('@openclaw/fs-safe'), fsSafeLink, 'dir');
    const zodLink = join(consumerDirectory, 'node_modules/zod');
    symlinkSync(installedDependency('zod'), zodLink, 'dir');

    const nodeImport = run(
      'node',
      [
        '--input-type=module',
        '--eval',
        [
          "await import('@rrweb/cli');",
          "const verification = await import('@rrweb/cli/verification');",
          "for (const name of ['captureTest', 'verifyCapture', 'verifyReplay']) {",
          "  if (typeof verification[name] !== 'function') throw new Error(name);",
          '}',
          "for (const name of ['eventsResponseSchema', 'captureReceiptSchema', 'verificationExpectationsSchema', 'replayShareCreationResponseSchema']) {",
          '  if (verification[name].safeParse(null).success) throw new Error(name);',
          '}',
          "await import('@rrweb/cli/auth');",
          "const { createKeyringCredentialStore, keyringAccountKey } = await import('@rrweb/cli/auth/keyring');",
          "const { createSecureFileCredentialStore } = await import('@rrweb/cli/auth/secure-file');",
          "const { createFsSafeCredentialLock } = await import('@rrweb/cli/auth/file-lock');",
          'const account = keyringAccountKey({',
          "  issuer: new URL('https://clerk.example.test/'),",
          "  clientId: 'client_123',",
          '});',
          "if (account !== 'oauth:aBORqdhSLfziLRhXO-ZArCflUur9JOsEBsFf3iwCfmY') {",
          "  throw new Error('Packed keyring account helper returned the wrong key');",
          '}',
          'const result = await createKeyringCredentialStore({',
          "  issuer: new URL('https://clerk.example.test/'),",
          "  clientId: 'client_123',",
          '  operationTimeoutMs: 100,',
          '}).read();',
          'if (',
          "  result.status !== 'unavailable' ||",
          "  result.error.code !== 'AUTH_CREDENTIAL_STORE_UNAVAILABLE' ||",
          "  result.error.message !== 'The credential store is unavailable.'",
          ') {',
          "  throw new Error('Missing native keyring was not safely normalized');",
          '}',
          "const { mkdtemp, rm } = await import('node:fs/promises');",
          "const { join } = await import('node:path');",
          "const { tmpdir } = await import('node:os');",
          "const root = await mkdtemp(join(tmpdir(), 'rrweb-packed-storage-'));",
          "const filePath = join(root, 'private', 'oauth.json');",
          "const lockPath = join(root, 'private', 'oauth.lock');",
          'const secureStore = createSecureFileCredentialStore({ filePath, operationTimeoutMs: 1000 });',
          "if ((await secureStore.read()).status !== 'absent') throw new Error('Secure store missing state failed');",
          'const lock = createFsSafeCredentialLock({ targetPath: lockPath, timeoutMs: 1000, staleMs: 30000 });',
          "if ((await lock.runExclusive(async () => 'locked')) !== 'locked') throw new Error('Packed lock failed');",
          'await rm(root, { recursive: true, force: true });',
        ].join('\n'),
      ],
      consumerDirectory,
    );
    expect(nodeImport.stderr).toBe('');

    const installedBinary = join(
      installedPackageDirectory,
      'dist/bin/rrweb.js',
    );
    expect(statSync(installedBinary).mode & 0o111).not.toBe(0);
    const version = run(
      installedBinary,
      ['--version'],
      consumerDirectory,
    ).stdout.trim();
    expect(packageJson).toHaveProperty('version', version);
    const help = run(installedBinary, ['--help'], consumerDirectory);
    expect(help.stderr).toBe('');
    expect(help.stdout).toContain('Usage: rrweb [options]');
    expect(help.stdout).toContain('-h, --help');

    const protocolCheck = run(
      installedBinary,
      ['replay', 'publish', '--check', '--skill-protocol', '1'],
      consumerDirectory,
    );
    expect(protocolCheck.stderr).toBe('');
    expect(protocolCheck.stdout).toBe(
      'rrweb replay publish protocol 1 ready\n',
    );

    const nodeNextConsumerDirectory = join(
      temporaryDirectory,
      'node-next-consumer',
    );
    mkdirSync(nodeNextConsumerDirectory);
    writeNodeNextConsumer(nodeNextConsumerDirectory, installedPackageDirectory);
    run(
      typescriptExecutable,
      ['--project', join(nodeNextConsumerDirectory, 'tsconfig.json')],
      nodeNextConsumerDirectory,
    );

    rmSync(join(isolatedPackageDirectory, 'dist'), { recursive: true });
    const bunImport = run(
      'bun',
      [
        '--eval',
        "await import('@rrweb/cli'); await import('@rrweb/cli/auth'); await import('@rrweb/cli/auth/keyring'); await import('@rrweb/cli/auth/secure-file'); await import('@rrweb/cli/auth/file-lock');",
      ],
      isolatedPackageDirectory,
    );
    expect(bunImport.stderr).toBe('');
  }, 60_000);
});
