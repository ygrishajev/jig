import { faker } from '@faker-js/faker';
import { execa } from 'execa';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { tempDirectory } from '../tests/support/temp-directory.js';

const STE_LINTER = '.claude/skills/asd-ste100/scripts/ste-lint.py';
const PUBLIC_GUIDES = [
  'README.md',
  'docs/README.md',
  'docs/installation.md',
  'docs/commands.md',
  'docs/authentication.md',
  'docs/configuration.md',
  'docs/presets.md',
  'docs/sandbox.md',
  'docs/operations.md',
];

describe('validation command', () => {
  it('runs selected checks concurrently and prints each complete output together', async () => {
    const { run } = await setup();
    const result = await run(['build', 'lint']);
    expect(result.exitCode).toBe(0);
    expect(result.all).toContain('build:start\nbuild:end');
    expect(result.all).toContain('lint:start\nlint:end');
  });

  it('skips named checks and waits for other checks after a failure', async () => {
    const { run } = await setup();
    const result = await run(['build', 'lint', 'typecheck', '--skip', 'typecheck'], 'build');
    expect(result.exitCode).toBe(1);
    expect(result.all).toContain('lint:end');
    expect(result.all).not.toContain('typecheck:start');
  });

  it.each([
    ['build', 'typo'],
    ['build', '--skip', 'typo'],
  ])('rejects unknown checks before starting any work: %j', async (...args) => {
    const { run } = await setup();
    const result = await run(args);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(args[args.length - 1]);
    expect(result.all).not.toContain('build:start');
  });

  it('lists the STE check among the choices in its help', async () => {
    const { run } = await setup();
    const result = await run(['--help']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('"lint:ste"');
  });

  it.each([{ args: [] }, { args: ['--skip', 'test:mutation'] }])(
    'defaults to routine checks with arguments %j',
    async ({ args }) => {
      const { run } = await setup();
      const result = await run(args);
      expect(result.exitCode).toBe(0);
      expect(result.all).toContain('=== PASS: lint:ste ===');
      for (const check of [
        'build',
        'typecheck',
        'lint',
        'lint:duplication',
        'lint:dependencies',
        'lint:exports',
        'lint:docs',
        'format:check',
        'test:coverage',
        'test:integration',
        'secretlint',
      ]) {
        expect(result.all).toContain(`${check}:end`);
      }
      expect(result.all).not.toContain('test:mutation:start');
    },
  );

  it('runs integration specs once every other check has ended, a failed one included', async () => {
    const { run } = await setup();
    const result = await run([], 'lint');
    expect(result.exitCode).toBe(1);
    const others = result.all?.slice(0, result.all.indexOf('test:integration:start'));
    expect(others).toContain('build:end');
    expect(others).toContain('lint:end');
    expect(result.all).toContain('test:integration:after:lint');
  });

  it('runs mutation testing when explicitly selected', async () => {
    const { run } = await setup();
    const result = await run(['build', 'lint', 'test:mutation']);
    expect(result.exitCode).toBe(0);
    expect(result.all).toContain('test:mutation:end');
  });

  it('selects dependency checking and waits for other checks after its failure', async () => {
    const { run } = await setup();
    const result = await run(['build', 'lint', 'lint:dependencies'], 'lint:dependencies');
    expect(result.exitCode).toBe(1);
    expect(result.all).toContain('lint:dependencies:end');
    expect(result.all).toContain('build:end');
    expect(result.all).toContain('lint:end');
  });

  it.each(['lint:dependencies', 'lint:ste'])('skips %s when excluded', async (check) => {
    const { run } = await setup();
    const result = await run(['--skip', check]);
    expect(result.exitCode).toBe(0);
    expect(result.all).not.toContain(`: ${check} ===`);
    expect(result.all).toContain('build:end');
  });

  it('runs the STE check alone when it is the only one selected', async () => {
    const { run } = await setup();
    const result = await run(['lint:ste']);
    expect(result.exitCode).toBe(0);
    expect(result.all).toContain('=== PASS: lint:ste ===');
    expect(result.all).not.toContain('build:start');
  });

  it('fails the default run on a semicolon in a public guide and waits for the other checks', async () => {
    const { run } = await setup({
      documents: { 'docs/commands.md': `${faker.lorem.words(4)}; ${faker.lorem.sentence()}\n` },
    });
    const result = await run([]);
    expect(result.exitCode).toBe(1);
    expect(result.all).toContain('=== FAIL: lint:ste ===');
    expect(result.all).toMatch(/docs\/commands\.md:\d+:\d+ semicolon/);
    expect(result.all).toContain('build:end');
    expect(result.all).toContain('test:integration:end');
  });

  it('passes advisory-only findings in a public guide and hard findings outside the public guides', async () => {
    const semicolonProse = `${faker.lorem.words(4)}; ${faker.lorem.sentence()}\n`;
    const { run } = await setup({
      documents: {
        'docs/operations.md':
          'The branch is published by the run. The pull request has been opened.\n',
        'CONTRIBUTING.md': semicolonProse,
        'docs/testing.md': semicolonProse,
      },
    });
    const result = await run(['lint:ste']);
    expect(result.exitCode).toBe(0);
    expect(result.all).toContain('passive-voice');
    expect(result.all).not.toContain('semicolon');
  });

  it('rejects an empty selection', async () => {
    const { run } = await setup();
    const result = await run(['build', '--skip', 'build']);
    expect(result.exitCode).toBe(1);
    expect(result.all).toContain('No validation checks selected');
  });

  async function setup(input: { documents?: Record<string, string> } = {}) {
    const cwd = await tempDirectory();
    const script = fileURLToPath(new URL('./validate.ts', import.meta.url));
    const tsx = fileURLToPath(new URL('../node_modules/tsx/dist/loader.mjs', import.meta.url));
    const stubbedScripts = Object.fromEntries(
      [
        'build',
        'lint',
        'typecheck',
        'lint:duplication',
        'lint:dependencies',
        'lint:exports',
        'lint:docs',
        'format:check',
        'test:coverage',
        'test:integration',
        'test:mutation',
        'secretlint',
      ].map((name) => [name, `node check.cjs ${name}`]),
    );
    const repositoryPackage = z
      .object({ scripts: z.object({ 'lint:ste': z.string() }) })
      .parse(JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')));
    const scripts = { ...stubbedScripts, 'lint:ste': repositoryPackage.scripts['lint:ste'] };
    await writeFile(path.join(cwd, 'package.json'), JSON.stringify({ scripts }));
    await mkdir(path.join(cwd, path.dirname(STE_LINTER)), { recursive: true });
    await copyFile(new URL(`../${STE_LINTER}`, import.meta.url), path.join(cwd, STE_LINTER));
    const compliantGuides = Object.fromEntries(
      PUBLIC_GUIDES.map((guide) => [
        guide,
        `# ${faker.lorem.words(2)}\n\n${faker.lorem.sentences(3)}\n`,
      ]),
    );
    for (const [document, prose] of Object.entries({ ...compliantGuides, ...input.documents })) {
      await mkdir(path.join(cwd, path.dirname(document)), { recursive: true });
      await writeFile(path.join(cwd, document), prose);
    }
    await writeFile(
      path.join(cwd, 'check.cjs'),
      `const fs = require('node:fs');
const name = process.argv[2];
fs.writeFileSync(name, 'started');
console.log(name + ':start');
if (name === 'test:integration' && fs.existsSync('lint.ended')) console.log(name + ':after:lint');
const timer = setInterval(() => {
  if (!fs.existsSync(name === 'build' ? 'lint' : 'build')) return;
  clearInterval(timer);
  fs.writeFileSync(name + '.ended', '');
  console.error(name + ':end');
  process.exit(name === process.env.FAIL_CHECK ? 1 : 0);
}, 10);
setTimeout(() => process.exit(2), 5000).unref();
`,
    );
    return {
      run: (args: string[], failCheck = '') =>
        execa(process.execPath, ['--import', tsx, script, ...args], {
          cwd,
          env: { FAIL_CHECK: failCheck },
          all: true,
          reject: false,
        }),
    };
  }
});
