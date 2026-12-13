import { faker } from '@faker-js/faker';
import { panic, Result } from 'better-result';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { describe, expect, it, vi } from 'vitest';

import {
  aDescription,
  approval,
  fulfillment,
  scriptPlanning,
  scriptWholeRun,
} from '../../tests/support/agent-scripts.js';
import { aPlannedSlice, everyStepOn, implementingPlanSteps } from '../../tests/support/builders.js';
import { anIssue, FakeGithub } from '../../tests/support/fake-github.js';
import { FakeAgentSession } from '../../tests/support/fakes.js';
import { openRunWorktree, sandboxCloneOf } from '../../tests/support/open-run-worktree.js';
import { recordingTelemetry } from '../../tests/support/recording-telemetry.js';
import {
  operationContextIn,
  realRepositorySources,
} from '../../tests/support/repository-sources.js';
import { createRemote } from '../../tests/support/temp-repo.js';
import { unwrap } from '../../tests/support/unwrap.js';
import { githubOriginName } from '../adapters/git/github-origin.js';
import { GitOrchestrationStore } from '../adapters/git/orchestration-ref.js';
import { GitRunBranches } from '../adapters/git/run-branches.js';
import { createConsoleLogger, createRunLogger } from '../adapters/logging/create-logger.js';
import { GitRemoteRunStore } from '../adapters/run-store/git-remote-run-store.js';
import { sandcastleSessionOptions } from '../adapters/sandcastle/open-session.js';
import { runRuntimeFactory } from '../composition/run-runtime.js';
import { runSettingsFrom } from '../config/load-config.js';
import { type RunId, runIdFor } from '../domain/run-id.js';
import { runBranchFor } from '../domain/run-state.js';
import {
  implementGithubIssue,
  type IssueCapabilities,
  type RunRuntime,
  type RuntimeRequest,
} from './api.js';

