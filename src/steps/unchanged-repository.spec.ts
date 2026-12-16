import { faker } from '@faker-js/faker';
import { Result } from 'better-result';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { gitFacts, workFacts } from '../../tests/support/builders.js';
import { RepositoryChanged } from '../domain/errors.js';
import type { WorkFacts } from '../domain/work-facts.js';
import { AgentRunFailed, SandboxUnavailable } from '../ports/agent-session.js';
import { GitCommandFailed } from '../ports/git-failures.js';
import type { Workspace } from '../ports/workspace.js';
import { withUnchangedRepository } from './unchanged-repository.js';

describe('withUnchangedRepository', () => {
  it("returns the call's answer when the repositories stay where they were", async () => {
    const answer = faker.lorem.sentence();
    const facts = workFacts();
    const { guarded } = setup({ observed: [facts, structuredClone(facts)], answer });

    expect((await guarded()).unwrap()).toBe(answer);
  });

  it("returns the call's own failure when the repositories stay where they were", async () => {
    const failure = new AgentRunFailed({ message: faker.lorem.sentence() });
    const facts = workFacts();
    const { guarded } = setup({ observed: [facts, structuredClone(facts)], failure });

    const result = await guarded();

    expect(result.isErr() && result.error).toBe(failure);
  });

  it('refuses to make the call on a dirty repository', async () => {
    const step = faker.lorem.words(3);
    const { guarded, call } = setup({
      step,
      observed: [workFacts({ sandbox: gitFacts({ clean: false }) })],
    });

    const result = await guarded();

    expect(result.isErr() && result.error).toBeInstanceOf(RepositoryChanged);
    expect(result.isErr() && result.error.message).toContain(step);
    expect(call).not.toHaveBeenCalled();
  });

  it("reports a change made during a call that failed in place of the call's failure", async () => {
    const step = faker.lorem.words(3);
    const before = workFacts();
    const { guarded } = setup({
      step,
      observed: [before, { ...before, host: gitFacts() }],
      failure: new AgentRunFailed({ message: faker.lorem.sentence() }),
    });

    const result = await guarded();

    expect(result.isErr() && result.error).toBeInstanceOf(RepositoryChanged);
    expect(result.isErr() && result.error.message).toContain(step);
  });

  it('returns a repository it could not observe before the call, without making it', async () => {
    const failure = new GitCommandFailed({
      message: faker.lorem.sentence(),
      command: 'git status',
      output: faker.lorem.sentence(),
    });
    const { guarded, call } = setup({ observed: [failure] });

    const result = await guarded();

    expect(result.isErr() && result.error).toBe(failure);
    expect(call).not.toHaveBeenCalled();
  });

  it('returns a repository it could not observe after the call, whatever the call returned', async () => {
    const failure = new SandboxUnavailable({ message: faker.lorem.sentence() });
    const { guarded, call } = setup({ observed: [workFacts(), failure] });

    const result = await guarded();

    expect(result.isErr() && result.error).toBe(failure);
    expect(call).toHaveBeenCalledOnce();
  });

  function setup(input: {
    step?: string;
    observed: Array<WorkFacts | GitCommandFailed | SandboxUnavailable>;
    answer?: string;
    failure?: AgentRunFailed;
  }) {
    const observations = [...input.observed];
    const workspace = mock<Workspace>({
      collectFacts: vi.fn(async () => {
        const next = observations.shift() ?? workFacts();
        return 'host' in next ? Result.ok(next) : Result.err(next);
      }),
    });
    const call = vi.fn(async () =>
      input.failure ? Result.err(input.failure) : Result.ok(input.answer ?? faker.lorem.word()),
    );
    const guarded = () =>
      withUnchangedRepository(input.step ?? faker.lorem.words(3), workspace, call);
    return { guarded, call };
  }
});
