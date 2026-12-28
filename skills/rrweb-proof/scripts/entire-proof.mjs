import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

class ProofError extends Error {}

function requireCondition(ok, message) {
  if (!ok) throw new ProofError(message);
}

// Capture both streams. Even a failed request may echo the private description.
function entire(args, payload) {
  let output;
  try {
    output = execFileSync('entire', args, {
      input: payload && JSON.stringify(payload),
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return output.trim() ? JSON.parse(output) : null;
  } catch {
    throw new ProofError(
      'Entire request failed. Check authentication and branch linkage.',
    );
  }
}

function links(node) {
  return [
    ...(node.marks ?? [])
      .filter((m) => m.type === 'link')
      .map((m) => m.attrs.href),
    ...(node.content ?? []).flatMap(links),
  ];
}

function escapeText(text) {
  return text.replace(/[\\*_[\]`<>]/g, '\\$&');
}

// Entire can replace intent with a plain text snapshot after an editor visit.
// Rebuild only formats we can represent safely in the Markdown PATCH.
function markdownFor(node) {
  const children = node.content ?? [];
  switch (node.type) {
    case 'doc':
      return children.map(markdownFor).join('\n\n');
    case 'paragraph':
      return children.map(markdownFor).join('');
    case 'heading':
      return (
        '#'.repeat(node.attrs.level) + ' ' + children.map(markdownFor).join('')
      );
    case 'bulletList':
      return children.map(markdownFor).join('\n');
    case 'listItem':
      return (
        '- ' + children.map(markdownFor).join('\n\n').replaceAll('\n', '\n  ')
      );
    case 'text': {
      let text = escapeText(node.text);
      for (const mark of node.marks ?? []) {
        if (mark.type === 'bold') text = '**' + text + '**';
        else if (mark.type === 'italic') text = '*' + text + '*';
        else if (
          mark.type === 'code' &&
          !node.text.includes('`') &&
          node.marks.length === 1
        )
          text = '`' + node.text + '`';
        else if (
          mark.type === 'link' &&
          !mark.attrs.title &&
          !/[()\s]/.test(mark.attrs.href)
        )
          text = '[' + text + '](' + mark.attrs.href + ')';
        else
          throw new ProofError(
            'Unsupported rich text mark. Preserve the description manually.',
          );
      }
      return text;
    }
    default:
      throw new ProofError(
        'Unsupported rich text block. Preserve the description manually.',
      );
  }
}

const shareToken = '(?:[A-Za-z0-9]{22}|[\\w-]{43})';
const sharePattern = new RegExp(
  `^https://(?:s\\.rrweb\\.com|[a-zA-Z0-9.-]+(?::\\d+)?/shares)/${shareToken}$`,
);
const shareLinkPattern = new RegExp(
  `\\]\\(https://(?:s\\.rrweb\\.com|[^)]+/shares)/${shareToken}\\)`,
  'g',
);

