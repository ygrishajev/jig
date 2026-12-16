import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import { aRunState } from '../../tests/support/builders.js';
import { pullRequestBody } from './pull-request-body.js';

describe('pullRequestBody', () => {
  it.each([
    'close',
    'closes',
    'closed',
    'fix',
    'fixes',
    'fixed',
    'resolve',
    'resolves',
    'resolved',
  ])('removes a "%s" directive with its reference and keeps the rest of the line', (keyword) => {
    const { body, prose } = setup({ text: (n, words) => `${keyword} #${n} ${words}` });

    expect(body).toBe(prose);
  });

  it.each([
    ['a mixed-case keyword with a colon', (n: number) => `fIxEs: #${n}`, ''],
    ['a spaced colon', (n: number) => `Closes : #${n}.`, '.'],
    ['a cross-repository reference', (n: number) => `(Resolves octo-org/some.repo#${n})`, '()'],
    [
      'an issue URL',
      (n: number) => `Fixed https://github.com/octo/repo/issues/${n}, thanks`,
      ', thanks',
    ],
  ])('removes %s with its reference', (_case, directive, expected) => {
    const { body } = setup({ text: (n) => directive(n) });

    expect(body).toBe(expected);
  });

  it('removes every directive in the body, across lines', () => {
    const { body } = setup({
      text: (n) =>
        `Fixes #${n}\nSee notes; closes #${n + 1} today\n- RESOLVED: other/repo#${n + 2}`,
    });

    expect(body).toBe('\nSee notes; today\n- ');
  });

  it.each([
    ['prose without a reference', 'This fixes the parser and closes the file.'],
    ['a bare reference', 'See #12 and octo/repo#3.'],
    ['a keyword inside a longer word', 'prefixes #12, unfixes #4, fixesx #5, closes_ #6'],
    ['a keyword with no separator', 'closes#12'],
    ['a keyword on the line before its reference', 'closes\n#12'],
    ['a reference with no number', 'Fixes # and fixes octo/repo#'],
    ['a reference that runs on into a word', 'Fixes #12abc and closes #3_x'],
    [
      'a reference that runs on past a hyphen or dot',
      'Fixes #12-abc, closes #12.5, resolves a/b#3-x',
    ],
    ['an issue URL that runs on past a dot', 'Fixes https://github.com/octo/repo/issues/12.5'],
    ['a URL that runs on past the issue', 'Fixes https://github.com/octo/repo/issues/12/comments'],
    ['a URL that names no issue', 'Fixes https://github.com/octo/repo/pull/12'],
    ['an issue URL on another host', 'Fixes https://example.com/octo/repo/issues/12'],
  ])('leaves %s as written', (_case, text) => {
    expect(pullRequestBody(aRunState({ prDescription: text }))).toBe(text);
  });

  it('gives nothing before the run is described', () => {
    expect(pullRequestBody(aRunState({ prDescription: undefined }))).toBeUndefined();
  });

  function setup(input: { text: (issue: number, prose: string) => string }) {
    const issue = faker.number.int({ min: 1, max: 99_999 });
    const prose = faker.lorem.words();
    const body = pullRequestBody(aRunState({ prDescription: input.text(issue, prose) }));
    return { body, prose };
  }
});
