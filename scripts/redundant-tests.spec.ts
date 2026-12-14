import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import { classifyTests, type MutationReport, sourcesToMutate } from './redundant-tests.js';

describe('classifyTests', () => {
  it('lists a test that reaches a mutant but kills none', () => {
    const [covering, killing] = [aTest(), aTest()];
    const { redundancy } = setup({
      mutants: [aKilledMutant({ killedBy: [killing.id], coveredBy: [covering.id, killing.id] })],
      tests: [covering, killing],
    });

    expect(redundancy.killingNothing).toEqual([referenceTo(covering)]);
    expect(redundancy.killingOnlyShared).toEqual([]);
  });

  it('lists a test whose every kill another test also makes', () => {
    const [shared, unique] = [aTest(), aTest()];
    const { redundancy } = setup({
      mutants: [
        aKilledMutant({ killedBy: [shared.id, unique.id] }),
        aKilledMutant({ killedBy: [unique.id] }),
      ],
      tests: [shared, unique],
    });

    expect(redundancy.killingOnlyShared).toEqual([referenceTo(shared)]);
    expect(redundancy.killingNothing).toEqual([]);
  });

  it('counts a test named twice on a mutant as its sole killer', () => {
    const killing = aTest();
    const { redundancy } = setup({
      mutants: [aKilledMutant({ killedBy: [killing.id, killing.id] })],
      tests: [killing],
    });

    expect(redundancy).toEqual({ killingNothing: [], killingOnlyShared: [] });
  });

  it('counts no kill on a mutant whose status is not Killed', () => {
    const tests = [aTest({ file: 'src/a.spec.ts' }), aTest({ file: 'src/b.spec.ts' })];
    const ids = tests.map(({ id }) => id);
    const { redundancy } = setup({
      mutants: [{ status: 'Timeout', killedBy: ids, coveredBy: ids }],
      tests,
    });

    expect(redundancy.killingNothing).toEqual(tests.map(referenceTo));
    expect(redundancy.killingOnlyShared).toEqual([]);
  });

  it('leaves out a test that reaches no mutated source', () => {
    const [unrelated, killing] = [aTest(), aTest()];
    const { redundancy } = setup({
      mutants: [aKilledMutant({ killedBy: [killing.id], coveredBy: [killing.id] })],
      tests: [unrelated, killing],
    });

    expect(redundancy).toEqual({ killingNothing: [], killingOnlyShared: [] });
  });

  it('orders the tests it lists by file, then by name', () => {
    const [first, second] = ['src/a.spec.ts', 'src/b.spec.ts'];
    const tests = [
      aTest({ file: second, name: 'a' }),
      aTest({ file: first, name: 'b' }),
      aTest({ file: first, name: 'a' }),
    ];
    const { redundancy } = setup({
      mutants: [{ status: 'NoCoverage', coveredBy: tests.map(({ id }) => id) }],
      tests,
    });

    expect(redundancy.killingNothing).toEqual([
      { file: first, name: 'a' },
      { file: first, name: 'b' },
      { file: second, name: 'a' },
    ]);
  });

  function aKilledMutant(attribution: Omit<Mutant, 'status'>): Mutant {
    return { status: 'Killed', ...attribution };
  }

  function setup(input: { mutants: Mutant[]; tests: ATest[] }) {
    const testFiles: MutationReport['testFiles'] = {};
    for (const { file, id, name } of input.tests) {
      testFiles[file] ??= { tests: [] };
      testFiles[file].tests.push({ id, name });
    }
    const report: MutationReport = {
      files: { [aSourcePath()]: { mutants: input.mutants } },
      testFiles,
    };
    return { redundancy: classifyTests(report) };
  }
});

describe('sourcesToMutate', () => {
  it('selects a changed source the mutation scope includes', () => {
    const source = aSourcePath();
    const { selected } = setup({ changed: [source, 'README.md'] });

    expect(selected).toEqual([source]);
  });

  it('selects the source beside a changed unit spec, once', () => {
    const source = aSourcePath();
    const { selected } = setup({ changed: [specOf(source), source] });

    expect(selected).toEqual([source]);
  });

  it('ignores a changed integration spec', () => {
    const source = aSourcePath();
    const { selected } = setup({
      changed: [source.replace(/\.ts$/, '.integration.spec.ts')],
      files: [source],
    });

    expect(selected).toEqual([]);
  });

  it('leaves out a changed source the mutation scope excludes', () => {
    const excluded = `src/excluded/${faker.string.alpha({ length: 10, casing: 'lower' })}.ts`;
    const { selected } = setup({ changed: [excluded], excludedPattern: '!src/excluded/**' });

    expect(selected).toEqual([]);
  });

  it('leaves out a source that no longer exists', () => {
    const deleted = aSourcePath();
    const { selected } = setup({ changed: [specOf(deleted)], files: [] });

    expect(selected).toEqual([]);
  });

  function setup(input: { changed: string[]; files?: string[]; excludedPattern?: string }) {
    const files = new Set(
      input.files ?? input.changed.map((path) => path.replace(/\.spec\.ts$/, '.ts')),
    );
    const patterns = ['src/**/*.ts', '!src/**/*.spec.ts', input.excludedPattern ?? '!src/never/**'];
    return { selected: sourcesToMutate(input.changed, patterns, (path) => files.has(path)) };
  }
});

type Mutant = MutationReport['files'][string]['mutants'][number];

interface ATest {
  id: string;
  name: string;
  file: string;
}

function aTest({
  id = faker.string.uuid(),
  name = faker.lorem.sentence(),
  file = aSpecPath(),
}: Partial<ATest> = {}): ATest {
  return { id, name, file };
}

function referenceTo({ file, name }: ATest) {
  return { file, name };
}

function aSourcePath(): string {
  return `src/${faker.string.alpha({ length: 12, casing: 'lower' })}.ts`;
}

function aSpecPath(): string {
  return specOf(aSourcePath());
}

function specOf(source: string): string {
  return source.replace(/\.ts$/, '.spec.ts');
}
