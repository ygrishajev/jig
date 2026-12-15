import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import type { ChangedFile } from './protected-paths.js';
import { type AddedLine, reviewEvidenceOf } from './review-evidence.js';

describe('reviewEvidenceOf', () => {
  it.each([
    ['a lint suppression for the next line', '// eslint-disable-next-line no-console'],
    ['a type-check suppression', '// @ts-expect-error the library types lag'],
    ['a whole-file type-check suppression', '// @ts-nocheck'],
    ['a skipped test', "it.skip('reports the change', async () => {"],
    ['a conditionally skipped test', "it.skipIf(isWindows)('reads the file', () => {"],
    ['a focused test', "describe.only('review', () => {"],
    ['an excluded test named by a variable', 'xit(testName, callback);'],
    ['an excluded suite named by a variable', 'xdescribe(suiteName, callback);'],
    ['a focused test named by a variable', 'fit(testName, callback);'],
    ['a skipped test on any receiver', "suite.skip('case', callback);"],
    ['a focused test on any receiver', "suite.only('case', callback);"],
    ['a mutation-testing exclusion', '// Stryker disable all'],
    ['a Python suppression', 'import os  # noqa: F401'],
  ])('reports an added line carrying %s at its destination path and line', (_kind, text) => {
    const { evidence, lineAt } = setup();
    const added = lineAt(text);

    expect(evidence([added]).disablingLines).toEqual([added]);
  });

  it.each([
    ['the start of the line', 'xit(testName, callback);'],
    ['a space', '  fit(testName, callback);'],
    ['a tab', '\txdescribe(suiteName, callback);'],
    ['an opening bracket', 'wrap(xit(testName, callback));'],
    ['a semicolon', 'setup();fit(testName, callback);'],
    ['a comment slash', '//@ts-nocheck'],
  ])('reports a marker that %s comes before', (_kind, text) => {
    const { evidence, lineAt } = setup();
    const added = lineAt(text);

    expect(evidence([added]).disablingLines).toEqual([added]);
  });

  it.each([
    ['a letter', 'benefit(person);'],
    ['a digit', 'v2xit(testName);'],
    ['an underscore', '_fit(testName);'],
    ['a dollar sign', '$xdescribe(suiteName);'],
    ['a dot', 'obj.fit(testName);'],
  ])('leaves alone a marker that %s comes before', (_kind, text) => {
    const { evidence, lineAt } = setup();

    expect(evidence([lineAt(text)]).disablingLines).toEqual([]);
  });

  it.each([
    ['a call ending in the letters of an excluded test', 'process.exit(1);'],
    ['a member ending in a skipped test', 'form.submit.skip = true;'],
    ['a longer name beginning with a marker', "const eslint-disabled = 'no';"],
  ])('leaves alone an added line with %s', (_kind, text) => {
    const { evidence, lineAt } = setup();

    expect(evidence([lineAt(text)]).disablingLines).toEqual([]);
  });

  it('reports a line once however many markers it carries', () => {
    const { evidence, lineAt } = setup();
    const added = lineAt('// @ts-ignore eslint-disable-line istanbul ignore next');

    expect(evidence([added]).disablingLines).toEqual([added]);
  });

  it('reports a marker in any file, documentation and configuration included', () => {
    const { evidence } = setup();
    const added = [
      'README.md',
      'docs/guide.md',
      'eslint.config.js',
      '.github/workflows/ci.yml',
    ].map((path) => ({
      path,
      line: faker.number.int({ min: 1, max: 900 }),
      text: '// eslint-disable',
    }));

    expect(evidence(added).disablingLines).toEqual(added);
  });

  it('keeps only the lines that carry a marker, in the order they came', () => {
    const { evidence, lineAt } = setup();
    const first = lineAt('/* eslint-disable */');
    const second = lineAt("test.skip('later', () => {});");

    const lines = [lineAt(faker.lorem.sentence()), first, lineAt('const x = 1;'), second];

    expect(evidence(lines).disablingLines).toEqual([first, second]);
  });

  it('carries the protected files among the changed ones', () => {
    const changedSpec: ChangedFile = { path: `${faker.lorem.slug()}.spec.ts`, kind: 'modified' };
    const source: ChangedFile = { path: `src/${faker.lorem.slug()}.ts`, kind: 'modified' };

    const evidence = reviewEvidenceOf({ changedFiles: [source, changedSpec], addedLines: [] });

    expect(evidence.protectedChanges).toEqual([changedSpec]);
  });

  function setup() {
    const lineAt = (text: string): AddedLine => ({
      path: `src/${faker.lorem.slug()}/${faker.lorem.slug()}.ts`,
      line: faker.number.int({ min: 1, max: 900 }),
      text,
    });
    const evidence = (addedLines: AddedLine[]) =>
      reviewEvidenceOf({ changedFiles: [], addedLines });
    return { evidence, lineAt };
  }
});
