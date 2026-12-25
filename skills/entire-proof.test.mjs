import assert from 'node:assert/strict';
import test from 'node:test';
import {
  publishProof,
  withProof,
} from './rrweb-proof/scripts/entire-proof.mjs';

const artifact = {
  url: 'https://example.com/shares/' + 'a'.repeat(43),
  expiresAt: 2100000000,
};
const summary = 'The form changes from Draft to Ready.';
const original =
  'A **review** form.\n\n## Proof\n\nTests passed.\n\n## Notes\n\n`Keep this`';
const expected = original.replace(
  'Tests passed.',
  `[Watch replay](${artifact.url}) (expires 2036-07-18T13:20:00.000Z). ${summary}\n\nTests passed.`,
);

test('preserves Markdown, replaces both earlier replay formats and is idempotent', () => {
  assert.equal(withProof(original, artifact, summary), expected);
  assert.equal(withProof(expected, artifact, summary), expected);
  for (const [label, expiry] of [
    ['Watch the replay', 'expires'],
    ['Watch replay', 'link expires'],
  ]) {
    const previous = expected
      .replace('Watch replay', label)
      .replace('(expires', '(' + expiry)
      .replace('a'.repeat(43), 'b'.repeat(43))
      .replace(summary, '**Previous** result.');
    assert.equal(withProof(previous, artifact, summary), expected);
  }
  assert.equal(
    withProof('', artifact, summary).startsWith('## Proof\n\n[Watch replay]'),
    true,
  );
});

test('adds, replaces and recognizes short share links', () => {
  const short = {
    ...artifact,
    url: 'https://s.rrweb.com/7kP9xM2vQ4nR8wL1tB5cHj',
  };
  const shortExpected = expected.replace(artifact.url, short.url);
  assert.equal(withProof(original, short, summary), shortExpected);
  assert.equal(withProof(shortExpected, short, summary), shortExpected);
  assert.equal(withProof(expected, short, summary), shortExpected);
  assert.equal(withProof(shortExpected, artifact, summary), expected);
  assert.throws(
    () =>
      withProof(
        shortExpected.replace('Watch replay', 'Original demonstration'),
        short,
        summary,
      ),
    /Unrecognized/,
  );
  assert.throws(
    () =>
      withProof(
        '',
        { ...short, url: short.url.replace('s.rrweb.com', 'example.com') },
        summary,
      ),
    /unexpired/,
  );
});

test('leaves code samples alone and stops on unknown replay formats', () => {
  const sample = ['```md', expected, '```', ''].join('\n');
  assert.equal(
    withProof(sample + original, artifact, summary),
    sample + expected,
  );
  assert.throws(
    () =>
      withProof(
        expected.replace('Watch replay', 'Original demonstration'),
        artifact,
        summary,
      ),
    /Unrecognized/,
  );
});

test('rejects ambiguous sections, invalid shares, and multi-line summaries', () => {
  assert.throws(
    () => withProof(original + '\n## Proof', artifact, summary),
    /Multiple/,
  );
  assert.throws(
    () => withProof('', { ...artifact, expiresAt: 1 }, summary),
    /unexpired/,
  );
  assert.throws(
    () => withProof('', artifact, 'hello\n## Other'),
    /plain sentence/,
  );
});

function fixture({
  omitLink = false,
  concurrent = false,
  lostResponse = false,
} = {}) {
  let intent = original;
  let patches = 0;
  let reads = 0;
  function run(args, input) {
    assert.ok(!args.join(' ').includes(artifact.url));
    if (args[0] === 'trail') {
      assert.deepEqual(args, ['trail', 'show', '--json']);
      return {
        number: 33,
        id: 'parent',
        changes: [{ number: 7 }],
        project: {
          reference: { forge: 'et', project: 'example' },
          jurisdiction: 'eu',
        },
      };
    }
    const path = '/api/v1/et/example/trails/33';
    const api = ['api', '--jurisdiction', 'eu'];
    if (input) {
      assert.deepEqual(args, [...api, '-X', 'PATCH', path, '--input', '-']);
      assert.deepEqual(input, { intent: expected });
      patches++;
      intent = input.intent;
      if (lostResponse) throw new Error('transport failed');
      return;
    }
    assert.deepEqual(args, [...api, path]);
    if (++reads === 2 && concurrent) intent += 'New reviewer note';
    const marks =
      patches && !omitLink
        ? [{ type: 'link', attrs: { href: artifact.url } }]
        : [];
    return {
      id: 'parent',
      intent,
      bodyDocument: {
        content_json: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: 'Watch replay', marks }],
            },
          ],
        },
      },
    };
  }
  return { run, count: () => patches };
}

test('targets parent trail, sends only intent on stdin and confirms a lost response by readback', () => {
  const f = fixture({ lostResponse: true });
  assert.equal(publishProof(artifact, summary, f.run), 33);
  assert.equal(publishProof(artifact, summary, f.run), 33);
  assert.equal(f.count(), 1);
});

test('does not trust Markdown without a stored hyperlink or overwrite a concurrent edit', () => {
  assert.throws(
    () => publishProof(artifact, summary, fixture({ omitLink: true }).run),
    /unconfirmed/,
  );
  const f = fixture({ concurrent: true });
  assert.throws(() => publishProof(artifact, summary, f.run), /changed/);
  assert.equal(f.count(), 0);
});

test('recovers links and formatting when the editor returns a plain text snapshot', () => {
  const f = fixture();
  const text = (text, ...marks) => ({ type: 'text', text, marks });
  const paragraph = (...content) => ({ type: 'paragraph', content });
  const doc = {
    type: 'doc',
    content: [
      paragraph(text('A '), text('review', { type: 'bold' }), text(' form.')),
      { type: 'heading', attrs: { level: 2 }, content: [text('Proof')] },
      paragraph(
        text('Watch replay', { type: 'link', attrs: { href: artifact.url } }),
        text(' (expires 2036-07-18T13:20:00.000Z). ' + summary),
      ),
      paragraph(text('Tests passed.')),
      { type: 'heading', attrs: { level: 2 }, content: [text('Notes')] },
      paragraph(text('Keep this', { type: 'code' })),
    ],
  };
  const plain = doc.content
    .map((b) => b.content.map((t) => t.text).join(''))
    .join('\n');
  const read = (args, payload) => {
    if (args[0] === 'trail' || payload || f.count())
      return f.run(args, payload);
    return {
      id: 'parent',
      intent: plain,
      bodyDocument: { text_snapshot: plain, content_json: doc },
    };
  };
  assert.equal(publishProof(artifact, summary, read), 33);
  assert.equal(f.count(), 0);
  doc.content[2].content[0].marks[0].attrs.href = artifact.url.replace(
    'a'.repeat(43),
    'b'.repeat(43),
  );
  assert.equal(publishProof(artifact, summary, read), 33);
  assert.equal(f.count(), 1);
});
