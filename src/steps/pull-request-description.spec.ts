import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import {
  aCompletionEvidence,
  aFinalCheckResult,
  aRunStateIn,
  aSlice,
  aVerification,
  designDocs,
  implementingPlanSteps,
  planWithSteps,
  workObservations,
} from '../../tests/support/builders.js';
import type { RunState } from '../domain/run-state.js';
import { sliceStopReason } from '../domain/settings.js';
import { renderPullRequest } from './pull-request-description.js';

describe('renderPullRequest', () => {
  it('reports that jig ran no checks when no verify command is configured', () => {
    const passed = `npm run ${faker.word.verb()}`;
    const { render } = setup({
      slices: [
        aSlice({ order: 0, status: 'approved', verification: aVerification({ command: passed }) }),
        aSlice({ order: 1, status: 'stuck' }),
      ],
    });

    const body = render();

    expect(body).toContain('No verify command is configured, so jig ran no checks.');
    expect(body).not.toContain('passed in the sandbox');
  });

  it.each(['hookFailures', 'verificationFailures'] as const)(
    'reports the exhausted %s budget with its recorded feedback',
    (counter) => {
      const feedback = faker.lorem.sentence();
      const slice = aSlice({ status: 'stuck', [counter]: 3, lastFeedback: feedback });
      const { render } = setup({ slices: [slice] });

      const body = render();

      expect(body).toContain(sliceStopReason(slice));
      expect(body).toContain(feedback);
    },
  );

  it('reports the one command every approved slice passed in the sandbox', () => {
    const verifyCommand = `npm run ${faker.word.verb()}`;
    const { render } = setup({
      slices: [
        aSlice({
          order: 0,
          status: 'approved',
          verification: aVerification({ command: verifyCommand }),
        }),
        aSlice({
          order: 1,
          status: 'approved',
          verification: aVerification({ command: verifyCommand }),
        }),
        aSlice({
          order: 2,
          status: 'approved',
          verification: aVerification({ command: verifyCommand }),
        }),
      ],
    });

    const body = render({ verifyCommand });

    expect(body).toContain(`\`${verifyCommand}\` passed in the sandbox on every slice (3/3).`);
    expect(body).not.toContain('not verified');
  });

  it('lists each slice in order with the command it passed or why it was not verified', () => {
    const firstCommand = `npm run ${faker.word.verb()}`;
    const lastCommand = `npm run ${faker.word.verb()}`;
    const passedFirst = aSlice({
      order: 0,
      status: 'approved',
      verification: aVerification({ command: firstCommand }),
    });
    const stuck = aSlice({ order: 1, status: 'stuck' });
    const passedLast = aSlice({
      order: 2,
      status: 'approved',
      verification: aVerification({ command: lastCommand }),
    });
    const { render } = setup({ slices: [passedLast, passedFirst, stuck] });

    const body = render({ verifyCommand: `npm run ${faker.word.verb()}` });

    expect(body).toContain(
      [
        '### Verification by jig',
        '',
        `- \`${passedFirst.id}\`: \`${firstCommand}\` passed`,
        `- \`${stuck.id}\`: not verified (stuck)`,
        `- \`${passedLast.id}\`: \`${lastCommand}\` passed`,
      ].join('\n'),
    );
    expect(body).not.toContain('passed in the sandbox on every slice');
  });

  it('lists a slice that was never verified even when it was approved', () => {
    const verifyCommand = `npm run ${faker.word.verb()}`;
    const unverified = aSlice({ order: 0, status: 'approved' });
    const { render } = setup({
      slices: [
        unverified,
        aSlice({
          order: 1,
          status: 'approved',
          verification: aVerification({ command: verifyCommand }),
        }),
      ],
    });

    const body = render({ verifyCommand });

    expect(body).toContain(`- \`${unverified.id}\`: not verified (approved)`);
    expect(body).not.toContain('passed in the sandbox on every slice');
  });

  it('puts the verification report before the collapsed documents', () => {
    const stuck = aSlice({ order: 1, status: 'stuck' });
    const { render } = setup({
      slices: [aSlice({ order: 0, status: 'approved' }), stuck],
    });

    const body = render({ verifyCommand: `npm run ${faker.word.verb()}` });

    const report = body.indexOf('### Verification by jig');
    const collapsed = body.indexOf('<details>');
    expect(report).toBeGreaterThan(-1);
    expect(report).toBeLessThan(collapsed);
    expect(body.indexOf(`- \`${stuck.id}\`: not verified (stuck)`)).toBeLessThan(collapsed);
  });

  it('reports the verification whichever lead the description starts with', () => {
    const filled = faker.lorem.paragraphs();
    const template = `## ${faker.word.noun()}\n\n<!-- ${faker.lorem.sentence()} -->`;
    const verifyCommand = `npm run ${faker.word.verb()}`;
    const { render, state } = setup({
      slices: [
        aSlice({
          order: 0,
          status: 'approved',
          verification: aVerification({ command: verifyCommand }),
        }),
      ],
    });

    const bodies = [
      render({ filled, verifyCommand }),
      render({ template, verifyCommand }),
      render({ verifyCommand }),
    ];

    for (const body of bodies) {
      expect(body).toContain(`\`${verifyCommand}\` passed in the sandbox on every slice (1/1).`);
    }
    expect(bodies[0].startsWith(filled)).toBe(true);
    expect(bodies[1].startsWith(template)).toBe(true);
    expect(bodies[2]).toContain(state.plan.summary);
  });

  it('reports the completed round, verification and fulfillment of a final check that passed', () => {
    const command = `npm run ${faker.word.verb()}`;
    const { render } = setup({
      finalCheck: aFinalCheckResult({
        verified: true,
        command,
        fulfilled: true,
        gaps: [],
        round: 1,
      }),
    });

    const body = render({ verifyCommand: command });

    expect(body).toContain('### Whole-run final check (round 1)');
    expect(body).toContain(`\`${command}\` passed in the sandbox for the run branch.`);
    expect(body).toContain('The review of the whole run reported the request fulfilled.');
    expect(body).not.toContain('### Deviations by jig');
  });

  it('reports a reused completion with links to the range, work and verification it rests on', () => {
    const verifyCommand = `npm run ${faker.word.verb()}`;
    const verification = { command: verifyCommand, observed: workObservations() };
    const evidence = aCompletionEvidence({ verification });
    const { render } = setup({
      slices: [aSlice({ status: 'approved', verification })],
      completionReuse: evidence,
      completionReuseAuthorized: true,
    });

    const body = render({ verifyCommand });

    expect(body).toContain(`${evidence.scope.range.start}...${evidence.scope.range.end}`);
    expect(body).toContain(`commit ${evidence.checked.commit}`);
    expect(body).toContain(evidence.checked.tree);
    expect(body).toContain(`passed at commit ${verification.observed.after.host.commit}`);
    expect(body).not.toContain('The whole-run final check did not run.');
    expect(body).not.toContain('### Deviations by jig');
  });

  it('reports recorded evidence the run never finished on as a final check that did not run', () => {
    const evidence = aCompletionEvidence();
    const { render } = setup({ slices: [aSlice({ status: 'stuck' })], completionReuse: evidence });

    const body = render();

    expect(body).toContain('The whole-run final check did not run.');
    expect(body).not.toContain(evidence.checked.commit);
  });

  it('reports a failed whole-run verification under the deviations jig owns', () => {
    const command = `npm run ${faker.word.verb()}`;
    const { render } = setup({
      finalCheck: aFinalCheckResult({
        verified: false,
        command,
        fulfilled: true,
        gaps: [],
        round: 1,
      }),
    });

    const body = render({ verifyCommand: command });

    expect(body).toContain(
      [
        '### Deviations by jig',
        '',
        `The verify command \`${command}\` failed in the sandbox for the run branch.`,
      ].join('\n'),
    );
    expect(body).not.toContain(`1. `);
  });

  it('lists the unmet requirements the whole-run review reported under the deviations jig owns', () => {
    const firstGap = faker.lorem.sentence();
    const secondGap = faker.lorem.sentence();
    const { render } = setup({
      finalCheck: aFinalCheckResult({ fulfilled: false, gaps: [firstGap, secondGap], round: 2 }),
    });

    const body = render();

    expect(body).toContain('### Deviations by jig');
    expect(body).toContain(`1. ${firstGap}`);
    expect(body).toContain(`2. ${secondGap}`);
  });

  it('distinguishes an unconfigured whole-run verification from a failed one', () => {
    const command = `npm run ${faker.word.verb()}`;
    const { render } = setup({
      slices: [aSlice({ order: 0, status: 'approved' })],
      finalCheck: aFinalCheckResult({
        command: undefined,
        verified: true,
        fulfilled: true,
        round: 1,
      }),
    });

    const body = render({ verifyCommand: command });

    expect(body).toContain('### Whole-run final check (round 1)');
    expect(body).toContain('No verify command is configured');
    expect(body).not.toContain('passed in the sandbox');
    expect(body).not.toContain('failed in the sandbox');
    expect(body).not.toContain('### Deviations by jig');
  });

  it('reports an absent final-check result as not run', () => {
    const { render } = setup({ slices: [aSlice({ order: 0, status: 'approved' })] });

    const body = render({ verifyCommand: `npm run ${faker.word.verb()}` });

    expect(body).toContain('The whole-run final check did not run.');
    expect(body).not.toContain('(round');
    expect(body).not.toContain('### Deviations by jig');
  });

  it('reports a round-2 result the repair delivered, leaving no deviations', () => {
    const command = `npm run ${faker.word.verb()}`;
    const { render } = setup({
      finalCheck: aFinalCheckResult({
        verified: true,
        command,
        fulfilled: true,
        gaps: [],
        round: 2,
      }),
    });

    const body = render({ verifyCommand: command });

    expect(body).toContain('### Whole-run final check (round 2)');
    expect(body).toContain(`\`${command}\` passed in the sandbox for the run branch.`);
    expect(body).not.toContain('### Deviations by jig');
  });

  it('shows the whole-run findings whichever lead the description starts with', () => {
    const command = `npm run ${faker.word.verb()}`;
    const gap = faker.lorem.sentence();
    const filled = faker.lorem.paragraphs();
    const template = `## ${faker.word.noun()}\n\n<!-- ${faker.lorem.sentence()} -->`;
    const { render } = setup({
      finalCheck: aFinalCheckResult({
        verified: false,
        command,
        fulfilled: false,
        gaps: [gap],
        round: 2,
      }),
    });

    for (const body of [render({ filled }), render({ template }), render()]) {
      expect(body).toContain('### Deviations by jig');
      expect(body).toContain(`\`${command}\` failed in the sandbox for the run branch.`);
      expect(body).toContain(`1. ${gap}`);
    }
  });

  it('reports the whole-run check between the per-slice verification and the deviations', () => {
    const command = `npm run ${faker.word.verb()}`;
    const { render } = setup({
      finalCheck: aFinalCheckResult({
        verified: false,
        command,
        fulfilled: false,
        gaps: [faker.lorem.sentence()],
        round: 2,
      }),
    });

    const body = render({ verifyCommand: command });

    const perSlice = body.indexOf('### Verification by jig');
    const wholeRun = body.indexOf('### Whole-run final check');
    const deviations = body.indexOf('### Deviations by jig');
    expect(perSlice).toBeLessThan(wholeRun);
    expect(wholeRun).toBeLessThan(deviations);
    expect(deviations).toBeLessThan(body.indexOf('<details>'));
  });

  it('marks each plan step from the recorded slices and repeats the evidence of unfinished ones', () => {
    const { render, state, plan, done, stuck, sharedApproved, pending, feedback } = setupMixedRun();

    const body = render();

    expect(body).not.toContain('Agent run');
    expect(body).not.toMatch(/^- \[[ x]\] /m);
    expect(state.docs.plan).toBe(plan);
    expect(body).toContain(plan.split('\n')[0]);
    expect(stepHeading(body, 1)).toMatch(/✅ done$/);
    for (const step of [2, 3, 4]) expect(stepHeading(body, step)).toMatch(/❌ not done$/);
    const stuckEvidence = [
      `- \`${stuck.id}\` (stuck) — ${stuck.description}`,
      `  Stopped: ${sliceStopReason(stuck)}.`,
      '  Reviewer feedback:',
      ...feedback.map((line) => `  > ${line}`),
    ].join('\n');
    const pendingEvidence = [
      `- \`${pending.id}\` (pending) — ${pending.description}`,
      '  No stop reason is recorded: jig records one only for a stuck slice, and this one is pending.',
      '  No reviewer feedback is recorded.',
    ].join('\n');
    const deviations = between(body, '### Deviations by jig', '<details>');
    expect(deviations).toContain(stuckEvidence);
    expect(deviations).toContain(pendingEvidence);
    expect(deviations).not.toContain(done.id);
    expect(deviations).not.toContain(sharedApproved.id);
    expect(stepSection(body, 1)).not.toContain(done.id);
    expect(stepSection(body, 2)).toContain(stuckEvidence);
    expect(stepSection(body, 3)).toContain(stuckEvidence);
    expect(stepSection(body, 3)).not.toContain(sharedApproved.id);
    expect(stepSection(body, 4)).toContain(pendingEvidence);
  });

  it('keeps the design and the annotated plan collapsed after the evidence jig owns', () => {
    const { render, state } = setupMixedRun();

    const body = render();

    const design = body.indexOf(
      `<details>\n<summary>Design</summary>\n\n${state.docs.design.trim()}`,
    );
    const plan = body.indexOf('<details>\n<summary>Plan</summary>');
    expect(body.indexOf('### Deviations by jig')).toBeLessThan(design);
    expect(design).toBeLessThan(plan);
    expect(body.endsWith('</details>')).toBe(true);
  });

  function setupMixedRun() {
    const plan = `# ${faker.lorem.sentence()}\n\n${faker.lorem.paragraph()}\n\n${planWithSteps(1, 2, 3, 4)}`;
    const feedback = [faker.lorem.sentence(), faker.lorem.sentence()];
    const done = aSlice({ order: 0, status: 'approved', description: implementingPlanSteps(1) });
    const stuck = aSlice({
      order: 1,
      status: 'stuck',
      reviewCycles: 3,
      description: implementingPlanSteps(2, 3),
      lastFeedback: feedback.join('\n'),
    });
    const sharedApproved = aSlice({
      order: 2,
      status: 'approved',
      description: implementingPlanSteps(3),
    });
    const pending = aSlice({ order: 3, status: 'pending', description: implementingPlanSteps(4) });
    const { render, state } = setup({
      slices: [done, stuck, sharedApproved, pending],
      docs: designDocs({ plan }),
    });
    return { render, state, plan, done, stuck, sharedApproved, pending, feedback };
  }

  function setup(
    input: Pick<
      Partial<RunState>,
      'slices' | 'finalCheck' | 'completionReuse' | 'completionReuseAuthorized' | 'docs'
    > = {},
  ) {
    const state = aRunStateIn('describing', input);
    const render = (lead: { filled?: string; template?: string; verifyCommand?: string } = {}) =>
      renderPullRequest(state, lead);
    return { render, state };
  }
});

function between(body: string, start: string, end: string): string {
  const from = body.indexOf(start);
  return body.slice(from, body.indexOf(end, from));
}

function stepHeading(body: string, step: number): string {
  return stepSection(body, step).split('\n')[0];
}

function stepSection(body: string, step: number): string {
  const from = body.indexOf(`## Step ${step} `);
  const next = body.indexOf('\n## Step ', from + 1);
  return body.slice(from, next === -1 ? undefined : next);
}
