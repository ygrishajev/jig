import { faker } from '@faker-js/faker';
import { Result } from 'better-result';
import { describe, expect, it } from 'vitest';

import {
  aMutant,
  aMutationReport,
  aReportedTest,
  type ReportedTest,
} from '../tests/support/builders.js';
import { unwrap } from '../tests/support/unwrap.js';
import {
  analyseRedundancy,
  findRedundantTests,
  type MutationReport,
  mutationReportSchema,
  type RedundancyBoundaries,
  ReportInvalid,
  StrykerRunFailed,
} from './redundant-tests.js';

describe('findRedundantTests', () => {
  it('mutates the changed sources the mutate patterns select, sorted and once each', async () => {
    const [kept, other] = sourcePaths(2);
    const entryPoint = 'src/composition/main.ts';
    const gitAdapter = `src/adapters/git/${faker.string.alpha({ length: 12, casing: 'lower' })}.ts`;
    const { find, strykerRuns } = setup({
      branchPaths: [other, kept, entryPoint, other, gitAdapter, `docs/${faker.system.fileName()}`],
      exclusions: [`!${entryPoint}`, '!src/adapters/git/**'],
    });

    unwrap(await find());

    expect(strykerRuns).toEqual([[kept, other].sort()]);
    expect(strykerRuns.flat()).not.toContain(entryPoint);
    expect(strykerRuns.flat()).not.toContain(gitAdapter);
  });

  it('mutates the existing source beside a changed unit spec, but not beside an integration spec', async () => {
    const [tested, integrated, deleted] = sourcePaths(3);
    const { find, strykerRuns } = setup({
      branchPaths: [specOf(tested), integrationSpecOf(integrated), specOf(deleted)],
      existingFiles: [tested, integrated],
    });

    unwrap(await find());

    expect(strykerRuns).toEqual([[tested]]);
  });

  it('succeeds without running Stryker when no mutated source changed', async () => {
    const { find, strykerRuns } = setup({ branchPaths: [`docs/${faker.system.fileName()}`] });

    const outcome = unwrap(await find());

    expect(outcome.kind).toBe('nothingSelected');
    expect(strykerRuns).toEqual([]);
  });

  it('analyses the report Stryker writes for the selected sources', async () => {
    const [source] = sourcePaths(1);
    const [idle] = someTests(1);
    const { find } = setup({
      branchPaths: [source],
      freshReport: aMutationReport({
        tests: [idle],
        files: { [source]: [aMutant({ status: 'Killed', coveredBy: [idle.id] })] },
      }),
    });

    const outcome = unwrap(await find());

    expect(outcome).toMatchObject({ kind: 'analysed', sources: [source] });
    expect(outcome.kind === 'analysed' && outcome.findings.killNothing).toEqual([
      { ...idle, kills: 0, uniqueKills: 0 },
    ]);
  });

  it('does not analyse the previous report when Stryker writes none', async () => {
    const { find } = setup({
      branchPaths: sourcePaths(1),
      staleReport: aMutationReport(),
      strykerWritesReport: false,
    });

    const outcome = await find();

    expect(outcome.isErr() && outcome.error).toBeInstanceOf(ReportInvalid);
  });

  it('stops with the Stryker failure without reading a report', async () => {
    const { find } = setup({
      branchPaths: sourcePaths(1),
      staleReport: aMutationReport(),
      strykerFails: true,
    });

    const outcome = await find();

    expect(outcome.isErr() && outcome.error).toBeInstanceOf(StrykerRunFailed);
  });

  function setup(input: {
    branchPaths: string[];
    exclusions?: string[];
    existingFiles?: string[];
    staleReport?: MutationReport;
    freshReport?: MutationReport;
    strykerFails?: boolean;
    strykerWritesReport?: boolean;
  }) {
    const mutate = ['src/**/*.ts', '!src/**/*.spec.ts', ...(input.exclusions ?? [])];
    const existing = new Set(input.existingFiles ?? []);
    const strykerRuns: string[][] = [];
    let reportOnDisk = input.staleReport;
    const boundaries: RedundancyBoundaries = {
      branchPaths: async () => Result.ok(input.branchPaths),
      mutatePatterns: async () => Result.ok(mutate),
      existingPaths: async (paths) => Result.ok(paths.filter((path) => existing.has(path))),
      removeReport: async () => {
        reportOnDisk = undefined;
        return Result.ok();
      },
      runStryker: async (sources) => {
        strykerRuns.push(sources);
        if (input.strykerFails) {
          return Result.err(new StrykerRunFailed({ message: faker.lorem.sentence() }));
        }
        if (input.strykerWritesReport ?? true)
          reportOnDisk = input.freshReport ?? aMutationReport();
        return Result.ok();
      },
      readReport: async () =>
        reportOnDisk
          ? Result.ok(reportOnDisk)
          : Result.err(new ReportInvalid({ message: faker.lorem.sentence() })),
    };
    return { find: () => findRedundantTests(boundaries), strykerRuns };
  }
});

