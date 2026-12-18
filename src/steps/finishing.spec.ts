import { faker } from '@faker-js/faker';
import { Result } from 'better-result';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import {
  aFeaturePlan,
  aFinalCheckResult,
  aRunState,
  aRunStateIn,
  aSlice,
  aVerification,
  runSettings,
} from '../../tests/support/builders.js';
import { FakeWorkspace } from '../../tests/support/fake-workspace.js';
import { type AgentScript, FakeAgentSession } from '../../tests/support/fakes.js';
import { tempDirectory } from '../../tests/support/temp-directory.js';
import { unwrap } from '../../tests/support/unwrap.js';
import type { RunState } from '../domain/run-state.js';
import type { RunSettings } from '../domain/settings.js';
import type { Slice } from '../domain/slice.js';
import type { RunStep } from '../flow/define-flow.js';
import { AgentRunFailed } from '../ports/agent-session.js';
import type { FailedOutputs } from '../ports/failed-outputs.js';
import { MergeFailed, RepoFileReadFailed, type Workspace } from '../ports/workspace.js';
import { describePullRequest, mergeRunBranch } from './finishing.js';
import { DEFAULT_PR_TEMPLATE } from './pull-request-description.js';

describe('describePullRequest', () => {
  it("fills the repository's first pull request template that is there, past the missing ones", async () => {
    const template = `## ${faker.word.noun()}\n\n<!-- ${faker.lorem.sentence()} -->`;
    const laterTemplate = `## ${faker.lorem.words(3)}`;
    const body = faker.lorem.paragraphs();
    const { run, agent, writeRepoFile } = setup({ describer: { output: { body } } });
    writeRepoFile('.github/PULL_REQUEST_TEMPLATE.md', template);
    writeRepoFile('pull_request_template.md', laterTemplate);

    const outcome = (await run(describePullRequest)).unwrap();

    expect(agent.calls[0].prompt).toContain(template);
    expect(agent.calls[0].prompt).not.toContain(laterTemplate);
    expect(outcome.type === 'described' && outcome.body.startsWith(body)).toBe(true);
  });

  it('gives the describer the request the run started from', async () => {
    const request = faker.lorem.paragraphs();
    const { run, agent } = setup({
      describer: { output: { body: faker.lorem.paragraphs() } },
      state: { request },
    });

    (await run(describePullRequest)).unwrap();

    expect(agent.calls[0].prompt).toContain(request);
  });

  it("gives the describer jig's own template when the repository has none", async () => {
    const { run, agent } = setup({ describer: { output: { body: faker.lorem.paragraphs() } } });

    (await run(describePullRequest)).unwrap();

    expect(agent.calls[0].prompt).toContain(DEFAULT_PR_TEMPLATE);
  });

  it('stops on a template it cannot read, before any later candidate or the describer', async () => {
    const failure = new RepoFileReadFailed({ message: faker.lorem.sentence(), cause: undefined });
    const { run, agent, workspace, writeRepoFile, makeUnreadable } = setup({
      describer: { output: { body: faker.lorem.paragraphs() } },
    });
    makeUnreadable('.github/pull_request_template.md', failure);
    writeRepoFile('.github/PULL_REQUEST_TEMPLATE.md', faker.lorem.paragraph());

    const described = await run(describePullRequest);

    expect(described.isErr() && described.error).toBe(failure);
    expect(workspace.readRepoFile).toHaveBeenCalledOnce();
    expect(agent.calls).toHaveLength(0);
  });

  it('falls back to its own description when the describer fails', async () => {
    const plan = aFeaturePlan();
    const { run } = setup({
      describer: { fail: new AgentRunFailed({ message: faker.lorem.sentence() }) },
      state: { plan },
    });

    const outcome = (await run(describePullRequest)).unwrap();

    expect(outcome.type === 'described' && outcome.body).toContain(plan.summary);
  });

  it('reports what jig verified in the description the describer filled in', async () => {
    const verifyCommand = `npm run ${faker.word.verb()}`;
    const { run } = setup({
      describer: { output: { body: faker.lorem.paragraphs() } },
      settings: runSettings({ verifyCommand }),
      state: {
        slices: [
          aSlice({
            order: 0,
            status: 'approved',
            verification: aVerification({ command: verifyCommand }),
          }),
        ],
      },
    });

    const outcome = (await run(describePullRequest)).unwrap();

    expect(outcome.type === 'described' && outcome.body).toContain('### Verification by jig');
    expect(outcome.type === 'described' && outcome.body).toContain(
      `\`${verifyCommand}\` passed in the sandbox on every slice (1/1).`,
    );
  });

  it('reports what jig verified in its own description when the describer fails', async () => {
    const verifyCommand = `npm run ${faker.word.verb()}`;
    const { run } = setup({
      describer: { fail: new AgentRunFailed({ message: faker.lorem.sentence() }) },
      settings: runSettings({ verifyCommand }),
      state: {
        slices: [
          aSlice({
            order: 0,
            status: 'approved',
            verification: aVerification({ command: verifyCommand }),
          }),
        ],
      },
    });

    const outcome = (await run(describePullRequest)).unwrap();

    expect(outcome.type === 'described' && outcome.body).toContain('### Verification by jig');
    expect(outcome.type === 'described' && outcome.body).toContain(
      `\`${verifyCommand}\` passed in the sandbox on every slice (1/1).`,
    );
  });

  it('keeps the reviewer feedback of a slice that did not get approved', async () => {
    const lastFeedback = faker.lorem.sentence();
    const { run } = setup({
      describer: { fail: new AgentRunFailed({ message: faker.lorem.sentence() }) },
      state: { slices: [aSlice({ status: 'stuck', lastFeedback })] },
    });

    const outcome = (await run(describePullRequest)).unwrap();

    expect(outcome.type === 'described' && outcome.body).toContain(`> ${lastFeedback}`);
  });

  it('gives the describer the persisted final-check result to state as fact', async () => {
    const command = `npm run ${faker.word.verb()}`;
    const gap = faker.lorem.sentence();
    const finalCheck = aFinalCheckResult({
      verified: false,
      command,
      fulfilled: false,
      gaps: [gap],
      round: 2,
    });
    const { run, agent } = setup({
      describer: { output: { body: faker.lorem.paragraphs() } },
      state: { finalCheck },
    });

    await run(describePullRequest);

    expect(agent.calls[0].prompt).toContain(`Round completed: ${finalCheck.round}`);
    expect(agent.calls[0].prompt).toContain(
      `\`${command}\` failed in the sandbox for the run branch.`,
    );
    expect(agent.calls[0].prompt).toContain(`1. ${gap}`);
  });

  it('reports the whole-run findings in its own description when the describer fails', async () => {
    const command = `npm run ${faker.word.verb()}`;
    const gap = faker.lorem.sentence();
    const { run } = setup({
      describer: { fail: new AgentRunFailed({ message: faker.lorem.sentence() }) },
      state: {
        finalCheck: aFinalCheckResult({
          verified: false,
          command,
          fulfilled: false,
          gaps: [gap],
          round: 2,
        }),
      },
    });

    const outcome = (await run(describePullRequest)).unwrap();

    expect(outcome.type === 'described' && outcome.body).toContain('### Deviations by jig');
    expect(outcome.type === 'described' && outcome.body).toContain(
      `\`${command}\` failed in the sandbox for the run branch.`,
    );
    expect(outcome.type === 'described' && outcome.body).toContain(`1. ${gap}`);
  });

  it('reports the whole-run findings even when the template has no deviations section', async () => {
    const gap = faker.lorem.sentence();
    const command = `npm run ${faker.word.verb()}`;
    const template = `## ${faker.word.noun()}\n\n<!-- ${faker.lorem.sentence()} -->`;
    const { run, writeRepoFile } = setup({
      describer: { output: { body: faker.lorem.paragraphs() } },
      state: {
        finalCheck: aFinalCheckResult({
          verified: false,
          command,
          fulfilled: false,
          gaps: [gap],
          round: 2,
        }),
      },
    });
    writeRepoFile('.github/pull_request_template.md', template);

    const outcome = (await run(describePullRequest)).unwrap();

    expect(outcome.type === 'described' && outcome.body).toContain('### Deviations by jig');
    expect(outcome.type === 'described' && outcome.body).toContain(
      `\`${command}\` failed in the sandbox for the run branch.`,
    );
    expect(outcome.type === 'described' && outcome.body).toContain(`1. ${gap}`);
  });

  function setup(input: {
    settings?: RunSettings;
    describer?: AgentScript;
    state?: Partial<Omit<RunState, 'phase'>>;
  }) {
    const agent = new FakeAgentSession(faker.system.directoryPath());
    if (input.describer) agent.script('describer', input.describer);
    const files = new Map<string, string>();
    const unreadable = new Map<string, RepoFileReadFailed>();
    const workspace = mock<Workspace>({
      readRepoFile: vi.fn(async (relativePath: string) => {
        const failure = unreadable.get(relativePath);
        return failure ? Result.err(failure) : Result.ok(files.get(relativePath));
      }),
    });
    return {
      agent,
      workspace,
      writeRepoFile: (relativePath: string, contents: string) => files.set(relativePath, contents),
      makeUnreadable: (relativePath: string, failure: RepoFileReadFailed) =>
        unreadable.set(relativePath, failure),
      run: (step: RunStep<'describing'>) =>
        step({
          state: aRunStateIn('describing', input.state),
          ports: { agent, workspace, failedOutputs: mock<FailedOutputs>() },
          settings: input.settings ?? runSettings(),
        }),
    };
  }
});