describe('implementGithubIssue on real git', () => {
  it('publishes a finished run once, from any clone, without merging it or showing the sandbox a GitHub token, exporting its records before telemetry shuts down', async () => {
    const {
      implement,
      implementFromFreshClone,
      github,
      dir,
      id,
      issue,
      store,
      key,
      agent,
      sessionCredentials,
      telemetry,
    } = await setup({ auto: true, holdShutdown: true });
    const before = await simpleGit(dir).revparse(['HEAD']);
    let completed = false;
    const implementing = implement().then((result) => {
      completed = true;
      return result;
    });
    await vi.waitFor(() => expect(telemetry.timeline).toContain('shutdown'), { timeout: 30_000 });
    const completedBeforeShutdownFinished = completed;
    telemetry.finishShutdown();
    const outcome = unwrap(await implementing);
    expect(completedBeforeShutdownFinished).toBe(false);
    expect(telemetry.timeline.indexOf('shutdown')).toBe(
      telemetry.timeline.lastIndexOf('record') + 1,
    );
    const recordOf = (event: string) =>
      telemetry.records.findIndex((record) => record.attributes?.event === event);
    const finished = recordOf('runFinished');
    const published = recordOf('githubIssueRunFinished');
    expect(telemetry.records[finished]?.spanId).toBe(telemetry.spanNamed('jig.run'));
    expect(telemetry.records[published]?.spanId).toBeUndefined();
    expect(published).toBeGreaterThan(finished);
    const pr = github.pullRequests.get(runBranchFor(id));
    expect(outcome).toEqual({ kind: 'pullRequest', url: pr?.url, reused: false });
    expect(pr).toMatchObject({ draft: false, base: github.defaultBranch });
    expect(pr?.body).toContain(`Closes #${issue.number}`);
    expect(github.commentsMade).toBe(0);
    expect(await simpleGit(dir).revparse(['HEAD'])).toBe(before);
    expect(await simpleGit(dir).listRemote(['origin', `refs/jig/${id}`])).not.toBe('');
    expect(await simpleGit(dir).listRemote(['origin', `refs/heads/${runBranchFor(id)}`])).not.toBe(
      '',
    );
    expect(
      await simpleGit(dir).listRemote(['origin', `refs/heads/${github.defaultBranch}`]),
    ).toContain(before);
    expect(unwrap(await store.read()).receipts[key]).toMatchObject({ url: pr?.url });
    expect(await simpleGit(dir).show(['refs/jig/_orchestration:orchestration.json'])).toContain(
      pr?.url,
    );
    const calls = agent.calls.length;
    expect(unwrap(await implementFromFreshClone())).toEqual({
      kind: 'pullRequest',
      url: pr?.url,
      reused: true,
    });
    expect(agent.calls).toHaveLength(calls);
    expect(unwrap(await new GitRemoteRunStore(dir).load(id))?.phase).toBe('done');
    expect(sessionCredentials).toHaveLength(1);
    for (const credentials of sessionCredentials) {
      expect(credentials).not.toHaveProperty('GITHUB_TOKEN');
      expect(credentials).not.toHaveProperty('GH_TOKEN');
    }
  });

  it('refuses a finished run that changes a workflow without publishing its code', async () => {
    const { implement, github, dir, id, store, key, workflow } = await setup({ workflow: true });

    const outcome = unwrap(await implement());

    const saved = unwrap(await new GitRemoteRunStore(dir).peek(id));
    const revision = saved?.codeRevision ?? '';
    expect(outcome).toEqual({ kind: 'refused', paths: [workflow], url: github.comments[0].url });
    expect(unwrap(await store.read()).refusals).toEqual({
      [`${key}@${revision}`]: { runId: id, revision, paths: [workflow] },
    });
    expect(await remoteBranch(dir, id)).toBe('');
    expect(await remoteHasObject(dir, revision)).toBe(false);
    expect(github.prsOpened).toBe(0);
    expect(github.pullRequests.size).toBe(0);
  });

  async function setup({
    auto = false,
    workflow = false,
    holdShutdown = false,
  }: { auto?: boolean; workflow?: boolean; holdShutdown?: boolean } = {}) {
    const remote = await createRemote();
    const dir = await remote.cloneOf();
    const github = new FakeGithub();
    const issue = anIssue();
    github.issues.set(issue.number, issue);
    const repository = { owner: faker.string.alpha(10), repo: faker.string.alpha(10) };
    const key = `${repository.owner}/${repository.repo}#${issue.number}`;
    const id = runIdFor({ name: issue.title, key });
    const telemetry = recordingTelemetry({ holdShutdown });
    const imageName = faker.string.alpha(10);
    const workflowPath = `.github/workflows/${faker.string.alpha(8)}.yml`;
    const agent = new FakeAgentSession(
      sandboxCloneOf(dir, id),
      () => ({ exitCode: 0, output: '' }),
      path.join(dir, '.jig', id, 'workspace'),
    );
    if (workflow) {
      scriptPlanning(agent, [aPlannedSlice({ description: implementingPlanSteps(1) })]);
      agent.script('implementer', { files: { [workflowPath]: 'on: push' } });
      agent.script('reviewer', approval(), fulfillment());
      agent.script('describer', aDescription());
    } else scriptWholeRun(agent);
    const sessionCredentials: Record<string, string>[] = [];
    const quietConsole = { write: () => {} };
    const openSandboxedRuntime = runRuntimeFactory(faker.system.semver(), {
      logLevel: 'info',
      consoleLog: (format, level, exported) =>
        createConsoleLogger(format, level, { console: quietConsole, exported }),
      runLog: (format, logFile, level, exported) =>
        createRunLogger(format, logFile, level, { console: quietConsole, exported }),
      startTelemetry: async () => telemetry.telemetry,
      runSettings: (config) => ({
        ...runSettingsFrom(config),
        maxStepRetries: 0,
        retryDelayMs: 0,
      }),
      openSession: async (context, input) => {
        const { run, agentCalls } = input;
        const options = unwrap(sandcastleSessionOptions({ ...context, imageName }, input));
        sessionCredentials.push(options.credentials);
        await openRunWorktree({ repoRoot: context.repoRoot, ...run });
        if (!agentCalls) panic('A run opened its sandbox without recording its agent calls');
        return Result.ok(agent.recordCallsTo(agentCalls.calls));
      },
    });
    const openRuntime = (request: RuntimeRequest): Promise<RunRuntime> =>
      openSandboxedRuntime({
        ...request,
        config: {
          ...request.config,
          ...everyStepOn(),
          sandboxImage: imageName,
          mergeMode: auto ? 'auto' : 'manual',
          designGate: 'auto',
          reviewCycleCap: 1,
        },
      });
    const environment = {
      GITHUB_TOKEN: faker.string.alphanumeric(20),
      GH_TOKEN: faker.string.alphanumeric(20),
      GITHUB_REPOSITORY: `${repository.owner}/${repository.repo}`,
    };
    const capabilitiesIn = (cwd: string): IssueCapabilities => ({
      ...realRepositorySources(),
      context: () =>
        operationContextIn(cwd, {
          ANTHROPIC_API_KEY: faker.string.alphanumeric(20),
          ...environment,
        }),
      askForPreset: async () => undefined,
      openRuntime,
      githubFor: () => github,
      githubOriginName,
      publicationAt: (repoRoot) => ({
        receipts: new GitOrchestrationStore(repoRoot),
        runBranches: new GitRunBranches(repoRoot),
      }),
    });
    const implementIn = (cwd: string) =>
      implementGithubIssue(capabilitiesIn(cwd), {
        issueNumber: issue.number,
        logFormat: 'json',
      });
    return {
      dir,
      telemetry,
      workflow: workflowPath,
      sessionCredentials,
      id,
      issue,
      key,
      agent,
      github,
      store: new GitOrchestrationStore(dir),
      implement: () => implementIn(dir),
      implementFromFreshClone: async () => implementIn(await remote.cloneOf()),
    };
  }
});

function remoteBranch(dir: string, id: RunId) {
  return simpleGit(dir).listRemote(['origin', `refs/heads/${runBranchFor(id)}`]);
}

async function remoteHasObject(dir: string, object: string) {
  const origin = (await simpleGit(dir).remote(['get-url', 'origin']))?.trim() ?? '';
  return simpleGit(origin)
    .raw(['cat-file', '-t', object])
    .then(
      () => true,
      () => false,
    );
}