describe('analyseRedundancy', () => {
  it('counts unique kills for a sole killer and lists a test whose every kill is shared', () => {
    const [source] = sourcePaths(1);
    const [sole, sharer] = someTests(2);
    const { analyse } = setup({
      tests: [sole, sharer],
      files: {
        [source]: [
          aMutant({ status: 'Killed', coveredBy: [sole.id], killedBy: [sole.id, sole.id] }),
          aMutant({
            status: 'Killed',
            coveredBy: [sole.id, sharer.id],
            killedBy: [sole.id, sharer.id],
          }),
        ],
      },
      sources: [source],
    });

    const findings = analyse();

    expect(findings).toEqual({
      killNothing: [],
      onlySharedKills: [{ ...sharer, kills: 1, uniqueKills: 0 }],
    });
  });

  it('counts only Killed mutants, so a covering test named by another status kills nothing', () => {
    const [source] = sourcePaths(1);
    const [test] = someTests(1);
    const status = faker.helpers.arrayElement(['Survived', 'Timeout', 'RuntimeError']);
    const { analyse } = setup({
      tests: [test],
      files: { [source]: [aMutant({ status, coveredBy: [test.id], killedBy: [test.id] })] },
      sources: [source],
    });

    const findings = analyse();

    expect(findings.killNothing).toEqual([{ ...test, kills: 0, uniqueKills: 0 }]);
  });

  it('leaves out tests that cover no selected mutant', () => {
    const [source] = sourcePaths(1);
    const [covering, uncovered] = someTests(2);
    const { analyse } = setup({
      tests: [covering, uncovered],
      files: { [source]: [aMutant({ status: 'Survived', coveredBy: [covering.id] })] },
      sources: [source],
    });

    const findings = analyse();

    expect(findings.killNothing.map(({ id }) => id)).toEqual([covering.id]);
    expect(findings.onlySharedKills).toEqual([]);
  });

  it('ignores kills in sources outside the selection', () => {
    const [selected, unselected] = sourcePaths(2);
    const [test, other] = someTests(2);
    const { analyse } = setup({
      tests: [test, other],
      files: {
        [selected]: [
          aMutant({
            status: 'Killed',
            coveredBy: [test.id, other.id],
            killedBy: [test.id, other.id],
          }),
        ],
        [unselected]: [aMutant({ status: 'Killed', coveredBy: [test.id], killedBy: [test.id] })],
      },
      sources: [selected],
    });

    const findings = analyse();

    expect(findings.onlySharedKills.find(({ id }) => id === test.id)).toEqual({
      ...test,
      kills: 1,
      uniqueKills: 0,
    });
  });

  function setup(input: {
    tests: ReportedTest[];
    files: Record<string, MutationReport['files'][string]['mutants']>;
    sources: string[];
  }) {
    const report = aMutationReport(input);
    return { analyse: () => analyseRedundancy(report, input.sources) };
  }
});

describe('mutationReportSchema', () => {
  it('rejects a report whose mutants reference a test it does not define', () => {
    const { parse } = setup({ killerDefined: false });

    expect(parse().success).toBe(false);
  });

  it('accepts a report whose every reference resolves', () => {
    const { parse, report } = setup({ killerDefined: true });

    const parsed = parse();

    expect(parsed.success && parsed.data).toEqual(report);
  });

  function setup(input: { killerDefined: boolean }) {
    const [source] = sourcePaths(1);
    const [defined, missing] = someTests(2);
    const killer = input.killerDefined ? defined : missing;
    const report = aMutationReport({
      tests: [defined],
      files: {
        [source]: [aMutant({ status: 'Killed', coveredBy: [defined.id], killedBy: [killer.id] })],
      },
    });
    return { report, parse: () => mutationReportSchema.safeParse(report) };
  }
});

function sourcePaths(count: number): string[] {
  return faker.helpers
    .uniqueArray(() => faker.string.alpha({ length: 12, casing: 'lower' }), count)
    .map((name) => `src/${name}.ts`);
}

function specOf(source: string): string {
  return source.replace(/\.ts$/, '.spec.ts');
}

function integrationSpecOf(source: string): string {
  return source.replace(/\.ts$/, '.integration.spec.ts');
}

function someTests(count: number): ReportedTest[] {
  const ids = faker.helpers.uniqueArray(() => faker.string.uuid(), count);
  return ids.map((id) => aReportedTest({ id }));
}
