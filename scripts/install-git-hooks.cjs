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
if [ ! -x ./node_modules/.bin/git-format-staged ]; then
  echo 'Pre-commit formatting is not set up. Run yarn install.' >&2
  exit 1
fi
# git-format-staged cannot read the quoted form Git uses for non-ASCII paths.
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.quotePath GIT_CONFIG_VALUE_0=false
exec ./node_modules/.bin/git-format-staged --no-update-working-tree --formatter './node_modules/.bin/prettier --stdin-filepath ./{}' '*.ts' '*.md'
`;

if (process.env.CI || process.env.NODE_ENV === 'production') {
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

if (git('config', '--get', 'core.hooksPath').status === 0) {
  console.warn(
    'Keeping the configured Git hooks path. See CONTRIBUTING.md to enable the Prettier hook.',
  );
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
