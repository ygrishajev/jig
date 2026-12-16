import { faker } from '@faker-js/faker';
import { panic } from 'better-result';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  aContext,
  aFeaturePlan,
  aPlannedSlice,
  aRunState,
  aRunStateIn,
  designDocs,
  implementingPlanSteps,
  planWithSteps,
  runSettings,
} from '../../tests/support/builders.js';
import { FakeWorkspace } from '../../tests/support/fake-workspace.js';
import { type AgentScript, FakeAgentSession } from '../../tests/support/fakes.js';
import { tempDirectory } from '../../tests/support/temp-directory.js';
import { RepositoryChanged } from '../domain/errors.js';
import { checkPlanCoverage } from '../domain/plan-coverage.js';
import type { RunPhase, RunStateIn } from '../domain/run-state.js';
import type { RunSettings } from '../domain/settings.js';
import type { PlannedSlice } from '../domain/slice.js';
import type { RunStep } from '../flow/define-flow.js';
import { AgentOutputInvalid, AgentRunFailed } from '../ports/agent-session.js';
import {
  applyDesignGate,
  buildContext,
  planFeature,
  sliceThePlan,
  writeDesign,
} from './planning.js';

describe('planning steps', () => {
  it('builds the context from what the planner reports about the request', async () => {
    const context = aContext();
    const { run, agent } = await setup({ turns: [{ output: context }] });
    const state = aRunState();

    expect((await run(buildContext, state)).unwrap()).toEqual({ type: 'contextBuilt', context });
    expect(agent.calls[0]).toMatchObject({ role: 'planner' });
    expect(agent.calls[0].prompt).toContain(state.request);
  });

  it('plans the feature from the request and the repository summary', async () => {
    const plan = aFeaturePlan();
    const context = aContext();
    const { run, agent } = await setup({ turns: [{ output: plan }] });

    expect((await run(planFeature, aRunStateIn('planning', { context }))).unwrap()).toEqual({
      type: 'featurePlanned',
      plan,
    });
    expect(agent.calls[0].prompt).toContain(context.repoSummary);
  });

  it('returns the design and plan documents instead of having them written to disk', async () => {
    const docs = designDocs();
    const { run } = await setup({ turns: [{ output: docs }] });

    const outcome = await run(
      writeDesign,
      aRunStateIn('designing', { context: aContext(), plan: aFeaturePlan() }),
    );

    expect(outcome.unwrap()).toEqual({ type: 'designWritten', docs });
  });

  it('slices the plan document', async () => {
    const slices = [
      aPlannedSlice({ description: implementingPlanSteps(1) }),
      aPlannedSlice({ description: implementingPlanSteps(1) }),
    ];
    const docs = designDocs();
    const { run, agent } = await setup({ turns: [{ output: slices }] });

    expect((await run(sliceThePlan, aRunStateIn('slicing', { docs }))).unwrap()).toEqual({
      type: 'sliced',
      slices,
    });
    expect(agent.calls).toHaveLength(1);
    expect(agent.calls[0].prompt).toContain(docs.plan);
  });

  it('takes the corrected answer when the first slice plan fails the coverage check', async () => {
    const docs = designDocs({ plan: planWithSteps(1, 2) });
    const unanswered = [aPlannedSlice({ description: implementingPlanSteps(1) })];
    const corrected = [
      aPlannedSlice({ description: implementingPlanSteps(1) }),
      aPlannedSlice({ description: implementingPlanSteps(2) }),
    ];
    const { run, agent } = await setup({ turns: [{ output: unanswered }, { output: corrected }] });
    const problems = coverageProblems(docs.plan, unanswered);

    expect((await run(sliceThePlan, aRunStateIn('slicing', { docs }))).unwrap()).toEqual({
      type: 'sliced',
      slices: corrected,
    });
    expect(agent.calls).toHaveLength(2);
    expect(agent.calls[0].prompt).not.toContain(problems);
    expect(agent.calls[1].prompt).toContain(docs.plan);
    expect(agent.calls[1].prompt).toContain(problems);
  });

  it("returns the second answer's coverage problems after one failed correction", async () => {
    const docs = designDocs({ plan: planWithSteps(1, 2) });
    const unanswered = [aPlannedSlice({ description: implementingPlanSteps(1) })];
    const overreaching = [aPlannedSlice({ description: implementingPlanSteps(3) })];
    const { run, agent } = await setup({
      turns: [{ output: unanswered }, { output: overreaching }],
    });

    const result = await run(sliceThePlan, aRunStateIn('slicing', { docs }));

    expect(agent.calls).toHaveLength(2);
    expect(result.isErr() && result.error).toBeInstanceOf(AgentOutputInvalid);
    expect(result.isErr() && result.error.message).toBe(coverageProblems(docs.plan, overreaching));
  });

  it('rejects a slice plan that repeats an id', async () => {
    const repeated = aPlannedSlice({ description: implementingPlanSteps(1) });
    const { run, agent } = await setup({
      turns: [
        {
          output: [
            repeated,
            aPlannedSlice({ id: repeated.id, description: implementingPlanSteps(1) }),
          ],
        },
      ],
    });

    const result = await run(sliceThePlan, aRunStateIn('slicing', { docs: designDocs() }));

    expect(result.isErr() && result.error).toBeInstanceOf(AgentOutputInvalid);
    expect(result.isErr() && result.error.message).toContain('repeats slice ids');
    expect(result.isErr() && result.error.message).toContain(repeated.id);
    expect(agent.calls).toHaveLength(1);
  });

  it('rejects a slice plan with no slices or with an unsafe id', async () => {
    const empty = await setup({ turns: [{ output: [] }] });
    const unsafe = await setup({
      turns: [
        {
          output: [
            aPlannedSlice({
              id: `${faker.word.noun()} ${faker.word.noun()}`,
              description: implementingPlanSteps(1),
            }),
          ],
        },
      ],
    });

    const emptied = await empty.run(sliceThePlan, aRunStateIn('slicing', { docs: designDocs() }));
    const unsafed = await unsafe.run(sliceThePlan, aRunStateIn('slicing', { docs: designDocs() }));

    expect(emptied.isErr() && emptied.error).toBeInstanceOf(AgentOutputInvalid);
    expect(unsafed.isErr() && unsafed.error).toBeInstanceOf(AgentOutputInvalid);
    expect(empty.agent.calls).toHaveLength(1);
    expect(unsafe.agent.calls).toHaveLength(1);
  });

  it('propagates a failed planner call without asking for a correction', async () => {
    const failure = new AgentRunFailed({ message: faker.lorem.sentence() });
    const { run, agent } = await setup({ turns: [{ fail: failure }] });

    const result = await run(sliceThePlan, aRunStateIn('slicing', { docs: designDocs() }));

    expect(result.isErr() && result.error).toBe(failure);
    expect(agent.calls).toHaveLength(1);
  });

  it('rejects a correction that is not a slice array or repeats an id, without asking again', async () => {
    const docs = designDocs({ plan: planWithSteps(1, 2) });
    const repeated = aPlannedSlice({ description: implementingPlanSteps(1) });
    const shapeless = await setup({
      turns: [
        { output: [aPlannedSlice({ description: implementingPlanSteps(1) })] },
        { output: { slices: implementingPlanSteps(2) } },
      ],
    });
    const duplicated = await setup({
      turns: [
        { output: [aPlannedSlice({ description: implementingPlanSteps(1) })] },
        {
          output: [
            repeated,
            aPlannedSlice({ id: repeated.id, description: implementingPlanSteps(2) }),
          ],
        },
      ],
    });

    const shape = await shapeless.run(sliceThePlan, aRunStateIn('slicing', { docs }));
    const ids = await duplicated.run(sliceThePlan, aRunStateIn('slicing', { docs }));

    expect(shape.isErr() && shape.error).toBeInstanceOf(AgentOutputInvalid);
    expect(ids.isErr() && ids.error.message).toContain('repeats slice ids');
    expect(ids.isErr() && ids.error.message).toContain(repeated.id);
    expect(shapeless.agent.calls).toHaveLength(2);
    expect(duplicated.agent.calls).toHaveLength(2);
  });

  it('reports a plan without step headings explicitly', async () => {
    const docs = designDocs({ plan: `# Plan\n\n${faker.lorem.paragraph()}\n` });
    const { run, agent } = await setup({
      turns: [
        { output: [aPlannedSlice({ description: implementingPlanSteps(1) })] },
        { output: [aPlannedSlice({ description: implementingPlanSteps(1) })] },
      ],
    });

    const result = await run(sliceThePlan, aRunStateIn('slicing', { docs }));

    expect(agent.calls).toHaveLength(2);
    expect(result.isErr() && result.error).toBeInstanceOf(AgentOutputInvalid);
    expect(result.isErr() && result.error.message).toContain('no step headings');
  });

  it.each<[string, () => unknown, (run: Run) => ReturnType<RunStep>]>([
    ['building the context', aContext, (run) => run(buildContext, aRunState())],
    [
      'planning the feature',
      aFeaturePlan,
      (run) => run(planFeature, aRunStateIn('planning', { context: aContext() })),
    ],
    [
      'writing the design',
      designDocs,
      (run) =>
        run(writeDesign, aRunStateIn('designing', { context: aContext(), plan: aFeaturePlan() })),
    ],
  ])(
    'blocks instead of taking the answer when the planner changes the repository while %s',
    async (step, answer, stepWith) => {
      const { run } = await setup({ turns: [{ files: strayFile(), output: answer() }] });

      const result = await stepWith(run);

      expect(result.isErr() && result.error).toBeInstanceOf(RepositoryChanged);
      expect(result.isErr() && result.error.message).toContain(step);
    },
  );

  it('does not ask the planner on a repository that already holds uncommitted changes', async () => {
    const { run, agent, leaveUncommittedWork } = await setup({ turns: [{ output: aContext() }] });
    await leaveUncommittedWork();

    const result = await run(buildContext, aRunState());

    expect(result.isErr() && result.error).toBeInstanceOf(RepositoryChanged);
    expect(agent.calls).toHaveLength(0);
  });

  it('blocks on a correction that changes the repository instead of reporting its slices', async () => {
    const docs = designDocs({ plan: planWithSteps(1, 2) });
    const { run, agent } = await setup({
      turns: [
        { output: [aPlannedSlice({ description: implementingPlanSteps(1) })] },
        {
          files: strayFile(),
          output: [
            aPlannedSlice({ description: implementingPlanSteps(1) }),
            aPlannedSlice({ description: implementingPlanSteps(2) }),
          ],
        },
      ],
    });

    const result = await run(sliceThePlan, aRunStateIn('slicing', { docs }));

    expect(result.isErr() && result.error).toBeInstanceOf(RepositoryChanged);
    expect(result.isErr() && result.error.message).toContain('slicing the plan');
    expect(agent.calls).toHaveLength(2);
  });

  it('pauses for a person after planning only when the design gate is a checkpoint', async () => {
    const checkpoint = await setup({ settings: runSettings({ designGate: 'checkpoint' }) });
    const automatic = await setup({ settings: runSettings({ designGate: 'auto' }) });

    expect((await checkpoint.run(applyDesignGate, aRunState())).unwrap()).toEqual({
      type: 'pause',
    });
    expect((await automatic.run(applyDesignGate, aRunState())).unwrap()).toEqual({
      type: 'continue',
    });
  });

  async function setup(input: { turns?: AgentScript[]; settings?: RunSettings }) {
    const sandboxPath = await tempDirectory();
    const agent = new FakeAgentSession(sandboxPath);
    if (input.turns) agent.script('planner', ...input.turns);
    const ports = { agent, workspace: new FakeWorkspace(agent) };
    const run = <P extends RunPhase>(step: RunStep<P>, state: RunStateIn<P>) =>
      step({ state, ports, settings: input.settings ?? runSettings() });
    const leaveUncommittedWork = () =>
      writeFile(path.join(sandboxPath, `${faker.string.uuid()}.txt`), faker.lorem.sentence());
    return { run, agent, leaveUncommittedWork };
  }

  type Run = Awaited<ReturnType<typeof setup>>['run'];

  function strayFile() {
    return { [`${faker.string.uuid()}.txt`]: faker.lorem.sentence() };
  }

  function coverageProblems(plan: string, slices: PlannedSlice[]): string {
    const checked = checkPlanCoverage(plan, slices);
    if (checked.isOk()) panic('expected the fixture answer to fail the coverage check');
    return checked.error.message;
  }
});
