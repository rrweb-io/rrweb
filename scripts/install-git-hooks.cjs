const { spawnSync } = require('node:child_process');
const {
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} = require('node:fs');
const { join, resolve } = require('node:path');

const preCommit = `#!/bin/sh
if [ -f .prettierignore ] &&
  [ -x ./node_modules/.bin/git-format-staged ] &&
  [ -x ./node_modules/.bin/prettier ]; then
  git diff --cached --quiet --no-renames --diff-filter=AM -- '*.ts' '*.md' && exit 0
  if ! command -v node >/dev/null 2>&1; then
    echo 'Pre-commit formatting requires Node.js on PATH.' >&2
    exit 1
  fi
  if ! python3 -c 'import sys; sys.exit(sys.version_info < (3, 8))' >/dev/null 2>&1; then
    echo 'Pre-commit formatting requires Python 3.8 or newer.' >&2
    exit 1
  fi
  exec env GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.quotePath GIT_CONFIG_VALUE_0=false ./node_modules/.bin/git-format-staged --no-update-working-tree --formatter './node_modules/.bin/prettier --no-config --no-plugin-search --trailing-comma all --ignore-path .prettierignore --stdin-filepath ./{}' '*.ts' '*.md'
fi
`;

const isCI = process.env.CI && !/^(0|false)$/i.test(process.env.CI);
if (isCI || process.env.NODE_ENV === 'production') {
  process.exit(0);
}
if (process.platform === 'win32') {
  console.warn('Skipping the Prettier Git hook on native Windows. Use WSL.');
  process.exit(0);
}

function git(...args) {
  return spawnSync('git', args, { encoding: 'utf8' });
}

const topLevel = git('rev-parse', '--show-toplevel');
if (
  topLevel.status !== 0 ||
  resolve(topLevel.stdout.trim()) !== resolve(__dirname, '..')
) {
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
  } else if (!existing.isFile() || existingContent !== preCommit) {
    console.warn(
      'Keeping your existing pre-commit hook. See CONTRIBUTING.md to add formatting.',
    );
  }
} catch (error) {
  console.warn('Could not set up the Prettier Git hook.', error.message);
}
