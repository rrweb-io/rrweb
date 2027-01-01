const START_MARKER = '<!-- rrweb-replay:start -->';
const END_MARKER = '<!-- rrweb-replay:end -->';

type ReplayArtifactLink = {
  url: string;
  expiresAt: number;
};

function countOccurrences(value: string, needle: string): number {
  let count = 0;
  let offset = 0;

  while (true) {
    const index = value.indexOf(needle, offset);
    if (index === -1) {
      return count;
    }

    count += 1;
    offset = index + needle.length;
  }
}

export function validateReplayCaption(caption: string | undefined): void {
  if (caption === undefined) return;
  if (
    caption.trim().length === 0 ||
    caption.length > 500 ||
    /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(caption) ||
    caption.includes(START_MARKER) ||
    caption.includes(END_MARKER)
  ) {
    throw new Error(
      'arguments: --caption must be 1-500 characters on one line without control characters or replay markers',
    );
  }
}

function renderReplayBlock(
  artifact: ReplayArtifactLink,
  caption?: string,
): string {
  validateReplayCaption(caption);
  // Render the caption as text, so markup cannot alter the managed section.
  const text = caption
    ?.trim()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\`*_{}[\]()#+.!|~-]/g, '\\$&')
    .replace(/@/g, '&#64;');
  return [
    START_MARKER,
    '## Replay',
    '',
    ...(text === undefined ? [] : [text, '']),
    `[Watch the rrweb replay](${artifact.url})`,
    '',
    `Expires: ${new Date(artifact.expiresAt * 1_000).toISOString()}`,
    END_MARKER,
  ].join('\n');
}

export function replaceReplayBlock(
  body: string,
  artifact: ReplayArtifactLink,
  caption?: string,
): string {
  const startCount = countOccurrences(body, START_MARKER);
  const endCount = countOccurrences(body, END_MARKER);

  if (startCount === 0 && endCount === 0) {
    const separator = body.length === 0 ? '' : '\n';
    return `${body}${separator}${renderReplayBlock(artifact, caption)}\n`;
  }

  const startIndex = body.indexOf(START_MARKER);
  const endIndex = body.indexOf(END_MARKER);
  if (
    startCount !== 1 ||
    endCount !== 1 ||
    startIndex === -1 ||
    endIndex === -1 ||
    endIndex < startIndex
  ) {
    throw new Error('replay marker structure is invalid');
  }

  return `${body.slice(0, startIndex)}${renderReplayBlock(
    artifact,
    caption,
  )}${body.slice(endIndex + END_MARKER.length)}`;
}
