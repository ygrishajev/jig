import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import { addedLinesIn } from './patch.js';

describe('addedLinesIn', () => {
  it('numbers each added line from the start of its hunk in the destination file, skipping removed ones', () => {
    const path = `${faker.lorem.slug()}.ts`;
    const [kept, added, later] = [faker.lorem.word(), faker.lorem.word(), faker.lorem.word()];

    const lines = addedLinesIn(
      [
        `diff --git a/${path} b/${path}`,
        `--- a/${path}`,
        `+++ b/${path}`,
        '@@ -3,2 +3,3 @@',
        ` ${kept}`,
        `-${faker.lorem.word()}`,
        `+${added}`,
        `+${later}`,
        '',
      ].join('\n'),
    ).unwrap();

    expect(lines).toEqual([
      { path, line: 4, text: added },
      { path, line: 5, text: later },
    ]);
  });

  it('fails on a patch whose hunk does not hold the lines its header counts', () => {
    const path = `${faker.lorem.slug()}.ts`;

    const result = addedLinesIn(
      [`--- a/${path}`, `+++ b/${path}`, '@@ -0,0 +1,3 @@', `+${faker.lorem.word()}`, ''].join(
        '\n',
      ),
    );

    expect(result.isErr() && result.error._tag).toBe('GitCommandFailed');
  });

  it('fails on lines added to a file the patch names no destination for', () => {
    const result = addedLinesIn(
      ['--- /dev/null', '+++ /dev/null', '@@ -0,0 +1 @@', `+${faker.lorem.word()}`, ''].join('\n'),
    );

    expect(result.isErr() && result.error._tag).toBe('GitCommandFailed');
  });
});
