import { panic } from 'better-result';

import type { AddedLine } from '../../domain/protected-paths.js';

/**
 * The added lines of a zero-context diff, each with its line number in the new file. Deletions,
 * binary files and files that no longer exist add nothing; a hunk header it cannot read is a bug.
 */
export async function addedLinesBetween(
  git: { raw(args: string[]): Promise<string> },
  start: string,
  end: string,
): Promise<AddedLine[]> {
  return parseAddedLines(await git.raw(['diff', '-M', '-U0', '--no-prefix', start, end]));
}

function parseAddedLines(diff: string): AddedLine[] {
  const lines = diff.split('\n');
  const added: AddedLine[] = [];
  let path: string | undefined;
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at];
    if (line.startsWith('diff --git ')) path = undefined;
    else if (line.startsWith('+++ ')) path = pathOfDiffHeader(line.slice('+++ '.length));
    else if (line.startsWith('@@')) {
      const hunk = readHunk(lines, at);
      const file = path;
      if (file !== undefined)
        added.push(...hunk.added.map((addition) => ({ path: file, ...addition })));
      at = hunk.last;
    }
  }
  return added;
}

/** The path a `+++` header names; undefined for a deleted file. A path with a space is followed by a tab. */
function pathOfDiffHeader(header: string): string | undefined {
  const raw = header.replace(/\t.*$/, '');
  if (raw === '/dev/null') return undefined;
  return raw.startsWith('"') ? unquoteCEscapedPath(raw) : raw;
}

/** Decodes the C-style quoting git applies to a path with special or non-ASCII characters. */
function unquoteCEscapedPath(quoted: string): string {
  const bytes: number[] = [];
  const body = quoted.slice(1, -1);
  for (let at = 0; at < body.length; at++) {
    if (body[at] !== '\\') {
      bytes.push(...Buffer.from(body[at], 'utf-8'));
      continue;
    }
    const octal = /^[0-3][0-7]{2}/.exec(body.slice(at + 1))?.[0];
    if (octal) {
      bytes.push(parseInt(octal, 8));
      at += 3;
    } else {
      at++;
      bytes.push(SIMPLE_ESCAPES[body[at]] ?? body.charCodeAt(at));
    }
  }
  return Buffer.from(bytes).toString('utf-8');
}

const SIMPLE_ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };

/** Reads the hunk whose header is at `headerAt`, up to the line that closes the counts the header gives. */
function readHunk(
  lines: string[],
  headerAt: number,
): { added: { line: number; text: string }[]; last: number } {
  const header = HUNK_HEADER.exec(lines[headerAt]);
  if (!header) panic(`Unreadable hunk header in git diff: ${lines[headerAt]}`);
  let oldRemaining = Number(header[1] ?? 1);
  let newRemaining = Number(header[3] ?? 1);
  let line = Number(header[2]);
  const added: { line: number; text: string }[] = [];
  let last = headerAt;
  while ((oldRemaining > 0 || newRemaining > 0) && last + 1 < lines.length) {
    last++;
    const body = lines[last];
    if (body.startsWith('+')) {
      added.push({ line: line++, text: body.slice(1) });
      newRemaining--;
    } else if (body.startsWith('-')) oldRemaining--;
  }
  return { added, last };
}

const HUNK_HEADER = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
