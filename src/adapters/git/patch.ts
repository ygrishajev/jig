import { Result } from 'better-result';
import { parsePatch, type StructuredPatch, type StructuredPatchHunk } from 'diff';

import type { AddedLine } from '../../domain/review-evidence.js';
import { messageOf } from '../../failures/messages.js';
import { GitCommandFailed } from '../../ports/git-failures.js';

/** The lines a `git diff` patch printed in `PATCH_FORMAT` adds, each at its destination path and one-based line number. */
export function addedLinesIn(patch: string): Result<AddedLine[], GitCommandFailed> {
  return Result.try({
    try: () => parsePatch(patch),
    catch: (cause) => unreadablePatch(messageOf(cause)),
  }).andThen((files) => Result.all(files.map(addedLinesOfFile)).map((lines) => lines.flat()));
}

function unreadablePatch(reason: string): GitCommandFailed {
  return new GitCommandFailed({
    message: `jig cannot read the patch git diff printed: ${reason}`,
    command: 'git diff',
    output: reason,
  });
}

function addedLinesOfFile({
  newFileName,
  hunks,
}: StructuredPatch): Result<AddedLine[], GitCommandFailed> {
  const added = hunks.flatMap(addedLinesOfHunk);
  if (added.length === 0) return Result.ok([]);
  if (!newFileName?.startsWith(DESTINATION_PREFIX)) {
    return Result.err(
      unreadablePatch(`lines were added to a file with no destination: ${newFileName}`),
    );
  }
  const path = newFileName.slice(DESTINATION_PREFIX.length);
  return Result.ok(added.map(({ line, text }) => ({ path, line, text })));
}

function addedLinesOfHunk({ newStart, lines }: StructuredPatchHunk): Omit<AddedLine, 'path'>[] {
  const added: Omit<AddedLine, 'path'>[] = [];
  let line = newStart;
  for (const change of lines) {
    if (change.startsWith('+')) added.push({ line, text: change.slice(1) });
    if (change.startsWith('+') || change.startsWith(' ')) line += 1;
  }
  return added;
}

const DESTINATION_PREFIX = 'b/';

/**
 * How `addedLinesIn` needs its patch printed: no context lines, and prefixes named outright so a
 * repository's own `diff.noprefix` or `diff.mnemonicPrefix` cannot change them.
 */
export const PATCH_FORMAT = ['--unified=0', '--src-prefix=a/', '--dst-prefix=b/'] as const;
