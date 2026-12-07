const { spawnSync } = require('node:child_process');
const {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} = require('node:fs');
const { join, resolve } = require('node:path');

const preCommit = `#!/bin/sh
git diff --cached --quiet --no-renames --diff-filter=AM -- '*.ts' '*.md' && exit 0
if [ ! -f .editorconfig ] || [ ! -f .prettierignore ] ||
  [ ! -x ./node_modules/.bin/git-format-staged ] ||
  [ ! -x ./node_modules/.bin/prettier ]; then
  echo 'Pre-commit formatting is not set up. Run yarn install.' >&2
  exit 1
fi
if ! command -v node >/dev/null 2>&1; then
  echo 'Pre-commit formatting requires Node.js on PATH.' >&2
  exit 1
fi
if ! python3 -c 'import sys; sys.exit(sys.version_info < (3, 8))' >/dev/null 2>&1; then
  echo 'Pre-commit formatting requires Python 3.8 or newer.' >&2
  exit 1
fi
git_config_count=\${GIT_CONFIG_COUNT:-0}
case $git_config_count in *[!0-9]*|0?*) echo 'Invalid GIT_CONFIG_COUNT.' >&2; exit 1 ;; esac
eval "export GIT_CONFIG_KEY_$git_config_count=core.quotePath"
eval "export GIT_CONFIG_VALUE_$git_config_count=false"
export GIT_CONFIG_COUNT=$((git_config_count + 1))
exec ./node_modules/.bin/git-format-staged --no-update-working-tree --formatter './node_modules/.bin/prettier --config /dev/null --no-plugin-search --trailing-comma all --ignore-path .prettierignore --stdin-filepath ./{}' '*.ts' '*.md'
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
  if (!existsSync(hookPath)) {
    writeFileSync(hookPath, preCommit, { flag: 'wx', mode: 0o755 });
  } else if (readFileSync(hookPath, 'utf8') !== preCommit) {
    console.warn(
      'Keeping your existing pre-commit hook. See CONTRIBUTING.md to add formatting.',
    );
  }
} catch (error) {
  console.warn('Could not set up the Prettier Git hook.', error.message);
}
