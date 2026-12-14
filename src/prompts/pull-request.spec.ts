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
  it('gives the describer the template and the plan summary and approach', () => {
    const input = setup({});

    const prompt = pullRequestPrompt(input);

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

  it('still gives the slice section a line when there are no slices', () => {
    const input = setup({});

    const lines = linesOnlyIn(
      pullRequestPrompt({ ...input, slices: [] }),
      pullRequestPrompt({ ...input, slices: [aSlice()] }),
    );

    expect(lines).not.toEqual([]);
  });

  it('names the configured verify command and leaves an absent one out', () => {
    const verifyCommand = `npm run ${faker.lorem.slug()}`;
    const input = setup({});

    expect(pullRequestPrompt({ ...input, verifyCommand })).toContain(verifyCommand);
    expect(pullRequestPrompt(input)).not.toContain(String(undefined));
  });

  it('carries the round and whole-run verification the final check recorded', () => {
    const command = `npm run ${faker.lorem.slug()}`;
    const input = setup({});

    const roundOne = pullRequestPrompt({
      ...input,
      finalCheck: aFinalCheckResult({ command, round: 1 }),
    });
    const roundTwo = pullRequestPrompt({
      ...input,
      finalCheck: aFinalCheckResult({ command, round: 2 }),
    });

    expect(roundOne).toContain(command);
    expect(roundOne).not.toBe(roundTwo);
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
    expect(linesOnlyIn(fulfilled, unfulfilled)).toHaveLength(1);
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

  it('tells a reused completion, a final check and no whole-run evidence apart', () => {
    const input = setup({});
    const command = `npm run ${faker.lorem.slug()}`;

    const prompts = [
      pullRequestPrompt(input),
      pullRequestPrompt({ ...input, finalCheck: aFinalCheckResult({ command }) }),
      pullRequestPrompt({
        ...input,
        reusedCompletion: aCompletionEvidence({ verification: aVerification({ command }) }),
      }),
    ];

    for (const prompt of prompts) {
      for (const other of prompts.filter((candidate) => candidate !== prompt)) {
        expect(linesOnlyIn(prompt, other)).not.toEqual([]);
      }
    }
  });

  it('carries the supplied design with guidance of its own and leaves both out without one', () => {
    const design = `# ${faker.lorem.sentence()}\n\n${faker.lorem.paragraph()}`;
    const input = setup({});

    const withDesign = pullRequestPrompt({ ...input, design });
    const withoutDesign = pullRequestPrompt(input);

    const added = linesOnlyIn(withDesign, withoutDesign);

    expect(added).toEqual(expect.arrayContaining(design.split('\n').filter(Boolean)));
    expect(added.length).toBeGreaterThan(design.split('\n').filter(Boolean).length);
    expect(linesOnlyIn(withoutDesign, withDesign)).toEqual([]);
  });

  function sliceLine(prompt: string, id: string) {
    const line = prompt.split('\n').find((candidate) => candidate.includes(id));
    expect(line).toBeDefined();
    return line ?? '';
  }

  function setup(input: Partial<PullRequestPromptInput>) {
    return {
      template: `## ${faker.lorem.words()}\n\n<!-- ${faker.lorem.sentence()} -->`,
      plan: aFeaturePlan(),
      slices: [],
      ...input,
    };
  }
});

function linesOnlyIn(text: string, other: string): string[] {
  const otherLines = new Set(other.split('\n'));
  return text.split('\n').filter((line) => !otherLines.has(line));
}
