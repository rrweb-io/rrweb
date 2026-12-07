const { spawnSync } = require('node:child_process');
const {
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} = require('node:fs');
const { join, resolve } = require('node:path');

const preCommit = `#!/bin/sh
# rrweb-prettier-hook
if [ -f .prettierrc ] && [ -f .prettierignore ] &&
  [ -x ./node_modules/.bin/git-format-staged ] &&
  [ -x ./node_modules/.bin/prettier ]; then
  git diff --cached --quiet --diff-filter=AM -- '*.ts' '*.md' && exit 0
  if ! command -v python3 >/dev/null 2>&1; then
    echo 'Pre-commit formatting requires Python 3.8 or newer.' >&2
    exit 1
  fi
  exec ./node_modules/.bin/git-format-staged --formatter './node_modules/.bin/prettier --config .prettierrc --ignore-path .prettierignore --stdin-filepath ./{}' '*.ts' '*.md'
fi
`;

const isCI = process.env.CI && !/^(0|false)$/i.test(process.env.CI);
if (isCI || process.env.NODE_ENV === 'production') {
  process.exit(0);
}

function git(...args) {
  return spawnSync('git', args, { encoding: 'utf8' });
}

const hooksPath = git('config', '--get', 'core.hooksPath');
if (hooksPath.status !== 1) {
  if (hooksPath.status === 0) {
    const path = hooksPath.stdout.trim();
    console.warn(
      path === '.githooks'
        ? 'Git still uses .githooks. Run "git config --unset core.hooksPath && yarn run postinstall" to use the generated Prettier hook.'
        : 'Keeping the configured Git hooks path. See CONTRIBUTING.md to enable the Prettier hook.',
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
