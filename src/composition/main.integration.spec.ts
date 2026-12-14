import { faker } from '@faker-js/faker';
import { execa } from 'execa';
import { access, mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { simpleGit } from 'simple-git';
import { describe, expect, it } from 'vitest';

import {
  aPlannedSlice,
  implementingPlanSteps,
  presetName,
  runId,
} from '../../tests/support/builders.js';
import { tempDirectory } from '../../tests/support/temp-directory.js';
import { createTempRepo } from '../../tests/support/temp-repo.js';
import { jigPackageVersion } from '../adapters/filesystem/package-version.js';

/** TEST-NET-1: routable nowhere, so nothing is ever exported to it. */
const UNREACHABLE_COLLECTOR = 'http://192.0.2.1:4318';

const tsxLoader = createRequire(import.meta.url).resolve('tsx');

/** The probe loads better-result from here, so its `Result` is the very module jig's code checks against. */
const betterResultUrl = pathToFileURL(createRequire(import.meta.url).resolve('better-result')).href;

const moduleUrl = (relativePath: string) => new URL(relativePath, import.meta.url).href;
const mainUrl = moduleUrl('./main.ts');
const fakesUrl = moduleUrl('../../tests/support/fakes.ts');
const agentScriptsUrl = moduleUrl('../../tests/support/agent-scripts.ts');
const openRunWorktreeUrl = moduleUrl('../../tests/support/open-run-worktree.ts');
const loadConfigUrl = moduleUrl('../config/load-config.ts');

type FakeAgentScenario = 'whole-run' | 'until-design-checkpoint' | 'after-design-checkpoint';

const AGENT_ROLES = ['planner', 'implementer', 'reviewer', 'describer'];

describe('jig executable', () => {
  it('shows the GitHub command help outside a repository and without a token', async () => {
    const { runExecutable } = setup();

    const result = await runExecutable({ args: ['github', 'implement', '--help'] });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('--issue');
  }, 30_000);

  it('initialises a fresh repository without an agent', async () => {
    const { runExecutable } = setup();
    const repo = await createTempRepo();

    const result = await runExecutable({ args: ['init', '--no-agent'], cwd: repo.dir });

    expect(result.exitCode).toBe(0);
    await expect(access(path.join(repo.dir, 'jig.config.json'))).resolves.toBeUndefined();
    await expect(access(path.join(repo.dir, '.sandcastle', 'Dockerfile'))).resolves.toBeUndefined();
  }, 30_000);

  it('fails a status query for a run that was never saved, naming the run', async () => {
    const { runExecutable, aRepository } = setup();
    const repo = await aRepository();
    const missingRun = runId();

    const result = await runExecutable({ args: ['status', missingRun], cwd: repo.dir });

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(missingRun);
  }, 30_000);

  it('rejects an unknown log format before starting a run', async () => {
    const { runExecutable, aRepository, aRequestFile } = setup();
    const repo = await aRepository();
    const request = await aRequestFile(repo);

    const result = await runExecutable({
      args: ['run', request, '--log-format', 'bogus'],
      cwd: repo.dir,
    });

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain('--log-format');
  }, 30_000);

  it('runs a request read from standard input to done', async () => {
    const { runWithFakeAgent, aRepository, onlyResult, aRequestText } = setup();
    const repo = await aRepository();

    const result = await runWithFakeAgent({
      repo,
      args: ['run', '-'],
      input: aRequestText(),
      scenario: 'whole-run',
    });

    expect(result.exitCode).toBe(0);
    expect(await onlyResult(repo)).toMatchObject({ status: 'done' });
  }, 60_000);

  it('leaves the run branch unmerged when asked not to merge', async () => {
    const { runWithFakeAgent, aRepository, aRequestFile, resultOf } = setup();
    const repo = await aRepository({ config: { mergeMode: 'auto' } });
    const request = await aRequestFile(repo);
    const id = runId();

    const result = await runWithFakeAgent({
      repo,
      args: ['run', request, '--no-merge', '--id', id],
      scenario: 'whole-run',
    });

    const runBranch = `jig/run/${id}`;
    const git = simpleGit({ baseDir: repo.dir });
    expect(result.exitCode).toBe(0);
    expect(await resultOf(repo, id)).toMatchObject({ status: 'done' });
    expect((await git.branchLocal()).all).toContain(runBranch);
    const ancestry = await execa('git', ['merge-base', '--is-ancestor', runBranch, 'main'], {
      cwd: repo.dir,
      reject: false,
    });
    expect(ancestry.exitCode).toBe(1);
  }, 60_000);

  it('runs with the reviewer a preset names when the configured reviewer has no credential', async () => {
    const { runWithFakeAgent, aRepository, aRequestFile, onlyResult } = setup();
    const preset = presetName();
    const repo = await aRepository({
      config: { reviewer: { provider: 'opencode', model: 'unconfigured/model' } },
      presets: { [preset]: { reviewer: { provider: 'claude' } } },
    });
    const request = await aRequestFile(repo);

    const result = await runWithFakeAgent({
      repo,
      args: ['run', request, '--preset', preset],
      scenario: 'whole-run',
    });

    expect(result.exitCode).toBe(0);
    expect(await onlyResult(repo)).toMatchObject({ status: 'done' });
  }, 60_000);

  it('halts at the design checkpoint and finishes the run when resumed by id', async () => {
    const { runWithFakeAgent, aRepository, aRequestFile, resultOf } = setup();
    const repo = await aRepository({ config: { designGate: 'checkpoint' } });
    const request = await aRequestFile(repo);
    const id = runId();

    const halted = await runWithFakeAgent({
      repo,
      args: ['run', request, '--id', id],
      scenario: 'until-design-checkpoint',
    });
    const haltedStatus = (await resultOf(repo, id)).status;
    const resumed = await runWithFakeAgent({
      repo,
      args: ['run', '--id', id],
      scenario: 'after-design-checkpoint',
    });

    expect(halted.exitCode).toBe(0);
    expect(haltedStatus).toBe('halted');
    expect(resumed.exitCode).toBe(0);
    expect(await resultOf(repo, id)).toMatchObject({ status: 'done' });
  }, 60_000);

  it('reports the status of a saved run through the executable', async () => {
    const { runExecutable, runWithFakeAgent, aRepository, aRequestFile } = setup();
    const repo = await aRepository();
    const request = await aRequestFile(repo);
    const id = runId();
    await runWithFakeAgent({
      repo,
      args: ['run', request, '--id', id],
      scenario: 'whole-run',
    });

    const result = await runExecutable({ args: ['status', id], cwd: repo.dir });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(id);
  }, 60_000);

  it('reports the status of a saved run from the config it is given while the default config is invalid', async () => {
    const { runExecutable, runWithFakeAgent, aRepository, aRequestFile } = setup();
    const repo = await aRepository();
    const request = await aRequestFile(repo);
    const id = runId();
    await runWithFakeAgent({
      repo,
      args: ['run', request, '--id', id],
      scenario: 'whole-run',
    });
    const defaultConfig = path.join(repo.dir, 'jig.config.json');
    const otherConfig = `${faker.word.noun()}.json`;
    await writeFile(path.join(repo.dir, otherConfig), await readFile(defaultConfig));
    await writeFile(defaultConfig, '{ not json');

    const result = await runExecutable({
      args: ['status', id, '--config', otherConfig],
      cwd: repo.dir,
    });

    expect(result.exitCode).toBe(0);
  }, 60_000);

  it('builds the composed CLI on import without parsing the process arguments', async () => {
    const { importAndBuildInSubprocess } = setup();

    const { result, completionMarker } = await importAndBuildInSubprocess(['--version']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(completionMarker);
  }, 30_000);

  it('runs when invoked through a symbolic link, as an installed executable is', async () => {
    const { runThroughSymlink } = setup();

    const result = await runThroughSymlink(['--version']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe(jigPackageVersion());
  }, 30_000);

  it.each([
    ['loads no OpenTelemetry module opening and disposing runtimes without telemetry', {}, false],
    [
      'loads OpenTelemetry once telemetry is configured',
      { OTEL_EXPORTER_OTLP_ENDPOINT: UNREACHABLE_COLLECTOR },
      true,
    ],
  ])(
    '%s, in a fresh process',
    async (_case, environment, loadsOpenTelemetry) => {
      const { openRuntimesInSubprocess } = setup();

      const { result, loaded } = await openRuntimesInSubprocess(environment);

      expect(result.exitCode).toBe(0);
      expect(loaded.length > 0).toBe(loadsOpenTelemetry);
    },
    30_000,
  );

  function setup() {
    const aRequestText = () => `# ${faker.lorem.sentence()}\n\n${faker.lorem.paragraph()}\n`;
    const slice = aPlannedSlice({ description: implementingPlanSteps(1) });
    return {
      runExecutable: async ({
        args,
        cwd,
        env = {},
        input,
      }: {
        args: string[];
        cwd?: string;
        env?: Record<string, string>;
        input?: string;
      }) =>
        execa(
          process.execPath,
          ['--import', tsxLoader, fileURLToPath(new URL('./main.ts', import.meta.url)), ...args],
          {
            cwd: cwd ?? (await tempDirectory()),
            env: { PATH: process.env.PATH, HOME: await tempDirectory(), ...env },
            extendEnv: false,
            reject: false,
            input,
          },
        ),
      aRepository: async ({
        config = {},
        presets = {},
      }: {
        config?: Record<string, unknown>;
        presets?: Record<string, unknown>;
      } = {}) => {
        const repo = await createTempRepo();
        const roles = Object.fromEntries(AGENT_ROLES.map((role) => [role, { provider: 'claude' }]));
        await writeFile(
          path.join(repo.dir, 'jig.config.json'),
          JSON.stringify({ ...roles, sandboxImage: faker.word.noun(), ...config }),
        );
        for (const [name, preset] of Object.entries(presets)) {
          const presetsDirectory = path.join(repo.dir, '.jig', 'presets');
          await mkdir(presetsDirectory, { recursive: true });
          await writeFile(path.join(presetsDirectory, `${name}.json`), JSON.stringify(preset));
        }
        const git = simpleGit({ baseDir: repo.dir });
        await git.add(['jig.config.json']);
        await git.commit(faker.git.commitMessage());
        return repo;
      },
      aRequestText,
      aRequestFile: async (repo: { dir: string }) => {
        const request = path.join(repo.dir, 'request.md');
        await writeFile(request, aRequestText());
        return request;
      },
      resultOf: async (repo: { dir: string }, id: string) =>
        JSON.parse(
          await readFile(path.join(repo.dir, '.jig', id, 'state', 'result.json'), 'utf-8'),
        ),
      onlyResult: async (repo: { dir: string }) => {
        const runs = (await readdir(path.join(repo.dir, '.jig'), { withFileTypes: true })).filter(
          (entry) => entry.isDirectory() && entry.name !== 'presets',
        );
        expect(runs).toHaveLength(1);
        return JSON.parse(
          await readFile(
            path.join(repo.dir, '.jig', runs[0]?.name ?? '', 'state', 'result.json'),
            'utf-8',
          ),
        );
      },
      runWithFakeAgent: async ({
        repo,
        args,
        input,
        env = {},
        scenario,
      }: {
        repo: { dir: string };
        args: string[];
        input?: string;
        env?: Record<string, string>;
        scenario: FakeAgentScenario;
      }) => {
        const probe = path.join(await tempDirectory(), 'run-with-fake-agent.mjs');
        await writeFile(
          probe,
          [
            `import { buildJigCli, runJigExecutable } from ${JSON.stringify(mainUrl)};`,
            `import { FakeAgentSession } from ${JSON.stringify(fakesUrl)};`,
            `import { scriptDelivery, scriptPlanning, scriptWholeRun } from ${JSON.stringify(agentScriptsUrl)};`,
            `import { openRunWorktree } from ${JSON.stringify(openRunWorktreeUrl)};`,
            `import { runSettingsFrom } from ${JSON.stringify(loadConfigUrl)};`,
            `import { Result } from ${JSON.stringify(betterResultUrl)};`,
            `const slice = ${JSON.stringify(slice)};`,
            'const scenarios = {',
            '  "whole-run": (agent) => scriptWholeRun(agent, slice),',
            '  "until-design-checkpoint": (agent) => scriptPlanning(agent, [slice]),',
            '  "after-design-checkpoint": (agent) => scriptDelivery(agent, [slice]),',
            '};',
            'const images = {',
            '  labels: async () => Result.ok(undefined),',
            '  build: async () => Result.ok(),',
            '};',
            'const latestVersions = async () => ({});',
            'const openSession = async (_context, { run, agentCalls }) => {',
            `  const { worktreePath, sandboxPath } = await openRunWorktree({ repoRoot: ${JSON.stringify(repo.dir)}, ...run });`,
            '  const agent = new FakeAgentSession(sandboxPath, undefined, worktreePath);',
            `  scenarios[${JSON.stringify(scenario)}](agent);`,
            '  return Result.ok(agent.recordCallsTo(agentCalls.calls));',
            '};',
            'const runSettings = (config) => ({ ...runSettingsFrom(config), retryDelayMs: 0 });',
            'const runtime = { logLevel: "silent", images: () => images, latestVersions, openSession, runSettings };',
            `await runJigExecutable(['node', 'jig', ...${JSON.stringify(args)}], buildJigCli({ runtime }));`,
          ].join('\n'),
        );
        const result = await execa(process.execPath, ['--import', tsxLoader, probe], {
          cwd: repo.dir,
          env: {
            PATH: process.env.PATH,
            HOME: await tempDirectory(),
            ANTHROPIC_API_KEY: faker.string.alphanumeric(20),
            ...env,
          },
          extendEnv: false,
          reject: false,
          input,
        });
        if (result.exitCode !== 0) console.error(result.stderr);
        return result;
      },
      runThroughSymlink: async (processArguments: string[]) => {
        const installed = path.join(await tempDirectory(), 'jig.ts');
        await symlink(fileURLToPath(new URL('./main.ts', import.meta.url)), installed);
        return execa(process.execPath, ['--import', tsxLoader, installed, ...processArguments], {
          reject: false,
        });
      },
      importAndBuildInSubprocess: async (processArguments: string[]) => {
        const completionMarker = faker.string.uuid();
        const importer = path.join(await tempDirectory(), 'import-composition.mjs');
        await writeFile(
          importer,
          [
            `import { buildJigCli } from ${JSON.stringify(new URL('./main.ts', import.meta.url).href)};`,
            'buildJigCli();',
            `process.stdout.write(${JSON.stringify(completionMarker)});`,
          ].join('\n'),
        );
        const result = await execa(
          process.execPath,
          ['--import', 'tsx', importer, ...processArguments],
          { reject: false },
        );
        return { result, completionMarker };
      },
      openRuntimesInSubprocess: async (environment: Record<string, string>) => {
        const directory = await tempDirectory();
        const probe = path.join(directory, 'open-runtimes.mjs');
        const source = (file: string) => JSON.stringify(new URL(file, import.meta.url).href);
        await writeFile(
          probe,
          [
            "import { registerHooks } from 'node:module';",
            'const loaded = [];',
            'registerHooks({',
            '  resolve(specifier, context, nextResolve) {',
            '    const resolved = nextResolve(specifier, context);',
            "    if (resolved.url.includes('/@opentelemetry/')) loaded.push(resolved.url);",
            '    return resolved;',
            '  },',
            '});',
            `await import(${source('./main.ts')});`,
            `const { runRuntimeFactory } = await import(${source('./run-runtime.ts')});`,
            `const { sandboxRuntimeFactory } = await import(${source('./sandbox-runtime.ts')});`,
            `const { parseEnvironment } = await import(${source('../config/environment.ts')});`,
            `const { loadConfig } = await import(${source('../config/load-config.ts')});`,
            `const files = await import(${source('../adapters/filesystem/config-source.ts')});`,
            `const repoRoot = ${JSON.stringify(directory)};`,
            'const configSource = files.configFileSource(files.configDestination(repoRoot));',
            'const request = {',
            '  repoRoot,',
            "  logFormat: 'json',",
            `  environment: parseEnvironment(${JSON.stringify(environment)}, repoRoot).unwrap(),`,
            '  configSource,',
            '  config: loadConfig(configSource).unwrap(),',
            '};',
            "const runtime = await runRuntimeFactory('0.0.0', { logLevel: 'silent' })(request);",
            'await runtime.dispose();',
            "const sandbox = await sandboxRuntimeFactory({ logLevel: 'silent' })(request);",
            'await sandbox.dispose();',
            'process.stdout.write(JSON.stringify(loaded));',
          ].join('\n'),
        );
        const result = await execa(process.execPath, ['--import', 'tsx', probe], {
          cwd: process.cwd(),
          env: { PATH: process.env.PATH },
          extendEnv: false,
          reject: false,
        });
        const loaded: string[] = result.exitCode === 0 ? JSON.parse(result.stdout) : [];
        return { result, loaded };
      },
    };
  }
});
