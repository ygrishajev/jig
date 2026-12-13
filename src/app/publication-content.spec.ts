import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import { aRunState, runId } from '../../tests/support/builders.js';
import { runBranchFor } from '../domain/run-state.js';
import { resumeCommand } from './issue-request.js';
import { pullRequestFor, refusalCommentBody, statusCommentBody } from './publication-content.js';

describe('publication content', () => {
  it('offers the run branch against its base with the bare description, closing the issue', () => {
    const state = aRunState({
      baseBranch: faker.git.branch(),
      prDescription: faker.lorem.paragraph(),
    });
    const issueNumber = faker.number.int({ min: 1, max: 1000 });
    const title = faker.lorem.sentence();
    const draft = faker.datatype.boolean();

    const pullRequest = pullRequestFor({ state, status: 'done' }, { title, issueNumber, draft });

    expect(pullRequest).toStrictEqual({
      head: runBranchFor(state.runId),
      base: state.baseBranch,
      title,
      body: `${state.prDescription}\n\nCloses #${issueNumber}`,
      draft,
    });
  });

  it('gives a blocked or halted run its outcome, the reason it blocked and the command that resumes it', () => {
    const reason = faker.lorem.sentence();
    const state = aRunState();
    const issueNumber = faker.number.int({ min: 1, max: 1000 });

    const blocked = statusCommentBody({ state, status: 'blocked', reason }, issueNumber);
    const halted = statusCommentBody({ state, status: 'halted' }, issueNumber);

    expect(blocked).toContain(reason);
    for (const [status, body] of [
      ['blocked', blocked],
      ['halted', halted],
    ]) {
      expect(body).toContain(`Run ${state.runId}: ${status}.`);
      expect(body).toContain(`\`${resumeCommand(issueNumber, state.runId)}\``);
    }
  });

  it('gives a run that cannot go on no command to resume it', () => {
    const state = aRunState();
    const issueNumber = faker.number.int({ min: 1, max: 1000 });

    const body = statusCommentBody({ state, status: 'stuck' }, issueNumber);

    expect(body).not.toContain(resumeCommand(issueNumber, state.runId));
  });

  it('names the run, the refused revision and every refused path', () => {
    const refusal = {
      runId: runId(),
      revision: faker.git.commitSha(),
      paths: faker.helpers.uniqueArray(() => `.github/workflows/${faker.lorem.slug()}.yml`, 3),
    };

    const body = refusalCommentBody(refusal);

    for (const value of [refusal.runId, refusal.revision, ...refusal.paths])
      expect(body).toContain(value);
  });
});