describe('mergeRunBranch', () => {
  it('merges the run branch once its tip is what the last slice was approved at', async () => {
    const { merge, workspace, commit } = await setup();
    const slices: Slice[] = [];
    for (const order of [0, 1, 2]) {
      slices.unshift(aSlice({ order, status: 'approved', commit: await commit() }));
    }

    expect(unwrap(await merge(slices))).toEqual({ type: 'merged' });
    expect(workspace.merged).toBe(true);
  });

  it('refuses to merge when the branch tip is not what was last approved', async () => {
    const { merge, workspace, commit } = await setup();
    const approved = aSlice({ status: 'approved', commit: await commit() });
    await commit();

    const refusal = await merge([approved]);

    expect(refusal.isErr() && refusal.error).toBeInstanceOf(MergeFailed);
    expect(workspace.merged).toBe(false);
  });

  it('leaves the branch to the operator, unmerged, when the run no longer merges', async () => {
    const { merge, workspace, commit } = await setup({ mergeMode: 'manual' });
    const slices = [aSlice({ status: 'approved', commit: await commit() })];

    expect(unwrap(await merge(slices))).toEqual({ type: 'mergeSkipped' });
    expect(workspace.mergeAttempts).toBe(0);
  });

  it('sees a branch the operator already merged as merged', async () => {
    const { merge, workspace, commit } = await setup({ mergeMode: 'manual' });
    const slices = [aSlice({ status: 'approved', commit: await commit() })];
    workspace.mergeByHand();

    expect(unwrap(await merge(slices))).toEqual({ type: 'merged' });
    expect(workspace.mergeAttempts).toBe(0);
  });

  async function setup(settings: Partial<RunSettings> = {}) {
    const agent = new FakeAgentSession(await tempDirectory());
    const workspace = new FakeWorkspace(agent);
    const merge = (slices: Slice[]) =>
      mergeRunBranch({
        state: aRunState({ phase: 'merging', slices }),
        ports: { agent, workspace, failedOutputs: mock<FailedOutputs>() },
        settings: runSettings(settings),
      });
    const commit = async () => {
      workspace.commitOnHost();
      return unwrap(await workspace.headCommit());
    };
    return { merge, workspace, commit };
  }
});
