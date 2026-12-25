import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { parseExpiry } from './replay-options.js';

describe('share link lifetime', () => {
  let root: string;
  let project: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'rrweb-expiry-'));
    project = join(root, 'packages', 'app');
    mkdirSync(project, { recursive: true });
    writeFileSync(join(root, '.git'), 'gitdir: worktree');
    writeFileSync(join(root, '.env'), 'RRWEB_SHARE_EXPIRES_IN_SECONDS=604800');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('prefers the flag, then the environment, working directory and repository root', () => {
    const env = { RRWEB_SHARE_EXPIRES_IN_SECONDS: '7200' };
    const file = join(project, '.env');
    writeFileSync(file, 'RRWEB_TEST_UNRELATED=ignore');
    expect(parseExpiry(undefined, {}, project)).toBe(604800);
    expect(process.env.RRWEB_TEST_UNRELATED).toBeUndefined();
    writeFileSync(file, 'RRWEB_SHARE_EXPIRES_IN_SECONDS="86400" # one day');
    expect(parseExpiry(undefined, {}, project)).toBe(86400);
    expect(parseExpiry(undefined, env, project)).toBe(7200);
    expect(parseExpiry('3600', env, project)).toBe(3600);
  });

  it('stops at a nested repository and uses the default', () => {
    mkdirSync(join(project, '.git'));
    expect(parseExpiry(undefined, {}, project)).toBe(2592000);
  });

  it.each(['', '3599', '2592001', 'invalid'])(
    'rejects bad local settings without falling back (%s)',
    (value) => {
      writeFileSync(
        join(project, '.env'),
        'RRWEB_SHARE_EXPIRES_IN_SECONDS=' + value,
      );
      expect(() => parseExpiry(undefined, {}, project)).toThrow(
        /^arguments: RRWEB_SHARE_EXPIRES_IN_SECONDS must/,
      );
    },
  );
});