export function withProof(markdown, artifact, summary) {
  const { url, expiresAt } = artifact;
  requireCondition(
    sharePattern.test(url) &&
      Number.isSafeInteger(expiresAt) &&
      expiresAt > Date.now() / 1000,
    'Expected an unexpired CLI share.',
  );
  requireCondition(
    summary?.trim() && !/[\r\n]|https?:/i.test(summary),
    'Supply one plain sentence without URLs.',
  );
  const line = `[Watch replay](${url}) (expires ${new Date(
    expiresAt * 1000,
  ).toISOString()}). ${escapeText(summary.trim())}`;
  // Ignore heading examples inside fenced code blocks without moving offsets.
  const outline = markdown.replace(
    /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gm,
    (block) => block.replace(/[^\n]/g, ' '),
  );
  const headings = [...outline.matchAll(/^(#{1,6})[ \t]+Proof[ \t]*$/gim)];
  requireCondition(
    headings.length <= 1,
    'Multiple Proof headings. Resolve the ambiguity first.',
  );
  const heading = headings[0];
  if (!heading)
    return markdown + (markdown ? '\n\n' : '') + '## Proof\n\n' + line;

  const start = heading.index + heading[0].length;
  const rest = markdown.slice(start);
  const next = outline
    .slice(start)
    .search(new RegExp('^#{1,' + heading[1].length + '}[ \\t]', 'm'));
  const section = outline.slice(start, next < 0 ? undefined : start + next);
  const prior = [
    ...section.matchAll(
      /^\[Watch (?:the )?replay\]\(([^)]+)\) \((?:link )?expires [^)]+\)[^\n]*$/gim,
    ),
  ].filter((match) => sharePattern.test(match[1]));
  requireCondition(
    prior.length <= 1,
    'Multiple replay paragraphs. Resolve the ambiguity first.',
  );
  requireCondition(
    (section.match(shareLinkPattern) ?? []).length === prior.length,
    'Unrecognized replay format. Check the existing Proof section before editing.',
  );
  if (!prior.length)
    return (
      markdown.slice(0, start) +
      '\n\n' +
      line +
      (rest.startsWith('\n\n') || !rest ? '' : '\n') +
      rest
    );
  const offset = start + prior[0].index;
  return (
    markdown.slice(0, offset) +
    line +
    markdown.slice(offset + prior[0][0].length)
  );
}

export function publishProof(artifact, summary, run = entire) {
  const trail = run(['trail', 'show', '--json']);
  const { forge, project } = trail.project.reference;
  const { jurisdiction } = trail.project;
  requireCondition(
    [forge, project, jurisdiction].every(
      (s) =>
        typeof s === 'string' && /^[\w.-]+$/.test(s) && s !== '..' && s !== '.',
    ) &&
      Number.isSafeInteger(trail.number) &&
      trail.id,
    'Could not identify the project trail.',
  );
  const api = ['api', '--jurisdiction', jurisdiction];
  const path = `/api/v1/${forge}/${project}/trails/${trail.number}`;
  function read() {
    const stored = run([...api, path]);
    requireCondition(
      stored.id === trail.id && typeof stored.intent === 'string',
      'Unexpected project trail.',
    );
    const doc = stored.bodyDocument?.content_json;
    requireCondition(
      !stored.intent || doc?.type === 'doc',
      'Missing rich text document.',
    );
    const markdown =
      doc && stored.intent === stored.bodyDocument.text_snapshot
        ? markdownFor(doc)
        : stored.intent;
    const hrefs = doc ? links(doc) : [];
    requireCondition(
      hrefs.every((href) => markdown.includes(href)),
      'Markdown would lose an existing hyperlink.',
    );
    return { markdown, blocks: doc?.content ?? [] };
  }

  const before = read();
  const intent = withProof(before.markdown, artifact, summary);
  if (intent !== before.markdown) {
    requireCondition(
      read().markdown === before.markdown,
      'Description changed. Retry with the current trail.',
    );
    // A transport error can occur after the server has accepted the update.
    try {
      run([...api, '-X', 'PATCH', path, '--input', '-'], { intent });
    } catch {
      // Only a fresh read can confirm attachment.
    }
  }
  const after = read();
  const linked = after.blocks.some((block) => {
    const label = block.content?.[0];
    return (
      block.type === 'paragraph' &&
      label?.text === 'Watch replay' &&
      links(label).includes(artifact.url)
    );
  });
  requireCondition(
    after.markdown === intent && linked,
    'Attachment unconfirmed. Check the stored trail before retrying or revoking.',
  );
  return trail.number;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  try {
    const number = publishProof(
      JSON.parse(readFileSync(0, 'utf8')),
      process.argv[2],
    );
    console.log(`Verified replay hyperlink on project trail #${number}.`);
  } catch (error) {
    console.error(
      error instanceof ProofError
        ? error.message
        : 'Could not verify Entire proof. Check the share and trail privately.',
    );
    process.exitCode = 1;
  }
}
