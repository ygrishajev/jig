import { faker } from '@faker-js/faker';
import { execa } from 'execa';
import { access, mkdir, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { simpleGit } from 'simple-git';
import { describe, expect, it } from 'vitest';

import { runId } from '../../tests/support/builders.js';
import { tempDirectory } from '../../tests/support/temp-directory.js';
import { createTempRepo } from '../../tests/support/temp-repo.js';
import { jigPackageVersion } from '../adapters/filesystem/package-version.js';

/** TEST-NET-1: routable nowhere, so nothing is ever exported to it. */
const UNREACHABLE_COLLECTOR = 'http://192.0.2.1:4318';

const tsxLoader = createRequire(import.meta.url).resolve('tsx');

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
    expect(result.stderr).toContain('logFormat');
  }, 30_000);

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
      aRequestFile: async (repo: { dir: string }) => {
        const request = path.join(repo.dir, 'request.md');
        await writeFile(request, `# ${faker.lorem.sentence()}\n\n${faker.lorem.paragraph()}\n`);
        return request;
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
