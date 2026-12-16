import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import { aRunState, runId } from '../../tests/support/builders.js';
import { runBranchFor } from '../domain/run-state.js';
import { resumeCommand } from './issue-request.js';
import { pullRequestFor, refusalCommentBody, statusCommentBody } from './publication-content.js';

describe('publication content', () => {
  it('offers the run branch against its base with the sanitized description, closing only the issue', () => {
    const prose = faker.lorem.paragraph();
    const issueNumber = faker.number.int({ min: 1, max: 1000 });
    const otherIssue = issueNumber + 1;
    const state = aRunState({
      baseBranch: faker.git.branch(),
      prDescription: `${prose}\n\nCloses #${issueNumber}\nResolves #${otherIssue}`,
    });
    const title = faker.lorem.sentence();
    const draft = faker.datatype.boolean();

    const pullRequest = pullRequestFor({ state, status: 'done' }, { title, issueNumber, draft });

    expect(pullRequest).toStrictEqual({
      head: runBranchFor(state.runId),
      base: state.baseBranch,
      title,
      body: `${prose}\n\n#${issueNumber}\n#${otherIssue}\n\nCloses #${issueNumber}`,
      draft,
    });
  });

  it('gives a blocked run the reason it blocked and the command that resumes it', () => {
    const reason = faker.lorem.sentence();
    const state = aRunState();
    const issueNumber = faker.number.int({ min: 1, max: 1000 });

    const body = statusCommentBody({ state, status: 'blocked', reason }, issueNumber);

    expect(body).toContain(reason);
    expect(body).toContain(resumeCommand(issueNumber, state.runId));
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
