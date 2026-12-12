import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { journeyManifestSchema } from './contracts.js';

export function selectJourneys(input: {
  cwd: string;
  base?: string;
  manifests?: string[];
  ci?: boolean;
}) {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: input.cwd, encoding: 'utf8' }).trim();
  const root = git('rev-parse', '--show-toplevel');
  const head = git('rev-parse', 'HEAD');
  const branch = git('branch', '--show-current');
  let base = input.base;
  let baseSource = 'explicit';
  if (!base) {
    try {
      const pr: unknown = JSON.parse(
        execFileSync(
          'gh',
          ['pr', 'view', '--json', 'state,headRefOid,baseRefName'],
          { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
        ),
      );
      if (
        typeof pr === 'object' &&
        pr !== null &&
        'state' in pr &&
        pr.state === 'OPEN' &&
        'headRefOid' in pr &&
        pr.headRefOid === head &&
        'baseRefName' in pr &&
        typeof pr.baseRefName === 'string'
      ) {
        const remote = git(
          'ls-remote',
          'origin',
          `refs/heads/${pr.baseRefName}`,
        ).split(/\s/)[0];
        if (
          remote &&
          git('rev-parse', `refs/remotes/origin/${pr.baseRefName}`) === remote
        ) {
          base = remote;
          baseSource = 'verified-pr-target';
        }
      }
    } catch {
      /* An unavailable PR is not permission to guess main. */
    }
  }
  if (!base) {
    try {
      base = git('config', '--get', `branch.${branch}.rrweb-base`);
      baseSource = 'saved-branch-base';
    } catch {
      /* handled below */
    }
  }
  if (!base)
    throw new Error(
      'Journey base unresolved. Pass --base <PR target SHA/ref>, or intentionally save git config branch.<branch>.rrweb-base <SHA>. Fetch the PR target before using automatic PR resolution.',
    );
  const target = git('rev-parse', '--verify', `${base}^{commit}`);
  const mergeBase = git('merge-base', target, head);
  const dirty =
    git('status', '--porcelain', '--untracked-files=all').length > 0;
  if (input.ci && dirty)
    throw new Error('CI journey evidence requires a clean candidate checkout');
  const changed = git(
    'diff',
    '--name-only',
    '--diff-filter=ACMR',
    mergeBase,
    input.ci ? head : '--',
    '.rrweb/journeys',
  ).split('\n');
  const untracked = input.ci
    ? []
    : git(
        'ls-files',
        '--others',
        '--exclude-standard',
        '.rrweb/journeys',
      ).split('\n');
  const paths =
    input.manifests ??
    [...new Set([...changed, ...untracked])].filter((path) =>
      path.endsWith('.json'),
    );
  const manifests = paths.map((path) => {
    if (!/^\.rrweb\/journeys\/[^/]+\.json$/.test(path))
      throw new Error(`Invalid manifest path: ${path}`);
    const manifest = journeyManifestSchema.parse(
      JSON.parse(readFileSync(resolve(root, path), 'utf8')),
    );
    for (const claim of manifest.claims)
      if (!existsSync(resolve(root, claim.file)))
        throw new Error(`Missing journey script: ${claim.file}`);
    return { path, manifest };
  });
  const ids = manifests.flatMap(({ manifest }) =>
    manifest.claims.map((claim) => `${manifest.id}/${claim.id}`),
  );
  if (new Set(ids).size !== ids.length)
    throw new Error('Duplicate manifest/claim identity');
  if (
    new Set(manifests.map(({ manifest }) => manifest.id)).size !==
    manifests.length
  )
    throw new Error('Duplicate manifest identity');
  return {
    root,
    head,
    target,
    mergeBase,
    baseSource,
    dirty,
    provenance: input.ci
      ? 'ci-candidate'
      : dirty
      ? 'local-working-tree'
      : 'local-runner',
    manifests,
  };
}
