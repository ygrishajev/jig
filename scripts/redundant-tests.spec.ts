import { faker } from '@faker-js/faker';
import { Result } from 'better-result';
import { describe, expect, it } from 'vitest';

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
    const [kept, other, excluded] = sourcePaths(3);
    const { find, strykerRuns } = setup({
      branchPaths: [other, kept, other, excluded, `docs/${faker.system.fileName()}`],
      excludedSources: [excluded],
    });

    unwrap(await find());

    expect(strykerRuns).toEqual([[kept, other].sort()]);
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
      freshReport: aReport({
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
      staleReport: aReport({}),
      strykerWritesReport: false,
    });

    const outcome = await find();

    expect(outcome.isErr() && outcome.error).toBeInstanceOf(ReportInvalid);
  });

  it('stops with the Stryker failure without reading a report', async () => {
    const { find } = setup({
      branchPaths: sourcePaths(1),
      staleReport: aReport({}),
      strykerFails: true,
    });

    const outcome = await find();

    expect(outcome.isErr() && outcome.error).toBeInstanceOf(StrykerRunFailed);
  });

  function setup(input: {
    branchPaths: string[];
    excludedSources?: string[];
    existingFiles?: string[];
    staleReport?: MutationReport;
    freshReport?: MutationReport;
    strykerFails?: boolean;
    strykerWritesReport?: boolean;
  }) {
    const mutate = [
      'src/**/*.ts',
      '!src/**/*.spec.ts',
      ...(input.excludedSources ?? []).map((path) => `!${path}`),
    ];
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
        if (input.strykerWritesReport ?? true) reportOnDisk = input.freshReport ?? aReport({});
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
    const findings = analyse({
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

    expect(findings).toEqual({
      killNothing: [],
      onlySharedKills: [{ ...sharer, kills: 1, uniqueKills: 0 }],
    });
  });

  it('counts only Killed mutants, so a covering test named by another status kills nothing', () => {
    const [source] = sourcePaths(1);
    const [test] = someTests(1);
    const status = faker.helpers.arrayElement(['Survived', 'Timeout', 'RuntimeError']);
    const findings = analyse({
      tests: [test],
      files: { [source]: [aMutant({ status, coveredBy: [test.id], killedBy: [test.id] })] },
      sources: [source],
    });

    expect(findings.killNothing).toEqual([{ ...test, kills: 0, uniqueKills: 0 }]);
  });

  it('leaves out tests that cover no selected mutant', () => {
    const [source] = sourcePaths(1);
    const [covering, uncovered] = someTests(2);
    const findings = analyse({
      tests: [covering, uncovered],
      files: { [source]: [aMutant({ status: 'Survived', coveredBy: [covering.id] })] },
      sources: [source],
    });

    expect(findings.killNothing.map(({ id }) => id)).toEqual([covering.id]);
    expect(findings.onlySharedKills).toEqual([]);
  });

  it('ignores kills in sources outside the selection', () => {
    const [selected, unselected] = sourcePaths(2);
    const [test, other] = someTests(2);
    const findings = analyse({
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

    expect(findings.onlySharedKills.find(({ id }) => id === test.id)).toEqual({
      ...test,
      kills: 1,
      uniqueKills: 0,
    });
  });

  function analyse(input: {
    tests: ReportedTest[];
    files: Record<string, MutationReport['files'][string]['mutants']>;
    sources: string[];
  }) {
    return analyseRedundancy(aReport(input), input.sources);
  }
});

describe('mutationReportSchema', () => {
  it('rejects a report whose mutants reference a test it does not define', () => {
    const [source] = sourcePaths(1);
    const [defined, missing] = someTests(2);
    const report = aReport({
      tests: [defined],
      files: {
        [source]: [aMutant({ status: 'Killed', coveredBy: [defined.id], killedBy: [missing.id] })],
      },
    });

    const parsed = mutationReportSchema.safeParse(report);

    expect(parsed.success).toBe(false);
  });

  it('accepts a report whose every reference resolves', () => {
    const [source] = sourcePaths(1);
    const [test] = someTests(1);
    const report = aReport({
      tests: [test],
      files: {
        [source]: [aMutant({ status: 'Killed', coveredBy: [test.id], killedBy: [test.id] })],
      },
    });

    expect(mutationReportSchema.parse(report)).toEqual(report);
  });
});

interface ReportedTest {
  id: string;
  name: string;
  path: string;
}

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
  const paths = sourcePaths(count).map(specOf);
  return ids.map((id, index) => ({ id, name: faker.lorem.sentence(), path: paths[index] ?? '' }));
}

function aMutant({
  status,
  coveredBy = [],
  killedBy = [],
}: {
  status: string;
  coveredBy?: string[];
  killedBy?: string[];
}): MutationReport['files'][string]['mutants'][number] {
  return { id: faker.string.uuid(), status, coveredBy, killedBy };
}

function aReport({
  tests = [],
  files = {},
}: {
  tests?: ReportedTest[];
  files?: Record<string, MutationReport['files'][string]['mutants']>;
}): MutationReport {
  const testFiles: MutationReport['testFiles'] = {};
  for (const { path, id, name } of tests) {
    testFiles[path] = { tests: [...(testFiles[path]?.tests ?? []), { id, name }] };
  }
  return {
    files: Object.fromEntries(Object.entries(files).map(([path, mutants]) => [path, { mutants }])),
    testFiles,
  };
}
