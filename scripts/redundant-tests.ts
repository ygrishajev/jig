import { Result, TaggedError } from 'better-result';
import { execa } from 'execa';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import picomatch from 'picomatch';
import { z } from 'zod';

import { withErrorHandling } from '../src/cli/with-error-handling.js';
import { messageOf } from '../src/failures/messages.js';

export class RedundancyCheckFailed extends TaggedError('RedundancyCheckFailed')<{
  message: string;
}> {}

export interface TestReference {
  file: string;
  name: string;
}

export interface TestRedundancy {
  killingNothing: TestReference[];
  killingOnlyShared: TestReference[];
}

/** The branch a change is compared with: everything since it forked, committed or not. */
const BASE_BRANCH = 'main';
const STRYKER_CONFIG = 'stryker.conf.json';
/** Stryker's default `jsonReporter.fileName`, which `stryker.conf.json` leaves unset. */
const MUTATION_REPORT = 'reports/mutation/mutation.json';
/** A changed unit spec selects the source beside it; integration specs never run under mutation. */
const UNIT_SPEC_SUFFIX = /(?<!\.integration)\.spec\.ts$/;

const strykerConfigSchema = z.object({ mutate: z.array(z.string()) });
const mutationReportSchema = z.object({
  files: z.record(
    z.object({
      mutants: z.array(
        z.object({
          status: z.string(),
          killedBy: z.array(z.string()).optional(),
          coveredBy: z.array(z.string()).optional(),
        }),
      ),
    }),
  ),
  testFiles: z.record(z.object({ tests: z.array(z.object({ id: z.string(), name: z.string() })) })),
});
export type MutationReport = z.infer<typeof mutationReportSchema>;

const reportRedundantTests = withErrorHandling(() =>
  Result.gen(async function* () {
    const changedPaths = yield* Result.await(pathsChangedOnBranch());
    const mutatePatterns = yield* Result.await(strykerMutatePatterns());
    const sources = sourcesToMutate(changedPaths, mutatePatterns, existsSync);
    if (!sources.length) {
      console.log(`No source eligible for mutation changed since ${BASE_BRANCH}.`);
      return Result.ok();
    }
    console.log(`Mutating ${sources.length} changed sources: ${sources.join(', ')}`);
    yield* Result.await(runStryker(sources));
    const report = yield* Result.await(mutationReport());
    console.log(formatRedundancy(classifyTests(report)));
    return Result.ok();
  }),
);

function pathsChangedOnBranch(): Promise<Result<string[], RedundancyCheckFailed>> {
  return Result.gen(async function* () {
    const base = yield* Result.await(git(['merge-base', BASE_BRANCH, 'HEAD']));
    const changed = yield* Result.await(
      git(['diff', '-z', '--name-only', '--diff-filter=d', base]),
    );
    const untracked = yield* Result.await(
      git(['ls-files', '-z', '--others', '--exclude-standard']),
    );
    return Result.ok([...nulSeparated(changed), ...nulSeparated(untracked)]);
  });
}

function git(args: string[]): Promise<Result<string, RedundancyCheckFailed>> {
  return Result.tryPromise({
    try: async () => (await execa('git', args)).stdout,
    catch: (cause) => new RedundancyCheckFailed({ message: messageOf(cause) }),
  });
}

/** `-z` output: paths verbatim, where line output would quote unusual characters. */
function nulSeparated(output: string): string[] {
  return output.split('\0').filter(Boolean);
}

async function strykerMutatePatterns(): Promise<Result<string[], RedundancyCheckFailed>> {
  const config = await readJson(STRYKER_CONFIG, strykerConfigSchema);
  return config.map(({ mutate }) => mutate);
}

function readJson<T>(
  path: string,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
): Promise<Result<T, RedundancyCheckFailed>> {
  return Result.tryPromise({
    try: async () => schema.parse(JSON.parse(await readFile(path, 'utf8'))),
    catch: (cause) =>
      new RedundancyCheckFailed({ message: `Cannot read ${path}: ${messageOf(cause)}` }),
  });
}

