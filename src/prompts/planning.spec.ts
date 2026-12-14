import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import { aContext, aFeaturePlan, planWithSteps } from '../../tests/support/builders.js';
import { contextPrompt, designPrompt, featurePlanPrompt, slicePlanPrompt } from './planning.js';

describe('planning prompts', () => {
  it('gives the context step the request', () => {
    const { request } = setup();

    expect(contextPrompt(request)).toContain(request);
  });

  it('gives the feature planner the request and then the repository context', () => {
    const { request, repoSummary } = setup();

    const prompt = featurePlanPrompt(request, repoSummary);

    expect(prompt.indexOf(request)).toBeGreaterThan(-1);
    expect(prompt.indexOf(request)).toBeLessThan(prompt.indexOf(repoSummary));
  });

  it('gives the designer the request, the repository context and the plan summary and approach', () => {
    const { request, repoSummary, plan } = setup();

    const prompt = designPrompt(request, repoSummary, plan);

    const positions = [request, repoSummary, plan.summary, plan.approach].map((value) =>
      prompt.indexOf(value),
    );
    expect(positions.every((position) => position > -1)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it('gives the slicer the implementation plan', () => {
    const planMarkdown = planWithSteps(1, 2);

    expect(slicePlanPrompt(planMarkdown)).toContain(planMarkdown);
  });

  it('asks the slicer to fix the problems a rejected slice plan had, only when there were some', () => {
    const planMarkdown = planWithSteps(1, 2);
    const correction = faker.lorem.sentence();

    const corrected = slicePlanPrompt(planMarkdown, correction);
    const firstPlan = slicePlanPrompt(planMarkdown);

    const added = linesOnlyIn(corrected, firstPlan);

    expect(added).toContain(correction);
    expect(added.length).toBeGreaterThan(1);
    expect(linesOnlyIn(firstPlan, corrected)).toEqual([]);
  });

  function setup() {
    return {
      request: `# ${faker.lorem.sentence()}\n\n${faker.lorem.paragraph()}`,
      repoSummary: aContext().repoSummary,
      plan: aFeaturePlan(),
    };
  }
});

function linesOnlyIn(text: string, other: string): string[] {
  const otherLines = new Set(other.split('\n'));
  return text.split('\n').filter((line) => !otherLines.has(line));
}
