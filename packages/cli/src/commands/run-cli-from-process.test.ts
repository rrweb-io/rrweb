import { describe, expect, it } from 'vite-plus/test';
import { runCliFromProcess, shareTokensIn } from './run-cli-from-process.js';

const token = '7kP9xM2vQ4nR8wL1tB5cHj';
const longToken = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde';

describe('shareTokensIn', () => {
  it.each([
    [`https://s.rrweb.com/${token}?embed=controls`, [token]],
    [`--url=https://api.rrweb.com/shares/${token}`, [token]],
    [`https://api.rrweb.com/shares/${longToken}/player`, [longToken]],
    [`https://preview.example.test/${token}`, [token]],
    [`shares/${token}`, [token]],
    [`https:\\/\\/s.rrweb.com\\/${token}`, [token]],
    [`https%3A%2F%2Fs.rrweb.com%2F${token}`, [token]],
    [`./out/${token}.json`, []],
    ['550e8400-e29b-41d4-a716-446655440000', []],
    ['replay', []],
  ])('finds the share tokens in %s', (argument, tokens) => {
    expect(shareTokensIn(argument)).toEqual(tokens);
  });

  it('returns an escaped token both decoded and as spelled', () => {
    const spelled = `%37${token.slice(1)}`;
    expect(shareTokensIn(`https://s.rrweb.com/${spelled}`)).toEqual([
      token,
      spelled,
    ]);
  });
});

describe('runCliFromProcess diagnostics', () => {
  it.each([
    `https://preview.example.test/${token}`,
    `https://preview.example.test/%37${token.slice(1)}`,
    `https:\\/\\/preview.example.test\\/${token}`,
  ])('hides the share token when an error repeats %s', async (argument) => {
    let stdout = '';
    let stderr = '';
    const exitCode = await runCliFromProcess({
      argv: ['node', 'rrweb', argument],
      stdout: { write: (value) => (stdout += value) },
      stderr: { write: (value) => (stderr += value) },
    });

    expect(exitCode).toBe(2);
    expect(stderr).toContain('[REDACTED]');
    expect(stdout + stderr).not.toContain(token.slice(1));
  });
});
