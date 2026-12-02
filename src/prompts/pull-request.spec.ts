import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import {
  aCompletionEvidence,
  aFeaturePlan,
  aFinalCheckResult,
  aSlice,
  aVerification,
} from '../../tests/support/builders.js';
import type { CompletionEvidence } from '../domain/completion-reuse.js';
import type { FinalCheckResult } from '../domain/run-state.js';
import type { Slice } from '../domain/slice.js';
import { pullRequestPrompt } from './pull-request.js';

describe('pullRequestPrompt', () => {
  it('marks a slice line with the command jig recorded for it', () => {
    const command = `npm run ${faker.word.verb()}`;
    const verified = aSlice({ status: 'approved', verification: aVerification({ command }) });
    const { prompt } = setup({
      slices: [verified, aSlice({ status: 'stuck' })],
    });

    const promptText = prompt();

    expect(promptText).toContain(`[${verified.status}, verify passed: ${command}] ${verified.id}:`);
  });

  it('leaves a slice without a recorded verification unmarked', () => {
    const unverified = aSlice({ status: 'stuck' });
    const { prompt } = setup({
      slices: [
        aSlice({
          status: 'approved',
          verification: aVerification({ command: `npm run ${faker.word.verb()}` }),
        }),
        unverified,
      ],
    });

    expect(prompt()).toContain(`[${unverified.status}] ${unverified.id}:`);
  });

  it('names the configured verify command in the verification rule', () => {
    const verifyCommand = `npm run ${faker.word.verb()}`;
    const { prompt } = setup({ verifyCommand });

    expect(prompt()).toContain(`verify command is \`${verifyCommand}\``);
  });

  it('states the verification rule differently when no verify command is configured', () => {
    const verifyCommand = `npm run ${faker.word.verb()}`;
    const configured = setup({ verifyCommand }).prompt().split('\n');
    const unconfigured = setup().prompt().split('\n');

    const ruleWithCommand = configured.filter((line) => line.includes(verifyCommand));
    expect(ruleWithCommand).not.toEqual([]);
    expect(unconfigured).not.toEqual(expect.arrayContaining(ruleWithCommand));
  });

  it('carries the completed round of the final check into the prompt', () => {
    const { prompt } = setup({ finalCheck: aFinalCheckResult({ round: 2 }) });

    expect(prompt()).toContain(`Round completed: 2`);
  });

  it('states the whole-run verification the final check recorded', () => {
    const command = `npm run ${faker.word.verb()}`;
    const { prompt } = setup({ finalCheck: aFinalCheckResult({ command, verified: false }) });

    expect(prompt()).toContain(`\`${command}\` failed in the sandbox for the run branch.`);
  });

  it('lists the requirements the whole-run review left unmet', () => {
    const gap = faker.lorem.sentence();
    const { prompt } = setup({
      finalCheck: aFinalCheckResult({ fulfilled: false, gaps: [gap], round: 2 }),
    });

    expect(prompt()).toContain('reported the request unfulfilled');
    expect(prompt()).toContain(`1. ${gap}`);
  });

  it('states the verification a reused completion rests on in place of a final check', () => {
    const command = `npm run ${faker.word.verb()}`;
    const { prompt } = setup({
      reusedCompletion: aCompletionEvidence({ verification: aVerification({ command }) }),
    });

    expect(prompt()).toContain(`\`${command}\``);
    expect(prompt()).not.toContain('The whole-run final check did not run.');
  });

  it('says the whole-run check did not run when no result is persisted', () => {
    const { prompt } = setup();

    expect(prompt()).toContain('The whole-run final check did not run.');
  });

  it('carries the supplied design into the prompt and leaves the section out without one', () => {
    const design = `# ${faker.lorem.sentence()}\n\n${faker.lorem.paragraphs(2)}`;

    expect(setup({ design }).prompt()).toContain(`--- DESIGN ---\n${design}`);
    expect(setup().prompt()).not.toContain('--- DESIGN ---');
  });

  it('asks for a how section built from the inspected diff, in the order reviewers read it', () => {
    const promptText = setup({ design: faker.lorem.paragraphs() }).prompt();

    const order = [
      'Where to look',
      'One subsection per idea',
      'Decisions and limits',
      'Deciding sources',
    ];
    const positions = order.map((part) => promptText.indexOf(part));
    expect(positions.every((position) => position > -1)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(promptText).toContain('`git diff`');
    for (const part of [
      'core files',
      'mechanical ripple',
      'docs and rules updates',
      'before/after pseudocode',
      'example of the benefit',
      'cost',
      'alternatives',
      'out of scope',
      'deferred',
      'assumptions',
      'inconsistency',
      'lift its alternatives, non-goals, deferred work and',
      'link it',
    ]) {
      expect(promptText).toContain(part);
    }
  });

  it('forbids closing lines, pasted planning documents and claims beyond the recorded checks', () => {
    const promptText = setup().prompt();

    expect(promptText).toContain('Never write a line that closes an issue');
    expect(promptText).toContain('Do not paste the design or plan');
    expect(promptText).toContain('do not claim any check passed beyond what jig recorded');
  });

  function setup(
    input: {
      slices?: Slice[];
      design?: string;
      verifyCommand?: string;
      finalCheck?: FinalCheckResult;
      reusedCompletion?: CompletionEvidence;
    } = {},
  ) {
    const prompt = () =>
      pullRequestPrompt({
        template: `## ${faker.word.noun()}\n\n<!-- ${faker.lorem.sentence()} -->`,
        plan: aFeaturePlan(),
        slices: input.slices ?? [],
        design: input.design,
        verifyCommand: input.verifyCommand,
        finalCheck: input.finalCheck,
        reusedCompletion: input.reusedCompletion,
      });
    return { prompt };
  }
});
