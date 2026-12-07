const { spawnSync } = require('node:child_process');
const {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} = require('node:fs');
const { join, resolve } = require('node:path');

const marker = '# rrweb-prettier-hook';
const previousPreCommit = `#!/bin/sh
if [ -f scripts/format-staged.cjs ] && [ -x ./node_modules/.bin/lint-staged ]; then
  exec ./node_modules/.bin/lint-staged --quiet
fi
`;
const preCommit = `#!/bin/sh
${marker}
if [ -f scripts/install-git-hooks.cjs ] && [ -x ./node_modules/.bin/lint-staged ]; then
  exec ./node_modules/.bin/lint-staged --config package.json --quiet
fi
`;

const isCI = process.env.CI && !/^(0|false)$/i.test(process.env.CI);
if (isCI || process.env.NODE_ENV === 'production') {
  process.exit(0);
}

function git(...args) {
  return spawnSync('git', args, { encoding: 'utf8' });
}

const prefix = git('rev-parse', '--show-prefix');
if (prefix.status !== 0 || prefix.stdout.trim()) {
  process.exit(0);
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
  const existingContent = existing?.isFile()
    ? readFileSync(hookPath, 'utf8')
    : '';
  if (!existing) {
    writeFileSync(hookPath, preCommit, { flag: 'wx', mode: 0o755 });
  } else if (
    existing.isFile() &&
    (existingContent.includes(marker) || existingContent === previousPreCommit)
  ) {
    writeFileSync(hookPath, preCommit);
    chmodSync(hookPath, 0o755);
  } else {
    console.warn(
      'Keeping your existing pre-commit hook. See CONTRIBUTING.md to add formatting.',
    );
  }
} catch (error) {
  console.warn('Could not set up the Prettier Git hook.', error.message);
}
