import { Result } from 'better-result';
import { execa } from 'execa';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';

import { changedEdges, type Edge, graphvizSource, pullRequestDiagram } from './import-diagram.js';

const argumentsSchema = z.tuple([z.string().min(1), z.string().min(1), z.string().min(1)]);
const cruiseReportSchema = z.object({
  modules: z.array(
    z.object({
      source: z.string(),
      dependencies: z.array(
        z.object({ resolved: z.string(), couldNotResolve: z.boolean().optional() }),
      ),
    }),
  ),
});

const args = argumentsSchema.safeParse(process.argv.slice(2));
if (!args.success) {
  console.error('Usage: node --import tsx scripts/dependency-diff.ts BASE HEAD OUTPUT.svg|--pr');
  process.exitCode = 2;
} else {
  const result = await Result.tryPromise(() => generate(...args.data));
  if (result.isErr()) {
    console.error(result.error.cause);
    process.exitCode = 1;
  }
}

async function generate(base: string, head: string, output: string): Promise<void> {
  const { stdout: repo } = await execa('git', ['rev-parse', '--show-toplevel']);
  const directory = await mkdtemp(join(tmpdir(), 'jig-dependency-diff-'));
  try {
    const before = await cruise(repo, join(directory, 'base'), base);
    const after = await cruise(repo, join(directory, 'head'), head);
    const added = changedEdges(after, before);
    const removed = changedEdges(before, after);
    if (output === '--pr') {
      const diagram = pullRequestDiagram(added, removed);
      if (diagram) console.log(diagram);
      return;
    }
    await execa('dot', ['-Tsvg', '-o', output], { input: graphvizSource(added, removed) });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function cruise(repo: string, snapshot: string, ref: string): Promise<Map<string, Edge>> {
  const { stdout: commit } = await execa('git', [
    '-C',
    repo,
    'rev-parse',
    '--verify',
    '--end-of-options',
    `${ref}^{commit}`,
  ]);
  await mkdir(snapshot);
  await execa('git', ['-C', repo, 'archive', commit]).pipe('tar', ['-x', '-C', snapshot]);
  await symlink(join(repo, 'node_modules'), join(snapshot, 'node_modules'), 'dir');

  const { stdout } = await execa(
    process.execPath,
    [
      join(repo, 'node_modules/dependency-cruiser/bin/dependency-cruiser.mjs'),
      'src',
      '--no-config',
      '--ts-config',
      'tsconfig.json',
      '--ts-pre-compilation-deps',
      '--include-only',
      '^src/',
      '--output-type',
      'json',
    ],
    { cwd: snapshot },
  );
  const report = cruiseReportSchema.parse(JSON.parse(stdout));
  const imports = report.modules.flatMap(({ source, dependencies }) =>
    dependencies
      .filter(({ resolved, couldNotResolve }) => !couldNotResolve && resolved.startsWith('src/'))
      .map(({ resolved }): Edge => [source, resolved]),
  );
  return new Map(imports.map((edge) => [JSON.stringify(edge), edge]));
}
