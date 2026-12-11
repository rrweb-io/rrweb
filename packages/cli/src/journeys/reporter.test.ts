import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { it, expect } from 'vite-plus/test';
import { runnerReportSchema } from './contracts.js';

it('consumes actual Playwright outcomes, caught assertions, skips, retries and teardown', () => {
  const directory = mkdtempSync(join(tmpdir(), 'journey-reporter-'));
  const root = resolve('../..');
  const report = join(directory, 'report.json');
  try {
    writeFileSync(
      join(directory, 'playwright.config.ts'),
      'export default {testDir: ".", retries: 1, workers: 1}',
    );
    writeFileSync(
      join(directory, 'outcomes.spec.ts'),
      `
import {test, expect} from ${JSON.stringify(
        join(root, 'node_modules/playwright/test.mjs'),
      )};
test('good', async () => { await test.step('assertion', async () => { expect(403).toBe(403); }); });
test('caught', async () => { await test.step('assertion', async () => { try { expect(200).toBe(403); } catch {} }); });
test('empty', async () => { await test.step('assertion', async () => {}); });
test.skip('skipped', async () => {});
test('expected', async () => {test.fail(); expect(1).toBe(2);});
test('retry', async ({}, info) => {expect(info.retry).toBe(1);});
test.describe('teardown', () => {test.afterEach(() => {throw new Error('teardown failure after capture');}); test('captured', async ({}, info) => { await test.step('assertion', async () => {expect(1).toBe(1);}); await info.attach('capture-completed', {body: 'completed'}); });});
`,
    );
    const run = spawnSync(
      'node',
      [
        join(root, 'node_modules/playwright/cli.js'),
        'test',
        '--config',
        join(directory, 'playwright.config.ts'),
        '--reporter',
        join(root, 'packages/cli/src/journeys/reporter.ts'),
      ],
      {
        cwd: directory,
        env: {
          ...process.env,
          RRWEB_JOURNEY_REPORT: report,
          RRWEB_JOURNEY_RUN_ID: '550e8400-e29b-41d4-a716-446655440000',
          RRWEB_JOURNEY_COMMIT: 'a'.repeat(40),
        },
        encoding: 'utf8',
        timeout: 30_000,
      },
    );
    expect(run.status, run.stderr).toBe(1);
    const result = runnerReportSchema.parse(
      JSON.parse(readFileSync(report, 'utf8')),
    );
    const get = (title: string) =>
      result.tests.find((test) => test.title.split(' › ').at(-1) === title)!;
    expect(get('good').attempts[0]!.assertions).toEqual(['assertion']);
    expect(get('caught').attempts[0]!.assertions).toEqual([]);
    expect(get('empty').attempts[0]!.assertions).toEqual([]);
    expect(get('skipped').attempts[0]!.status).toBe('skipped');
    expect(get('expected').expectedStatus).toBe('failed');
    expect(get('retry').attempts).toHaveLength(2);
    expect(get('captured').attempts[0]!.status).toBe('failed');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 35_000);
