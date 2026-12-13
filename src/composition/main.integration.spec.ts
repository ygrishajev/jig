import { faker } from '@faker-js/faker';
import { execa } from 'execa';
import { copyFile, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

import { tempDirectory } from '../../tests/support/temp-directory.js';
import { jigPackageVersion } from '../adapters/filesystem/package-version.js';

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

  it('loads neither OpenTelemetry nor the log transport for a run with telemetry off', async () => {
    const { startTelemetryOffInSubprocess } = setup();

    const { result, reportingLibraries } = await startTelemetryOffInSubprocess();

    expect(result.exitCode).toBe(0);
    expect(reportingLibraries()).toEqual({ telemetry: null, loaded: [] });
  }, 30_000);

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
      startTelemetryOffInSubprocess: async () => {
        const repoRoot = await tempDirectory();
        const built = await builtPackage();
        const starter = path.join(await tempDirectory(), 'start-telemetry-off.mjs');
        const moduleUrl = (file: string) =>
          JSON.stringify(pathToFileURL(path.join(built, 'dist', file)).href);
        await writeFile(
          starter,
          [
            "import { registerHooks } from 'node:module';",
            'const loaded = [];',
            'registerHooks({',
            '  resolve: (specifier, context, nextResolve) => {',
            '    const resolved = nextResolve(specifier, context);',
            '    loaded.push(resolved.url);',
            '    return resolved;',
            '  },',
            '});',
            `const { buildJigCli } = await import(${moduleUrl('composition/main.js')});`,
            `const { runRuntimeFactory } = await import(${moduleUrl('composition/run-runtime.js')});`,
            `const { parseEnvironment } = await import(${moduleUrl('config/environment.js')});`,
            'buildJigCli();',
            'const environment = parseEnvironment({}, process.cwd()).unwrap();',
            `const runtime = runRuntimeFactory('0.0.0')({ repoRoot: ${JSON.stringify(repoRoot)}, config: {}, environment, logFormat: 'json' });`,
            'const telemetry = await runtime.run.sandbox.startTelemetry();',
            'const reporting = loaded.filter((url) => /[/\\\\](@opentelemetry|pino-opentelemetry-transport)[/\\\\]/.test(url));',
            'process.stdout.write(JSON.stringify({ telemetry: telemetry ?? null, loaded: reporting }));',
          ].join('\n'),
        );
        const result = await execa(process.execPath, [starter], {
          cwd: repoRoot,
          env: { PATH: process.env.PATH, HOME: repoRoot },
          extendEnv: false,
          reject: false,
        });
        return {
          result,
          reportingLibraries: (): unknown => JSON.parse(result.stdout),
        };
      },
    };
  }
});

/** jig compiled as it is published, beside its manifest and dependencies, so plain node runs it. */
async function builtPackage(): Promise<string> {
  const packageRoot = await tempDirectory('jig-built-');
  const repository = fileURLToPath(new URL('../../', import.meta.url));
  await execa(process.execPath, [
    createRequire(import.meta.url).resolve('typescript/bin/tsc'),
    '-p',
    path.join(repository, 'tsconfig.build.json'),
    '--outDir',
    path.join(packageRoot, 'dist'),
  ]);
  await copyFile(path.join(repository, 'package.json'), path.join(packageRoot, 'package.json'));
  await symlink(path.join(repository, 'node_modules'), path.join(packageRoot, 'node_modules'));
  return packageRoot;
}
