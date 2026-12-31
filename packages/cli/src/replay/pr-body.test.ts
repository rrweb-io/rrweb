import { describe, expect, it } from 'vite-plus/test';
import { replaceReplayBlock, validateReplayCaption } from './pr-body.js';

const startMarker = '<!-- rrweb-replay:start -->';
const endMarker = '<!-- rrweb-replay:end -->';
const bidiControls = [
  ['Arabic Letter Mark', '\u061c'],
  ['Left-to-Right Mark', '\u200e'],
  ['Right-to-Left Mark', '\u200f'],
  ['Left-to-Right Embedding', '\u202a'],
  ['Right-to-Left Embedding', '\u202b'],
  ['Pop Directional Formatting', '\u202c'],
  ['Left-to-Right Override', '\u202d'],
  ['Right-to-Left Override', '\u202e'],
  ['Left-to-Right Isolate', '\u2066'],
  ['Right-to-Left Isolate', '\u2067'],
  ['First Strong Isolate', '\u2068'],
  ['Pop Directional Isolate', '\u2069'],
] as const;
const artifact = {
  url: `https://api.rrweb.com/shares/${'a'.repeat(43)}`,
  expiresAt: 1_767_225_600,
};

function expectedBlock(value = artifact): string {
  return [
    startMarker,
    '## Replay',
    '',
    `[Watch the rrweb replay](${value.url})`,
    '',
    `Expires: ${new Date(value.expiresAt * 1_000).toISOString()}`,
    endMarker,
  ].join('\n');
}

describe('replaceReplayBlock', () => {
  it('updates the caption and preserves bytes outside the markers on rerun', () => {
    const prefix = '\uFEFFSummary\r\n  ';
    const suffix = '\r\n<!-- unrelated -->  ';
    const body = `${prefix}${startMarker}old caption${endMarker}${suffix}`;
    const caption = 'Apply the change and watch the confirmation';
    const once = replaceReplayBlock(body, artifact, caption);
    expect(once).toBe(
      `${prefix}${expectedBlock().replace(
        '## Replay\n\n',
        `## Replay\n\n${caption}\n\n`,
      )}${suffix}`,
    );
    expect(replaceReplayBlock(once, artifact, caption)).toBe(once);
    const updated = replaceReplayBlock(once, artifact, 'A new verified flow');
    expect(updated).not.toContain(caption);
    expect(updated.startsWith(prefix)).toBe(true);
    expect(updated.endsWith(suffix)).toBe(true);
  });

  it('renders caption markup as text without extra links, HTML, or mentions', () => {
    const result = replaceReplayBlock(
      '',
      artifact,
      '[click](https://example.invalid) <b>@reviewer</b> & **result**',
    );
    expect(result).toContain(
      String.raw`\[click\]\(https://example\.invalid\) &lt;b&gt;&#64;reviewer&lt;/b&gt; &amp; \*\*result\*\*`,
    );
  });

  it.each([
    '',
    '   ',
    'x'.repeat(501),
    'line\nbreak',
    'line\rbreak',
    'tab\tvalue',
    'zero\0value',
    'line\u2028break',
    startMarker,
    endMarker,
  ])('rejects an invalid caption', (caption) => {
    expect(() => replaceReplayBlock('', artifact, caption)).toThrow(
      'arguments: --caption',
    );
  });

  it.each(bidiControls)(
    'validates that %s is rejected in a caption',
    (_name, bidiControl) => {
      expect(() => validateReplayCaption(`caption${bidiControl}text`)).toThrow(
        'arguments: --caption',
      );
    },
  );

  it.each(bidiControls)(
    'rejects %s when rendering a caption',
    (_name, bidiControl) => {
      expect(() =>
        replaceReplayBlock('', artifact, `caption${bidiControl}text`),
      ).toThrow('arguments: --caption');
    },
  );

  it('accepts RTL script text and legitimate join controls in captions', () => {
    const caption = 'مرحبا بالعالم فارسی: می\u200cروم ZWJ: 👩\u200d💻';

    expect(() => validateReplayCaption(caption)).not.toThrow();
    expect(replaceReplayBlock('', artifact, caption)).toContain(caption);
  });

  it('accepts the maximum caption length', () => {
    expect(replaceReplayBlock('', artifact, 'x'.repeat(500))).toContain(
      'x'.repeat(500),
    );
  });

  it('appends one managed replay block to an existing pull request body', () => {
    const body = '# Summary\n\nExisting details stay here.\n';

    expect(replaceReplayBlock(body, artifact)).toBe(
      `${body}\n${expectedBlock()}\n`,
    );
  });

  it('uses only the managed block when the pull request body is empty', () => {
    expect(replaceReplayBlock('', artifact)).toBe(`${expectedBlock()}\n`);
  });

  it('replaces exactly one ordered marker pair', () => {
    const oldBlock = [
      startMarker,
      '## Replay',
      '',
      '[Watch an old replay](https://api.rrweb.com/shares/old)',
      '',
      'Expires: 2025-01-01T00:00:00.000Z',
      endMarker,
    ].join('\n');
    const body = `Before\n\n${oldBlock}\n\nAfter`;

    expect(replaceReplayBlock(body, artifact)).toBe(
      `Before\n\n${expectedBlock()}\n\nAfter`,
    );
  });

  it('is idempotent when rerun with the same artifact', () => {
    const once = replaceReplayBlock('Original body', artifact);
    const twice = replaceReplayBlock(once, artifact);

    expect(twice).toBe(once);
    expect(twice.match(new RegExp(startMarker, 'g'))).toHaveLength(1);
    expect(twice.match(new RegExp(endMarker, 'g'))).toHaveLength(1);
  });

  it('preserves every byte outside the managed marker pair', () => {
    const prefix = '\uFEFF# Summary\r\n\r\n  prefix spaces \t\r\n';
    const suffix = '\r\n  suffix spaces\t\r\n<!-- unrelated:comment -->\r\n';
    const body = `${prefix}${startMarker}\nold\n${endMarker}${suffix}`;
    const result = replaceReplayBlock(body, artifact);

    expect(result.slice(0, prefix.length)).toBe(prefix);
    expect(result.slice(-suffix.length)).toBe(suffix);
    expect(result).toBe(`${prefix}${expectedBlock()}${suffix}`);
  });

  it.each([
    ['only a start marker', `${startMarker}\nold content`],
    ['only an end marker', `old content\n${endMarker}`],
    ['reversed markers', `${endMarker}\nold content\n${startMarker}`],
    [
      'duplicate start markers',
      `${startMarker}\none\n${startMarker}\ntwo\n${endMarker}`,
    ],
    [
      'duplicate end markers',
      `${startMarker}\none\n${endMarker}\ntwo\n${endMarker}`,
    ],
    [
      'multiple complete blocks',
      `${startMarker}\none\n${endMarker}\n${startMarker}\ntwo\n${endMarker}`,
    ],
  ])('rejects %s instead of guessing what to replace', (_name, body) => {
    expect(() => replaceReplayBlock(body, artifact)).toThrow(/marker/i);
  });

  it('does not expose the artifact URL when malformed markers fail', () => {
    expect(() =>
      replaceReplayBlock(`${startMarker}\nbroken`, artifact),
    ).toThrowError(expect.not.stringContaining(artifact.url));
  });
});
