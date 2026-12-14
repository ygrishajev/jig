import { Result, TaggedError } from 'better-result';
import { execa } from 'execa';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import picomatch from 'picomatch';
import { z } from 'zod';

import { withErrorHandling } from '../src/cli/with-error-handling.js';
import { messageOf } from '../src/failures/messages.js';

class RedundancyCheckFailed extends TaggedError('RedundancyCheckFailed')<{ message: string }> {}

type TestCase = Record<'id' | 'file' | 'name', string>;
type Outcome<T> = Promise<Result<T, RedundancyCheckFailed>>;

const BASE_BRANCH = 'main';
/** Stryker's default `jsonReporter.fileName`, which `stryker.conf.json` leaves unset. */
const MUTATION_REPORT = 'reports/mutation/mutation.json';
/** A changed unit spec selects the source beside it; integration specs never run under mutation. */
const UNIT_SPEC_SUFFIX = /(?<!\.integration)\.spec\.ts$/;
/** `--disableBail` runs every covering test against every mutant, so `killedBy` is complete. */
const STRYKER_OPTIONS = ['--disableBail', '--reporters', 'json,progress'];

const ids = z.array(z.string()).optional();
const mutationReportSchema = z.object({
  files: z.record(
    z.object({ mutants: z.array(z.object({ status: z.string(), killedBy: ids, coveredBy: ids })) }),
  ),
  testFiles: z.record(z.object({ tests: z.array(z.object({ id: z.string(), name: z.string() })) })),
});
export type MutationReport = z.infer<typeof mutationReportSchema>;

const reportRedundantTests = withErrorHandling(() =>
  Result.gen(async function* () {
    const changed = yield* Result.await(pathsChangedOnBranch());
    const config = z.object({ mutate: z.array(z.string()) });
    const { mutate } = yield* Result.await(readJson('stryker.conf.json', config));
    const sources = sourcesToMutate(changed, mutate, existsSync);
    if (!sources.length) {
      console.log(`No source eligible for mutation changed since ${BASE_BRANCH}.`);
      return Result.ok();
    }
    console.log(`Mutating ${sources.length} changed sources: ${sources.join(', ')}`);
    const args = ['stryker', 'run', '--mutate', sources.join(','), ...STRYKER_OPTIONS];
    yield* Result.await(attempt('Stryker failed', () => execa('npx', args, { stdio: 'inherit' })));
    const report = yield* Result.await(readJson(MUTATION_REPORT, mutationReportSchema));
    const { killingNothing, killingOnlyShared } = classifyTests(report);
    console.log(formatGroup('Tests that kill no mutant', killingNothing));
    console.log(formatGroup('Tests whose every kill another test also makes', killingOnlyShared));
    return Result.ok();
  }),
);

function attempt<T>(what: string, work: () => Promise<T>): Outcome<T> {
  return Result.tryPromise({
    try: work,
    catch: (cause) => new RedundancyCheckFailed({ message: `${what}: ${messageOf(cause)}` }),
  });
}

/** `-z` keeps paths verbatim, where line output would quote unusual characters. */
function pathsChangedOnBranch(): Outcome<string[]> {
  const git = (...args: string[]): Outcome<string> =>
    attempt(`git ${args.join(' ')} failed`, async () => (await execa('git', args)).stdout);
  return Result.gen(async function* () {
    const base = yield* Result.await(git('merge-base', BASE_BRANCH, 'HEAD'));
    const changed = yield* Result.await(git('diff', '-z', '--name-only', '--diff-filter=d', base));
    const untracked = yield* Result.await(git('ls-files', '-z', '--others', '--exclude-standard'));
    return Result.ok(`${changed}\0${untracked}`.split('\0').filter(Boolean));
  });
}

function readJson<T>(path: string, schema: z.ZodType<T>): Outcome<T> {
  return attempt(`Cannot read ${path}`, async () =>
    schema.parse(JSON.parse(await readFile(path, 'utf8'))),
  );
}

export function sourcesToMutate(
  changedPaths: string[],
  mutatePatterns: string[],
  isFile: (path: string) => boolean,
): string[] {
  const negated = (pattern: string): boolean => pattern.startsWith('!');
  const ignore = mutatePatterns.filter(negated).map((pattern) => pattern.slice(1));
  const included = mutatePatterns.filter((pattern) => !negated(pattern));
  const isMutated = picomatch(included, { ignore });
  const candidates = new Set(changedPaths.map((path) => path.replace(UNIT_SPEC_SUFFIX, '.ts')));
  return [...candidates].filter((path) => isMutated(path) && isFile(path)).sort();
}

export function classifyTests(
  report: MutationReport,
): Record<'killingNothing' | 'killingOnlyShared', TestCase[]> {
  const mutants = Object.values(report.files).flatMap(({ mutants }) => mutants);
  const reaching = new Set(
    mutants.flatMap(({ killedBy = [], coveredBy = [] }) => [...killedBy, ...coveredBy]),
  );
  const killerSets = mutants
    .filter(({ status }) => status === 'Killed')
    .map(({ killedBy = [] }) => new Set(killedBy));
  const killsOf = (id: string): Set<string>[] => killerSets.filter((killers) => killers.has(id));
  const tests = Object.entries(report.testFiles)
    .flatMap(([file, { tests }]) => tests.map((test) => ({ ...test, file })))
    .filter(({ id }) => reaching.has(id))
    .sort((a, b) => a.file.localeCompare(b.file) || a.name.localeCompare(b.name));
  return {
    killingNothing: tests.filter(({ id }) => !killsOf(id).length),
    killingOnlyShared: tests.filter(
      ({ id }) => killsOf(id).length > 0 && killsOf(id).every(({ size }) => size > 1),
    ),
  };
}

function formatGroup(title: string, tests: TestCase[]): string {
  const entries = tests.length ? tests.map(({ file, name }) => `  ${file}: ${name}`) : ['  none'];
  return [`${title} (${tests.length}):`, ...entries, ''].join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await reportRedundantTests();
