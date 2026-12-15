import { type ChangedFile, protectedChanges } from './protected-paths.js';

/** Everything the commits under review changed: each file and how, and every line they added. */
export interface ReviewChanges {
  changedFiles: ChangedFile[];
  addedLines: AddedLine[];
}

/** A line the reviewed commits added, where it stands after them: its file, its one-based number and its exact text. */
export interface AddedLine {
  path: string;
  line: number;
  text: string;
}

/** What a reviewer must look at closely: protected files touched, and added lines that switch a check off. */
export interface ReviewEvidence {
  protectedChanges: ChangedFile[];
  disablingLines: AddedLine[];
}

export function reviewEvidenceOf({ changedFiles, addedLines }: ReviewChanges): ReviewEvidence {
  return {
    protectedChanges: protectedChanges(changedFiles),
    disablingLines: addedLines.filter(({ text }) => DISABLING_MARKER.test(text)),
  };
}

/**
 * Text that switches a check off where it appears: a lint, type or coverage suppression, or a
 * skipped or focused test. Any file may carry one, so no path is exempt.
 */
const DISABLING_MARKERS = [
  'eslint-disable',
  'oxlint-disable',
  'stylelint-disable',
  'biome-ignore',
  'deno-lint-ignore',
  'prettier-ignore',
  'jscpd:ignore-start',
  'secretlint-disable',
  '@ts-ignore',
  '@ts-expect-error',
  '@ts-nocheck',
  'istanbul ignore',
  'c8 ignore',
  'v8 ignore',
  'Stryker disable',
  'it.skip',
  'it.skipIf',
  'it.only',
  'test.skip',
  'test.skipIf',
  'test.only',
  'describe.skip',
  'describe.skipIf',
  'describe.only',
  'xit(',
  'xtest(',
  'xdescribe(',
  'fit(',
  'fdescribe(',
  'noqa',
  'type: ignore',
  'pyright: ignore',
  'pylint: disable',
  'pragma: no cover',
  'pytest.mark.skip',
  'pytest.mark.skipif',
  'pytest.mark.xfail',
  'unittest.skip',
  'nosec',
  'NOLINT',
  'NOLINTNEXTLINE',
  'nolint',
  'rubocop:disable',
  '#[allow(',
  '@SuppressWarnings',
  '@Disabled',
  '@Ignore',
  '@phpstan-ignore',
  '@psalm-suppress',
  'noinspection',
] as const;

/**
 * A marker counts only as a whole identifier: `xit(` inside `process.exit(` or `it.skip` inside
 * `submit.skip` is someone else's name, not a switch.
 */
const DISABLING_MARKER = new RegExp(
  `(?<![\\w$.])(?:${DISABLING_MARKERS.map(escapedForRegExp).join('|')})(?![\\w$])`,
);

function escapedForRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
