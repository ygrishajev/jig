import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import {
  aCompletionEvidence,
  aFeaturePlan,
  aFinalCheckResult,
  aSlice,
  aVerification,
} from '../../tests/support/builders.js';
import { pullRequestPrompt, type PullRequestPromptInput } from './pull-request.js';

describe('pullRequestPrompt', () => {
  it('gives the describer the request, the template and the plan summary and approach', () => {
    const input = setup({});

    const prompt = pullRequestPrompt(input);

    expect(prompt).toContain(input.request);
    expect(prompt).toContain(input.template);
    expect(prompt).toContain(input.plan.summary);
    expect(prompt).toContain(input.plan.approach);
  });

  it('lists the slices in their planned order whatever order they are given in', () => {
    const first = aSlice({ order: 1 });
    const second = aSlice({ order: 2 });
    const third = aSlice({ order: 3 });

    const prompt = pullRequestPrompt(setup({ slices: [third, first, second] }));

    const positions = [first, second, third].map((slice) => prompt.indexOf(slice.id));
    expect(positions.every((position) => position > -1)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it('describes each slice by its status and the first line of its description', () => {
    const firstLine = faker.lorem.sentence();
    const laterLine = faker.lorem.sentence();
    const slice = aSlice({
      status: faker.helpers.arrayElement(['approved', 'stuck'] as const),
      description: `${firstLine}\n${laterLine}`,
    });

    const prompt = pullRequestPrompt(setup({ slices: [slice] }));

    const line = sliceLine(prompt, slice.id);
    expect(line).toContain(slice.status);
    expect(line).toContain(firstLine);
    expect(prompt).not.toContain(laterLine);
  });

  it('marks only the slice line jig recorded a passed verification for with its command', () => {
    const command = `npm run ${faker.lorem.slug()}`;
    const verified = aSlice({ status: 'approved', verification: aVerification({ command }) });
    const unverified = aSlice({ status: 'stuck' });

    const prompt = pullRequestPrompt(setup({ slices: [verified, unverified] }));

    expect(sliceLine(prompt, verified.id)).toContain(command);
    expect(sliceLine(prompt, unverified.id)).not.toContain(command);
  });

  it('follows a slice with its reviewer feedback only when it has some', () => {
    const feedback = faker.lorem.sentence();
    const slice = aSlice();

    const withFeedback = pullRequestPrompt(
      setup({ slices: [{ ...slice, lastFeedback: feedback }] }),
    );
    const withoutFeedback = pullRequestPrompt(setup({ slices: [slice] }));

    expect(withFeedback.indexOf(slice.id)).toBeLessThan(withFeedback.indexOf(feedback));
    expect(withoutFeedback).not.toContain(String(undefined));
  });

  it('names the configured verify command and leaves an absent one out', () => {
    const verifyCommand = `npm run ${faker.lorem.slug()}`;
    const input = setup({});

    expect(pullRequestPrompt({ ...input, verifyCommand })).toContain(verifyCommand);
    expect(pullRequestPrompt(input)).not.toContain(String(undefined));
  });

  it('carries the round and whole-run verification the final check recorded', () => {
    const command = `npm run ${faker.lorem.slug()}`;
    const finalCheck = aFinalCheckResult({ command });
    const round = faker.number.int({ min: 100, max: 999 });
    const input = setup({});

    const prompt = pullRequestPrompt({ ...input, finalCheck: { ...finalCheck, round } });
    const nextRound = pullRequestPrompt({
      ...input,
      finalCheck: { ...finalCheck, round: round + 1 },
    });

    expect(prompt).toContain(command);
    expect(prompt).toContain(String(round));
    expect(nextRound).not.toContain(String(round));
  });

  it('lists the gaps of an unfulfilled final check and adds nothing past the verdict of a fulfilled one', () => {
    const gap = faker.lorem.sentence();
    const input = setup({});
    const finalCheck = aFinalCheckResult({ gaps: [gap] });

    const unfulfilled = pullRequestPrompt({
      ...input,
      finalCheck: { ...finalCheck, fulfilled: false },
    });
    const fulfilled = pullRequestPrompt({
      ...input,
      finalCheck: { ...finalCheck, fulfilled: true },
    });

    expect(unfulfilled).toContain(gap);
    expect(fulfilled).not.toContain(gap);
  });

  it('states the evidence of a reused completion in place of a final check', () => {
    const command = `npm run ${faker.lorem.slug()}`;
    const reusedCompletion = aCompletionEvidence({ verification: aVerification({ command }) });
    const finalCheck = aFinalCheckResult({ command: `npm run ${faker.lorem.slug()}` });
    const input = setup({});

    const reused = pullRequestPrompt({ ...input, reusedCompletion });

    expect(reused).toContain(command);
    expect(pullRequestPrompt({ ...input, reusedCompletion, finalCheck })).toBe(reused);
  });

  it('carries the supplied design and leaves it out without one', () => {
    const design = `# ${faker.lorem.sentence()}\n\n${faker.lorem.paragraph()}`;
    const input = setup({});

    const withDesign = pullRequestPrompt({ ...input, design });
    const withoutDesign = pullRequestPrompt(input);

    expect(withDesign).toContain(design);
    expect(withoutDesign).not.toContain(design);
    expect(withoutDesign).not.toContain(String(undefined));
  });

  function sliceLine(prompt: string, id: string) {
    const line = prompt.split('\n').find((candidate) => candidate.includes(id));
    expect(line).toBeDefined();
    return line ?? '';
  }

  function setup(input: Partial<PullRequestPromptInput>) {
    return {
      request: `## ${faker.lorem.words()}\n\n${faker.lorem.paragraph()}`,
      template: `## ${faker.lorem.words()}\n\n<!-- ${faker.lorem.sentence()} -->`,
      plan: aFeaturePlan(),
      slices: [],
      ...input,
    };
  }
});
