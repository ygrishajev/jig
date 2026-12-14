import { Result, TaggedError } from 'better-result';
import { execa } from 'execa';
import { access, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import picomatch from 'picomatch';
import { simpleGit } from 'simple-git';
import { z } from 'zod';

import { withErrorHandling } from '../src/cli/with-error-handling.js';
import { messageOf } from '../src/failures/messages.js';

/** Stryker's default JSON report path; `stryker.conf.json` does not override it. */
const REPORT_PATH = 'reports/mutation/mutation.json';
const STRYKER_CONFIG_PATH = 'stryker.conf.json';
/** The branch's changes are measured from where it left the local main branch. */
const MAIN_BRANCH = 'main';

export class GitCommandFailed extends TaggedError('GitCommandFailed')<{ message: string }> {}
export class StrykerConfigInvalid extends TaggedError('StrykerConfigInvalid')<{
  message: string;
}> {}
export class FileCheckFailed extends TaggedError('FileCheckFailed')<{ message: string }> {}
export class ReportRemovalFailed extends TaggedError('ReportRemovalFailed')<{ message: string }> {}
export class StrykerRunFailed extends TaggedError('StrykerRunFailed')<{ message: string }> {}
export class ReportInvalid extends TaggedError('ReportInvalid')<{ message: string }> {}

export type RedundancyFailure =
  | GitCommandFailed
  | StrykerConfigInvalid
  | FileCheckFailed
  | ReportRemovalFailed
  | StrykerRunFailed
  | ReportInvalid;

const strykerConfigSchema = z.object({ mutate: z.array(z.string()) });

const mutantSchema = z.object({
  id: z.string(),
  status: z.string(),
  coveredBy: z.array(z.string()).optional(),
  killedBy: z.array(z.string()).optional(),
});
const testSchema = z.object({ id: z.string(), name: z.string() });

export const mutationReportSchema = z
  .object({
    files: z.record(z.object({ mutants: z.array(mutantSchema) })),
    testFiles: z.record(z.object({ tests: z.array(testSchema) })).default({}),
  })
  .superRefine((report, context) => {
    const knownIds = new Set(
      Object.values(report.testFiles).flatMap(({ tests }) => tests.map(({ id }) => id)),
    );
    const unresolved = Object.values(report.files)
      .flatMap(({ mutants }) => mutants)
      .flatMap(({ coveredBy = [], killedBy = [] }) => [...coveredBy, ...killedBy])
      .filter((id) => !knownIds.has(id));
    if (unresolved.length === 0) return;
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Mutants reference tests the report does not define: ${[...new Set(unresolved)].join(', ')}`,
    });
  });

export type MutationReport = z.infer<typeof mutationReportSchema>;
type Mutant = MutationReport['files'][string]['mutants'][number];

export interface TestEvidence {
  id: string;
  name: string;
  path: string;
  kills: number;
  uniqueKills: number;
}

export interface RedundancyFindings {
  /** Tests that cover a selected mutant yet kill none. */
  killNothing: TestEvidence[];
  /** Tests that kill selected mutants, every one of which another test also kills. */
  onlySharedKills: TestEvidence[];
}

export type RedundancyOutcome =
  | { kind: 'nothingSelected' }
  | { kind: 'analysed'; sources: string[]; findings: RedundancyFindings };

/** What the command needs from Git, the file system and Stryker. */
export interface RedundancyBoundaries {
  branchPaths(): Promise<Result<string[], GitCommandFailed>>;
  mutatePatterns(): Promise<Result<string[], StrykerConfigInvalid>>;
  existingPaths(paths: string[]): Promise<Result<string[], FileCheckFailed>>;
  removeReport(): Promise<Result<void, ReportRemovalFailed>>;
  runStryker(sources: string[]): Promise<Result<void, StrykerRunFailed>>;
  readReport(): Promise<Result<MutationReport, ReportInvalid>>;
}

export async function findRedundantTests(
  boundaries: RedundancyBoundaries,
): Promise<Result<RedundancyOutcome, RedundancyFailure>> {
  return Result.gen(async function* () {
    const sources = yield* Result.await(selectedSources(boundaries));
    if (sources.length === 0) return Result.ok({ kind: 'nothingSelected' as const });
    yield* Result.await(boundaries.removeReport());
    yield* Result.await(boundaries.runStryker(sources));
    const report = yield* Result.await(boundaries.readReport());
    return Result.ok({
      kind: 'analysed' as const,
      sources,
      findings: analyseRedundancy(report, sources),
    });
  });
}

async function selectedSources(
  boundaries: RedundancyBoundaries,
): Promise<Result<string[], GitCommandFailed | StrykerConfigInvalid | FileCheckFailed>> {
  return Result.gen(async function* () {
    const paths = yield* Result.await(boundaries.branchPaths());
    const patterns = yield* Result.await(boundaries.mutatePatterns());
    const siblings = yield* Result.await(boundaries.existingPaths(specSiblings(paths)));
    return Result.ok(mutatedSources([...paths, ...siblings], patterns));
  });
}

/** The source beside each changed unit spec: `a/b.spec.ts` → `a/b.ts`. */
export function specSiblings(paths: string[]): string[] {
  return paths
    .filter((path) => path.endsWith('.spec.ts') && !path.endsWith('.integration.spec.ts'))
    .map((path) => `${path.slice(0, -'.spec.ts'.length)}.ts`);
}

/** Stryker's `mutate` list: plain globs select, `!`-prefixed globs exclude. */
export function mutatedSources(paths: string[], mutatePatterns: string[]): string[] {
  const excluded = mutatePatterns
    .filter((pattern) => pattern.startsWith('!'))
    .map((pattern) => pattern.slice(1));
  const included = mutatePatterns.filter((pattern) => !pattern.startsWith('!'));
  const isMutated = picomatch(included, { ignore: excluded });
  return [...new Set(paths.filter((path) => isMutated(path)))].sort();
}

export function analyseRedundancy(report: MutationReport, sources: string[]): RedundancyFindings {
  const mutants = sources.flatMap((source) => report.files[source]?.mutants ?? []);
  const evidence = coveringTests(report, mutants);
  for (const mutant of mutants.filter(({ status }) => status === 'Killed')) {
    const killers = new Set(mutant.killedBy);
    for (const killer of killers) {
      const test = evidence.get(killer);
      if (!test) continue;
      test.kills += 1;
      if (killers.size === 1) test.uniqueKills += 1;
    }
  }
  const tests = [...evidence.values()].sort(byPathThenName);
  return {
    killNothing: tests.filter(({ kills }) => kills === 0),
    onlySharedKills: tests.filter(({ kills, uniqueKills }) => kills > 0 && uniqueKills === 0),
  };
}

function coveringTests(report: MutationReport, mutants: Mutant[]): Map<string, TestEvidence> {
  const covering = new Set(mutants.flatMap(({ coveredBy = [] }) => coveredBy));
  return new Map(
    Object.entries(report.testFiles).flatMap(([path, { tests }]) =>
      tests
        .filter(({ id }) => covering.has(id))
        .map(({ id, name }) => [id, { id, name, path, kills: 0, uniqueKills: 0 }] as const),
    ),
  );
}

function byPathThenName(left: TestEvidence, right: TestEvidence): number {
  return left.path.localeCompare(right.path) || left.name.localeCompare(right.name);
}

export function renderOutcome(outcome: RedundancyOutcome): string {
  if (outcome.kind === 'nothingSelected') {
    return 'No mutated sources changed on this branch; nothing to analyse.';
  }
  const { sources, findings } = outcome;
  return [
    `Analysed ${sources.length} source${sources.length === 1 ? '' : 's'}: ${sources.join(', ')}`,
    '',
    renderGroup('Covered tests that kill no mutant', findings.killNothing),
    '',
    renderGroup('Tests whose every kill another test shares', findings.onlySharedKills),
    '',
    'Advisory only: each listed test is a candidate to review, not to delete unread.',
  ].join('\n');
}

function renderGroup(title: string, tests: TestEvidence[]): string {
  if (tests.length === 0) return `${title}: none`;
  return [
    `${title} (${tests.length}):`,
    ...tests.map(
      ({ path, name, kills, uniqueKills }) =>
        `  ${path} › ${name} (kills ${kills}, unique ${uniqueKills})`,
    ),
  ].join('\n');
}

export function repositoryBoundaries(repoRoot: string): RedundancyBoundaries {
  const git = simpleGit(repoRoot);
  const gitOutput = (args: string[]): Promise<Result<string, GitCommandFailed>> =>
    Result.tryPromise({
      try: () => git.raw(args),
      catch: (cause) =>
        new GitCommandFailed({ message: `git ${args.join(' ')} failed: ${messageOf(cause)}` }),
    });
  return {
    branchPaths: () =>
      Result.gen(async function* () {
        const base = (yield* Result.await(gitOutput(['merge-base', MAIN_BRANCH, 'HEAD']))).trim();
        const changed = yield* Result.await(
          gitOutput(['diff', '-z', '--name-only', '--diff-filter=d', base, '--']),
        );
        const untracked = yield* Result.await(
          gitOutput(['ls-files', '-z', '--others', '--exclude-standard']),
        );
        return Result.ok([...nulSeparated(changed), ...nulSeparated(untracked)]);
      }),
    mutatePatterns: () => readMutatePatterns(repoRoot),
    existingPaths: (paths) => existingPaths(repoRoot, paths),
    removeReport: () =>
      Result.tryPromise({
        try: () => rm(join(repoRoot, REPORT_PATH), { force: true }),
        catch: (cause) =>
          new ReportRemovalFailed({
            message: `Cannot remove the previous ${REPORT_PATH}: ${messageOf(cause)}`,
          }),
      }),
    runStryker: (sources) => runStryker(repoRoot, sources),
    readReport: () => readReport(repoRoot),
  };
}

function nulSeparated(output: string): string[] {
  return output.split('\0').filter((path) => path !== '');
}

async function readMutatePatterns(
  repoRoot: string,
): Promise<Result<string[], StrykerConfigInvalid>> {
  const config = await readJsonFile(join(repoRoot, STRYKER_CONFIG_PATH), strykerConfigSchema);
  return config
    .map(({ mutate }) => mutate)
    .mapError(
      (reason) =>
        new StrykerConfigInvalid({
          message: `Cannot read mutate patterns from ${STRYKER_CONFIG_PATH}: ${reason}`,
        }),
    );
}

/** Reads, decodes and validates a JSON file; the failure is the reason, for the caller to name. */
async function readJsonFile<Schema extends z.ZodTypeAny>(
  path: string,
  schema: Schema,
): Promise<Result<z.output<Schema>, string>> {
  const text = await Result.tryPromise({
    try: () => readFile(path, 'utf8'),
    catch: (cause) => messageOf(cause),
  });
  return text
    .andThen((contents) =>
      Result.try({
        try: () => JSON.parse(contents) as unknown,
        catch: (cause) => messageOf(cause),
      }),
    )
    .andThen((json) => {
      const parsed = schema.safeParse(json);
      return parsed.success ? Result.ok(parsed.data) : Result.err(parsed.error.message);
    });
}

async function existingPaths(
  repoRoot: string,
  paths: string[],
): Promise<Result<string[], FileCheckFailed>> {
  const existing: string[] = [];
  for (const path of paths) {
    const exists = await pathExists(join(repoRoot, path));
    if (exists.isErr()) return Result.err(exists.error);
    if (exists.value) existing.push(path);
  }
  return Result.ok(existing);
}

async function pathExists(path: string): Promise<Result<boolean, FileCheckFailed>> {
  const checked = await Result.tryPromise({
    try: () => access(path),
    catch: (cause) => cause,
  });
  if (checked.isOk()) return Result.ok(true);
  if (isMissingFile(checked.error)) return Result.ok(false);
  return Result.err(
    new FileCheckFailed({ message: `Cannot check ${path}: ${messageOf(checked.error)}` }),
  );
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

async function runStryker(
  repoRoot: string,
  sources: string[],
): Promise<Result<void, StrykerRunFailed>> {
  const args = [
    'run',
    '--mutate',
    sources.join(','),
    '--disableBail',
    '--reporters',
    'json,progress',
  ];
  const run = await Result.tryPromise({
    try: () => execa('stryker', args, { cwd: repoRoot, preferLocal: true, stdio: 'inherit' }),
    catch: (cause) => new StrykerRunFailed({ message: `Stryker failed: ${messageOf(cause)}` }),
  });
  return run.map(() => undefined);
}

async function readReport(repoRoot: string): Promise<Result<MutationReport, ReportInvalid>> {
  const report = await readJsonFile(join(repoRoot, REPORT_PATH), mutationReportSchema);
  return report.mapError(
    (reason) => new ReportInvalid({ message: `Cannot read ${REPORT_PATH}: ${reason}` }),
  );
}

function isEntryPoint(): boolean {
  return process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isEntryPoint()) {
  await withErrorHandling(async () => {
    const outcome = await findRedundantTests(repositoryBoundaries(process.cwd()));
    return outcome.map((found) => console.log(renderOutcome(found)));
  })();
}
