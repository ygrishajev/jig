import { faker } from '@faker-js/faker';
import { Panic } from 'better-result';
import { describe, expect, it } from 'vitest';

import { parseAddedLines } from './added-lines.js';

describe('parseAddedLines', () => {
  it('numbers each added line in the new file, across hunks and ignoring deletions', () => {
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

    expect(parseAddedLines(diff)).toEqual([
      { path: 'a.ts', line: 3, text: first },
      { path: 'a.ts', line: 10, text: second },
      { path: 'a.ts', line: 11, text: '' },
    ]);
  });

  it('reads a hunk body that looks like a header or a file marker by its counts', () => {
    const diff = [
      'diff --git a.ts a.ts',
      '+++ a.ts',
      '@@ -1,2 +1,2 @@',
      '-+++ b.ts',
      '-@@ -1 +1 @@',
      '++++ c.ts',
      '+@@ -1 +1 @@',
    ].join('\n');

    expect(parseAddedLines(diff)).toEqual([
      { path: 'a.ts', line: 1, text: '+++ c.ts' },
      { path: 'a.ts', line: 2, text: '@@ -1 +1 @@' },
    ]);
  });

  it('adds nothing for a deleted file or a binary file', () => {
    const diff = [
      'diff --git gone.ts gone.ts',
      '--- gone.ts',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-bye',
      'diff --git image.png image.png',
      'Binary files a/image.png and b/image.png differ',
    ].join('\n');

    expect(parseAddedLines(diff)).toEqual([]);
  });

  it('drops the tab git adds after a path with a space', () => {
    const diff = ['+++ my file.ts\t', '@@ -0,0 +1 @@', '+x'].join('\n');

    expect(parseAddedLines(diff)).toEqual([{ path: 'my file.ts', line: 1, text: 'x' }]);
  });

  it('decodes a C-quoted path with octal bytes and simple escapes', () => {
    const diff = ['+++ "caf\\303\\251\\t\\"q\\\\.ts"', '@@ -0,0 +1 @@', '+x'].join('\n');

    expect(parseAddedLines(diff)).toEqual([{ path: 'café\t"q\\.ts', line: 1, text: 'x' }]);
  });

  it('panics on a hunk header it cannot read', () => {
    expect(() => parseAddedLines('+++ a.ts\n@@ nonsense @@')).toThrow(Panic);
  });
});
