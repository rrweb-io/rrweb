const { spawnSync } = require('node:child_process');
const { existsSync, readdirSync } = require('node:fs');

if (process.env.CI || process.env.NODE_ENV === 'production') {
  process.exit(0);
}

function git(...args) {
  return spawnSync('git', args, { encoding: 'utf8' });
}

function configure(...args) {
  const result = git('config', ...args);
  if (result.status !== 0) {
    console.warn(
      'Could not set up the Prettier Git hook.',
      result.error || result.stderr.trim(),
    );
    process.exit(0);
  }
}

const prefix = git('rev-parse', '--show-prefix');
if (
  prefix.status !== 0 ||
  prefix.stdout.trim() ||
  !existsSync('.githooks/pre-commit')
) {
  process.exit(0);
}

const hooksPath = git('config', '--get', 'core.hooksPath');
if (hooksPath.status === 0) {
  if (hooksPath.stdout.trim() !== '.githooks') {
    console.warn(
      'Keeping the configured Git hooks path. See CONTRIBUTING.md to enable the Prettier hook.',
    );
  }
  process.exit(0);
}

const defaultHooks = git('rev-parse', '--git-path', 'hooks').stdout.trim();
if (
  existsSync(defaultHooks) &&
  readdirSync(defaultHooks).some((name) => !name.endsWith('.sample'))
) {
  console.warn(
    'Keeping the existing Git hooks. See CONTRIBUTING.md to enable the Prettier hook.',
  );
  process.exit(0);
}

const [gitDir, commonDir] = git('rev-parse', '--git-dir', '--git-common-dir')
  .stdout.trim()
  .split(/\r?\n/);
if (gitDir !== commonDir) {
  configure('--local', 'extensions.worktreeConfig', 'true');
}
configure('--worktree', 'core.hooksPath', '.githooks');
