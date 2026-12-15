import { type ChangedFile, protectedChanges } from './protected-paths.js';

export interface ReviewChanges {
  end: string;
  changedFiles: ChangedFile[];
  addedLines: AddedLine[];
}

export interface AddedLine {
  path: string;
  line: number;
  text: string;
}

export interface ReviewEvidence {
  protectedChanges: ChangedFile[];
  disablingLines: AddedLine[];
}

export function reviewEvidenceOf({
  changedFiles,
  addedLines,
}: Omit<ReviewChanges, 'end'>): ReviewEvidence {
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
  '.skip(',
  '.skipIf(',
  '.only(',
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
 * `submit.skip` is someone else's name, not a switch. A marker that begins with a dot names a
 * member, so any receiver may stand before it; one that ends in a bracket needs nothing after it.
 */
const DISABLING_MARKER = new RegExp(DISABLING_MARKERS.map(wholeMarkerPattern).join('|'));

function wholeMarkerPattern(marker: string): string {
  const before = marker.startsWith('.') ? '' : '(?<![\\w$.])';
  const after = /[\w$]$/.test(marker) ? '(?![\\w$])' : '';
  return `${before}${escapedForRegExp(marker)}${after}`;
}

function escapedForRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
