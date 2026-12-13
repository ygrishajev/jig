import { faker } from '@faker-js/faker';
import { execa } from 'execa';
import { symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { tempDirectory } from '../../tests/support/temp-directory.js';
import { jigPackageVersion } from '../adapters/filesystem/package-version.js';

/** TEST-NET-1: routable nowhere, so nothing is ever exported to it. */
const UNREACHABLE_COLLECTOR = 'http://192.0.2.1:4318';

describe('jig executable', () => {
  it('shows the GitHub command help outside a repository and without a token', async () => {
    const { runExecutable } = setup();

    const result = await runExecutable(['github', 'implement', '--help']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('--issue');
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
      runExecutable: async (processArguments: string[]) =>
        execa(
          process.execPath,
          [
            '--import',
            createRequire(import.meta.url).resolve('tsx'),
            fileURLToPath(new URL('./main.ts', import.meta.url)),
            ...processArguments,
          ],
          {
            cwd: await tempDirectory(),
            env: { PATH: process.env.PATH },
            extendEnv: false,
            reject: false,
          },
        ),
      runThroughSymlink: async (processArguments: string[]) => {
        const installed = path.join(await tempDirectory(), 'jig.ts');
        await symlink(fileURLToPath(new URL('./main.ts', import.meta.url)), installed);
        return execa(
          process.execPath,
          [
            '--import',
            createRequire(import.meta.url).resolve('tsx'),
            installed,
            ...processArguments,
          ],
          { reject: false },
        );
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
