import picomatch from 'picomatch';

/** A file the run branch changed, and how — a rename reports its new path. */
export interface ChangedFile {
  path: string;
  kind: ChangeKind;
}

/** How a file changed, as the branch's diff reports it. */
export type ChangeKind = 'added' | 'modified' | 'deleted' | 'renamed';

/** A line the run branch added, with the path and the 1-based line number it has at the branch tip. */
export interface AddedLine {
  path: string;
  line: number;
  text: string;
}

/** The changes among `changes` that touch a protected path. */
export function protectedChanges(changes: readonly ChangedFile[]): ChangedFile[] {
  return changes.filter(({ path, kind }) =>
    protectedMatchers.some(
      ({ flaggedWhen, isMatch }) =>
        isMatch(path) && (flaggedWhen === 'changed' || kind !== 'added'),
    ),
  );
}

/**
 * The paths a slice may not quietly weaken: touching the tests that already exist, or what
 * decides what gets checked, is flagged for review. A `notAdded` pattern welcomes a new file and
 * flags one that was already there; a `changed` pattern flags the file however it changed.
 */
const protectedPathPatterns = [
  { pattern: '**/*.spec.*', flaggedWhen: 'notAdded' },
  { pattern: '**/*.test.*', flaggedWhen: 'notAdded' },
  { pattern: '**/test/**', flaggedWhen: 'notAdded' },
  { pattern: '**/tests/**', flaggedWhen: 'notAdded' },
  { pattern: '**/__tests__/**', flaggedWhen: 'notAdded' },
  { pattern: '**/*.snap', flaggedWhen: 'notAdded' },
  { pattern: '**/__snapshots__/**', flaggedWhen: 'notAdded' },
  { pattern: '**/package.json', flaggedWhen: 'changed' },
  { pattern: '**/.eslintrc*', flaggedWhen: 'changed' },
  { pattern: '**/eslint.config.*', flaggedWhen: 'changed' },
  { pattern: '**/.prettierrc*', flaggedWhen: 'changed' },
  { pattern: '**/prettier.config.*', flaggedWhen: 'changed' },
  { pattern: '**/tsconfig*.json', flaggedWhen: 'changed' },
  { pattern: '**/biome.json*', flaggedWhen: 'changed' },
  { pattern: '**/vitest.*', flaggedWhen: 'changed' },
  { pattern: '**/jest.config.*', flaggedWhen: 'changed' },
  { pattern: '**/stryker.conf.*', flaggedWhen: 'changed' },
  { pattern: '**/.dependency-cruiser.*', flaggedWhen: 'changed' },
  { pattern: '.github/workflows/**', flaggedWhen: 'changed' },
  { pattern: '.husky/**', flaggedWhen: 'changed' },
] as const;

const protectedMatchers = protectedPathPatterns.map(({ pattern, flaggedWhen }) => ({
  flaggedWhen,
  isMatch: picomatch(pattern, { dot: true }),
}));

/** The lines among `lines` that switch a check off: a disabled lint rule, a skipped type check or a focused or skipped test. */
export function switchedOffChecks(lines: readonly AddedLine[]): AddedLine[] {
  return lines.filter(
    ({ text }) =>
      switchOffTokens.some((token) => text.includes(token)) || bareSkippedTestCall.test(text),
  );
}

const switchOffTokens = [
  'eslint-disable',
  '@ts-ignore',
  '@ts-expect-error',
  '@ts-nocheck',
  '.skip(',
  '.only(',
  'Stryker disable',
];

/** `xit(`, `xdescribe(` and `fit(` called on their own, not as the tail of another name or a member. */
const bareSkippedTestCall = /(?<![\w$.])(?:xit|xdescribe|fit)\s*\(/;

/** The paths among `paths` jig never pushes for review: GitHub would run them before anyone read them. */
export function unpublishablePaths(paths: readonly string[]): string[] {
  return paths.filter((path) => path.startsWith(WORKFLOW_DIRECTORY));
}

/** GitHub runs workflows from this directory only. */
const WORKFLOW_DIRECTORY = '.github/workflows/';
