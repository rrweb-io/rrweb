const { execFileSync } = require('node:child_process');
const { lstatSync, readFileSync, writeFileSync } = require('node:fs');
const { relative, sep } = require('node:path');
const { diffChars, structuredPatch } = require('diff');
const prettier = require('prettier');

function git(...args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
}

function changedFiles() {
  const entries = git('diff', '--cached', '--name-status', '-z', '-M').split(
    '\0',
  );
  const originals = new Map();
  for (let index = 0; index < entries.length - 1; ) {
    const status = entries[index++];
    const path = entries[index++];
    if (status.startsWith('R') || status.startsWith('C')) {
      originals.set(entries[index++], path);
    } else if (status === 'M') {
      originals.set(path, path);
    }
  }
  return originals;
}

function stagedRanges(original, staged) {
  const { hunks } = structuredPatch('', '', original, staged, '', '', {
    context: 0,
  });
  const lines = staged.split('\n');
  const lineStarts = [0];
  for (const line of lines) {
    lineStarts.push(lineStarts.at(-1) + line.length + 1);
  }
  return hunks
    .filter(({ newLines }) => newLines > 0)
    .map(({ newStart, newLines }) => {
      const lastLine = newStart + newLines - 1;
      return {
        start: lineStarts[newStart - 1],
        // Preserve the line ending that separates this hunk from unchanged text.
        end:
          lineStarts[lastLine - 1] +
          lines[lastLine - 1].replace(/\r$/, '').length,
      };
    });
}

function formatChanges(original, staged, options) {
  const formatted = prettier.format(staged, options);
  if (original === undefined || formatted === staged) {
    return formatted;
  }

  const ranges = stagedRanges(original, staged);
  const changes = diffChars(staged, formatted);
  let result = '';
  let offset = 0;
  for (let index = 0; index < changes.length; ) {
    const change = changes[index];
    if (!change.added && !change.removed) {
      result += change.value;
      offset += change.value.length;
      index++;
      continue;
    }

    const start = offset;
    let replacement = '';
    while (changes[index]?.added || changes[index]?.removed) {
      const edit = changes[index++];
      if (edit.removed) offset += edit.value.length;
      else replacement += edit.value;
    }
    const insideStagedRange = ranges.some(
      (range) => start >= range.start && offset <= range.end,
    );
    result += insideStagedRange ? replacement : staged.slice(start, offset);
  }

  // Some formatting edits depend on others outside the selected lines.
  if (result !== staged) {
    try {
      if (prettier.format(result, options) === formatted) {
        return result;
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return staged;
}

const originals = changedFiles();
for (const filepath of process.argv.slice(2)) {
  if (
    !lstatSync(filepath).isFile() ||
    prettier.getFileInfo.sync(filepath, { ignorePath: '.prettierignore' })
      .ignored
  ) {
    continue;
  }

  const path = relative(process.cwd(), filepath).split(sep).join('/');
  const originalPath = originals.get(path);
  const original =
    originalPath === undefined
      ? undefined
      : git('cat-file', 'blob', `HEAD:${originalPath}`);
  const staged = readFileSync(filepath, 'utf8');
  const config = prettier.resolveConfig.sync(filepath, { editorconfig: true });
  const formatted = formatChanges(original, staged, { ...config, filepath });
  if (formatted !== staged) {
    writeFileSync(filepath, formatted);
  }
}
