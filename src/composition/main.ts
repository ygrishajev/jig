#!/usr/bin/env node
import type { Command } from 'commander';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { configDestination, configFileSource } from '../adapters/filesystem/config-source.js';
import { jigPackageVersion } from '../adapters/filesystem/package-version.js';
import { presetDirectoriesSource } from '../adapters/filesystem/preset-source.js';
import { githubOriginName } from '../adapters/git/github-origin.js';
import { GitOrchestrationStore } from '../adapters/git/orchestration-ref.js';
import { ensureRepositoryRoot } from '../adapters/git/repository.js';
import { GitRunBranches } from '../adapters/git/run-branches.js';
import { OctokitGithub } from '../adapters/github/octokit-github.js';
import { readCredentialsFile } from '../adapters/local-store/credentials-file.js';
import { LocalRunRecords } from '../adapters/local-store/local-run-records.js';
import { createConsoleLogger, defaultLogFormat } from '../adapters/logging/create-logger.js';
import { RepositoryRunStores } from '../adapters/run-store/repository-run-stores.js';
import { askForAgents } from '../adapters/terminal/ask-for-agents.js';
import { askForCredential } from '../adapters/terminal/ask-for-credential.js';
import { askForPreset } from '../adapters/terminal/ask-for-preset.js';
import { processRequestInputs } from '../adapters/terminal/standard-input.js';
import {
  buildSandboxImage,
  implementGithubIssue,
  initRepository,
  type JigOperations,
  listPresets,
  type OperationContext,
  readRunStatus,
  type RepositorySources,
  startOrResumeRun,
} from '../app/api.js';
import type { CommandIo } from '../cli/command-io.js';
import { registerGithubCommands } from '../cli/commands/github.js';
import { exitWhenDone } from '../cli/exit-when-done.js';
import { buildCli } from '../cli/main.js';
import type { FailureOutput } from '../cli/with-error-handling.js';
import { runRuntimeFactory, type RunRuntimeWiring } from './run-runtime.js';
import { systemClock } from './runtime-wiring.js';
import { sandboxRuntimeFactory } from './sandbox-runtime.js';

/** `runtime` replaces parts of the run runtime's wiring, so a spec can run the real CLI over fakes. */
export function buildJigCli({
  failureOutput,
  runtime,
}: { failureOutput?: FailureOutput; runtime?: Partial<RunRuntimeWiring> } = {}): Command {
  const operations = composeOperations(runtime);
  const program = buildCli(operations, commandIo, jigVersion, failureOutput);
  registerGithubCommands(program, operations.implementIssue, commandIo, failureOutput);
  return program;
}

function composeOperations(runtime: Partial<RunRuntimeWiring> = {}): JigOperations {
  const openRunRuntime = runRuntimeFactory(jigVersion, runtime);
  return {
    run: (input) =>
      startOrResumeRun(
        {
          ...repositorySources,
          context: processContext,
          askForPreset,
          openRuntime: openRunRuntime,
        },
        input,
      ),
    status: (input) =>
      readRunStatus(
        {
          ...repositorySources,
          context: processContext,
          runRecordsAt: (repoRoot) => new LocalRunRecords(repoRoot),
          runStoresAt: (repoRoot) =>
            new RepositoryRunStores(repoRoot, { jigVersion, clock: systemClock }),
        },
        input,
      ),
    listPresets: () => listPresets({ ...repositorySources, context: processContext }),
    init: (input) =>
      initRepository(
        {
          ...repositorySources,
          context: processContext,
          openSandboxRuntime,
          askForAgents,
          askForCredential,
        },
        input,
      ),
    buildImage: (input) =>
      buildSandboxImage(
        { ...repositorySources, context: processContext, openSandboxRuntime, askForPreset },
        input,
      ),
    implementIssue: (input) =>
      implementGithubIssue(
        {
          ...repositorySources,
          context: processContext,
          askForPreset,
          openRuntime: openRunRuntime,
          githubFor: (token) => OctokitGithub.authenticated(token),
          githubOriginName,
          publicationAt: (repoRoot) => ({
            receipts: new GitOrchestrationStore(repoRoot),
            runBranches: new GitRunBranches(repoRoot),
          }),
        },
        input,
      ),
  };
}

const jigVersion = jigPackageVersion();

const repositorySources: RepositorySources = {
  ensureRepositoryRoot,
  readSavedCredentials: readCredentialsFile,
  configSourceFor: (repoRoot, configPath) =>
    configFileSource(configDestination(repoRoot, configPath)),
  presetSourceFor: (places) => presetDirectoriesSource(places),
};

/** Read when an operation runs, not when the CLI is built. */
const processContext = (): OperationContext => ({
  cwd: process.cwd(),
  environment: process.env,
  fallbackHomeDirectory: homedir(),
});

const openSandboxRuntime = sandboxRuntimeFactory();

const commandIo: CommandIo = {
  requestInputs: processRequestInputs(),
  outcomeLog: (format) => createConsoleLogger(format),
  defaultLogFormat: defaultLogFormat(),
  print: (text) => console.log(text),
};

/**
 * A globally installed CLI is invoked through a symlink, so the invoked path is resolved
 * before comparing it with this module's own path.
 */
const isMainModule =
  process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);

/**
 * Every operation releases what it built before its command resolves, so the output is flushed
 * and the process ends only once the application has closed.
 */
export async function runJigExecutable(
  processArguments: string[],
  program: Pick<Command, 'parseAsync'> = buildJigCli(),
  exit: () => Promise<void> = exitWhenDone,
): Promise<void> {
  await program.parseAsync(processArguments);
  await exit();
}

if (isMainModule) await runJigExecutable(process.argv);
