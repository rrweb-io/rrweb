const { spawnSync } = require('node:child_process');
const {
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} = require('node:fs');
const { join, resolve } = require('node:path');

const preCommit = `#!/bin/sh
if [ -f scripts/format-staged.cjs ] && [ -x ./node_modules/.bin/lint-staged ]; then
  exec ./node_modules/.bin/lint-staged --quiet
fi
`;

if (process.env.CI || process.env.NODE_ENV === 'production') {
  process.exit(0);
}

function git(...args) {
  return spawnSync('git', args, { encoding: 'utf8' });
}

const prefix = git('rev-parse', '--show-prefix');
if (prefix.status !== 0 || prefix.stdout.trim()) {
  process.exit(0);
}

// Remove the checkout-controlled path installed by earlier versions. Leave
// other hook settings alone, including settings outside this repository.
for (const scope of ['--local', '--worktree']) {
  const legacy = git('config', scope, '--get-all', 'core.hooksPath');
  if (
    legacy.status === 0 &&
    legacy.stdout.split(/\r?\n/).includes('.githooks')
  ) {
    const result = git(
      'config',
      scope,
      '--fixed-value',
      '--unset-all',
      'core.hooksPath',
      '.githooks',
    );
    if (result.status !== 0 && result.status !== 5) {
      console.warn(
        'Could not remove the previous .githooks setting.',
        result.error || result.stderr.trim(),
      );
      process.exit(0);
    }
  }
}

const hooksPath = git('config', '--get', 'core.hooksPath');
if (hooksPath.status !== 1) {
  if (hooksPath.status === 0) {
    console.warn(
      'Keeping the configured Git hooks path. See CONTRIBUTING.md to enable the Prettier hook.',
    );
  } else {
    console.warn('Could not read the Git hooks configuration.');
  }
  process.exit(0);
}

const commonDir = git('rev-parse', '--git-common-dir');
if (commonDir.status !== 0) {
  console.warn('Could not find the Git hooks directory.');
  process.exit(0);
}

const hooksDir = resolve(commonDir.stdout.replace(/\r?\n$/, ''), 'hooks');
const hookPath = join(hooksDir, 'pre-commit');
try {
  mkdirSync(hooksDir, { recursive: true });
  if (!lstatSync(hooksDir).isDirectory()) {
    throw new Error('Expected a real directory for Git hooks.');
  }
  const existing = lstatSync(hookPath, { throwIfNoEntry: false });
  if (!existing) {
    writeFileSync(hookPath, preCommit, { flag: 'wx', mode: 0o755 });
  } else if (
    !existing.isFile() ||
    readFileSync(hookPath, 'utf8') !== preCommit
  ) {
    console.warn(
      'Keeping your existing pre-commit hook. See CONTRIBUTING.md to add formatting.',
    );
  }
} catch (error) {
  console.warn('Could not set up the Prettier Git hook.', error.message);
}
