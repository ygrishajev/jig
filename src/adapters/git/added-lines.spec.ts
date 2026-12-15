import { faker } from '@faker-js/faker';
import { Panic } from 'better-result';
import { describe, expect, it, vi } from 'vitest';

import { addedLinesBetween } from './added-lines.js';

const parseAddedLines = (diff: string) =>
  addedLinesBetween({ raw: () => Promise.resolve(diff) }, 'start', 'end');

describe('parseAddedLines', () => {
  it('numbers each added line in the new file, across hunks and ignoring deletions', async () => {
    const first = faker.lorem.word();
    const second = faker.lorem.word();
    const diff = [
      'diff --git a.ts a.ts',
      '--- a.ts',
      '+++ a.ts',
      '@@ -3 +3 @@',
      '-old',
      `+${first}`,
      '@@ -9,0 +10,2 @@',
      `+${second}`,
      '+',
    ].join('\n');

    expect(await parseAddedLines(diff)).toEqual([
      { path: 'a.ts', line: 3, text: first },
      { path: 'a.ts', line: 10, text: second },
      { path: 'a.ts', line: 11, text: '' },
    ]);
  });

  it('reads a hunk body that looks like a header or a file marker by its counts', async () => {
    const diff = [
      'diff --git a.ts a.ts',
      '+++ a.ts',
      '@@ -1,2 +1,2 @@',
      '-+++ b.ts',
      '-@@ -1 +1 @@',
      '++++ c.ts',
      '+@@ -1 +1 @@',
    ].join('\n');

    expect(await parseAddedLines(diff)).toEqual([
      { path: 'a.ts', line: 1, text: '+++ c.ts' },
      { path: 'a.ts', line: 2, text: '@@ -1 +1 @@' },
    ]);
  });

  it('adds nothing for a deleted file or a binary file', async () => {
    const diff = [
      'diff --git gone.ts gone.ts',
      '--- gone.ts',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-bye',
      'diff --git image.png image.png',
      'Binary files a/image.png and b/image.png differ',
    ].join('\n');

    expect(await parseAddedLines(diff)).toEqual([]);
  });

  it('drops the tab git adds after a path with a space', async () => {
    const diff = ['+++ my file.ts\t', '@@ -0,0 +1 @@', '+x'].join('\n');

    expect(await parseAddedLines(diff)).toEqual([{ path: 'my file.ts', line: 1, text: 'x' }]);
  });

  it('decodes a C-quoted path with octal bytes and simple escapes', async () => {
    const diff = ['+++ "caf\\303\\251\\t\\"q\\\\.ts"', '@@ -0,0 +1 @@', '+x'].join('\n');

    expect(await parseAddedLines(diff)).toEqual([{ path: 'café\t"q\\.ts', line: 1, text: 'x' }]);
  });

  it('panics on a hunk header it cannot read', async () => {
    await expect(parseAddedLines('+++ a.ts\n@@ nonsense @@')).rejects.toThrow(Panic);
  });
});

describe('addedLinesBetween', () => {
  it('parses a zero-context rename-aware diff between the two commits', async () => {
    const [start, end] = [faker.git.commitSha(), faker.git.commitSha()];
    const raw = vi.fn().mockResolvedValue('+++ a.ts\n@@ -0,0 +1 @@\n+x');

    const lines = await addedLinesBetween({ raw }, start, end);

    expect(raw).toHaveBeenCalledWith(['diff', '-M', '-U0', '--no-prefix', start, end]);
    expect(lines).toEqual([{ path: 'a.ts', line: 1, text: 'x' }]);
  });
});