/** Changed paths that Stryker would mutate, a changed unit spec standing for its source. */
export function sourcesToMutate(
  changedPaths: string[],
  mutatePatterns: string[],
  isFile: (path: string) => boolean,
): string[] {
  const isMutated = mutationScope(mutatePatterns);
  const candidates = new Set(changedPaths.map((path) => path.replace(UNIT_SPEC_SUFFIX, '.ts')));
  return [...candidates].filter((path) => isMutated(path) && isFile(path)).sort();
}

/** Stryker's `mutate` list: a path matches an included pattern and no `!`-excluded one. */
function mutationScope(patterns: string[]): (path: string) => boolean {
  const excluded = patterns.filter((pattern) => pattern.startsWith('!'));
  const included = patterns.filter((pattern) => !pattern.startsWith('!'));
  const isIncluded = picomatch(included);
  const isExcluded = picomatch(excluded.map((pattern) => pattern.slice(1)));
  return (path) => isIncluded(path) && !isExcluded(path);
}

/** Every covering test runs against every mutant (`--disableBail`), so `killedBy` is complete. */
function runStryker(sources: string[]): Promise<Result<void, RedundancyCheckFailed>> {
  return Result.tryPromise({
    try: async () => {
      await execa(
        'npx',
        [
          'stryker',
          'run',
          '--mutate',
          sources.join(','),
          '--disableBail',
          '--reporters',
          'json,progress',
        ],
        { stdio: 'inherit' },
      );
    },
    catch: (cause) => new RedundancyCheckFailed({ message: `Stryker failed: ${messageOf(cause)}` }),
  });
}

function mutationReport(): Promise<Result<MutationReport, RedundancyCheckFailed>> {
  return readJson(MUTATION_REPORT, mutationReportSchema);
}

/**
 * Among the tests that reach a mutated source: those that kill none of its mutants, and those
 * whose every kill another test also makes.
 */
export function classifyTests(report: MutationReport): TestRedundancy {
  const mutants = Object.values(report.files).flatMap(({ mutants }) => mutants);
  const killerSets = mutants
    .filter(({ status }) => status === 'Killed')
    .map(({ killedBy = [] }) => new Set(killedBy));
  const killers = new Set(killerSets.flatMap((ids) => [...ids]));
  const soleKillers = new Set(killerSets.flatMap((ids) => (ids.size === 1 ? [...ids] : [])));
  const reaching = new Set(
    mutants.flatMap(({ killedBy = [], coveredBy = [] }) => [...killedBy, ...coveredBy]),
  );
  const tests = Object.entries(report.testFiles)
    .flatMap(([file, { tests }]) => tests.map((test) => ({ ...test, file })))
    .filter((test) => reaching.has(test.id))
    .sort(
      (left, right) => left.file.localeCompare(right.file) || left.name.localeCompare(right.name),
    );
  return {
    killingNothing: tests.filter(({ id }) => !killers.has(id)).map(toReference),
    killingOnlyShared: tests
      .filter(({ id }) => killers.has(id) && !soleKillers.has(id))
      .map(toReference),
  };
}

function toReference({ file, name }: TestReference): TestReference {
  return { file, name };
}

function formatRedundancy({ killingNothing, killingOnlyShared }: TestRedundancy): string {
  return [
    formatGroup('Tests that kill no mutant', killingNothing),
    formatGroup('Tests whose every kill another test also makes', killingOnlyShared),
  ].join('\n\n');
}

function formatGroup(title: string, tests: TestReference[]): string {
  const entries = tests.length ? tests.map(({ file, name }) => `  ${file}: ${name}`) : ['  none'];
  return [`${title} (${tests.length}):`, ...entries].join('\n');
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && import.meta.url === pathToFileURL(entry).href;
}

if (isEntryPoint()) await reportRedundantTests();
