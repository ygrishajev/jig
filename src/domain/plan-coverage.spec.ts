import { faker } from '@faker-js/faker';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { aPlannedSlice, aSlice, implementingPlanSteps } from '../../tests/support/builders.js';
import { PlanNotCovered } from './errors.js';
import { checkPlanCoverage, planStepOutcomes } from './plan-coverage.js';
import { type PlannedSlice, type Slice, sliceFromPlan, sliceStatusSchema } from './slice.js';

describe('checkPlanCoverage', () => {
  it('accepts slices whose references together cover every plan step', () => {
    const { plan } = setup({ steps: [1, 2, 3] });
    const slices = [1, 2, 3].map((step) => aSliceClaiming(implementingPlanSteps(step)));

    expect(checkPlanCoverage(plan, slices).isOk()).toBe(true);
  });

  it('accepts one slice claiming every step and slices sharing a step', () => {
    const { plan } = setup({ steps: [1, 2, 3] });
    const whole = aSliceClaiming(`Implements plan steps 1-3. ${faker.lorem.paragraph()}`);
    const shared = aSliceClaiming(implementingPlanSteps(1));

    expect(checkPlanCoverage(plan, [whole, shared]).isOk()).toBe(true);
  });

  it('accepts the list and range forms of a reference', () => {
    const { plan } = setup({ steps: [1, 2, 3, 4, 5] });
    const slices = [
      aSliceClaiming(`Implements plan steps 2, 4 and 5. ${faker.lorem.paragraph()}`),
      aSliceClaiming(`Implements plan steps 1-3. ${faker.lorem.paragraph()}`),
      aSliceClaiming(`Implements plan steps 1, 2, and 3. ${faker.lorem.paragraph()}`),
      aSliceClaiming(`Implements plan steps 1 and 2. ${faker.lorem.paragraph()}`),
      aSliceClaiming(`Implements plan steps 2. ${faker.lorem.paragraph()}`),
    ];

    expect(checkPlanCoverage(plan, slices).isOk()).toBe(true);
  });

  it('accepts a reference ended by any punctuation before prose that may span lines', () => {
    const { plan } = setup({ steps: [1, 2, 3, 4] });
    const slices = [
      aSliceClaiming(`Implements plan step 1. ${faker.lorem.paragraph()}`),
      aSliceClaiming(`Implements plan step 2: ${faker.lorem.paragraph()}`),
      aSliceClaiming(`Implements plan step 3 — ${faker.lorem.paragraph()}`),
      aSliceClaiming(
        `Implements plan step 4. ${faker.lorem.paragraph()}\n\n${faker.lorem.paragraph()}`,
      ),
    ];

    expect(checkPlanCoverage(plan, slices).isOk()).toBe(true);
  });

  it('recognizes the specified step headings whatever delimiter or line ending they use', () => {
    const plan = [
      `## Step 1 — ${faker.lorem.sentence()}`,
      `## step 2: ${faker.lorem.sentence()}`,
    ].join('\r\n');
    const slices = [1, 2].map((step) => aSliceClaiming(implementingPlanSteps(step)));

    expect(checkPlanCoverage(plan, slices).isOk()).toBe(true);
  });

  it('reports no step headings when the plan marks its step with another heading level', () => {
    const plan = `# Step 1 — ${faker.lorem.sentence()}`;
    const slice = aSliceClaiming(implementingPlanSteps(1));

    const result = checkPlanCoverage(plan, [slice]);

    expect(result.isErr() && result.error).toBeInstanceOf(PlanNotCovered);
    expect(result.isErr() && result.error.message).toContain('no step headings');
  });

  it('gives other heading levels no coverage requirement', () => {
    const plan = [
      `## Step 1 — ${faker.lorem.sentence()}`,
      `### Step 2 — ${faker.lorem.sentence()}`,
      `#### Step 3 - ${faker.lorem.sentence()}`,
    ].join('\n');
    const slices = [aSliceClaiming(implementingPlanSteps(1))];

    expect(checkPlanCoverage(plan, slices).isOk()).toBe(true);
  });

  it('does not read the step number out of a heading token that runs on past it', () => {
    const plan = `## Step 1abc — ${faker.lorem.sentence()}`;
    const slice = aSliceClaiming(implementingPlanSteps(1));

    const result = checkPlanCoverage(plan, [slice]);

    expect(result.isErr() && result.error).toBeInstanceOf(PlanNotCovered);
    expect(result.isErr() && result.error.message).toContain('no step headings');
  });

  it('rejects a plan step no slice implements', () => {
    const { plan } = setup({ steps: [1, 2] });
    const slices = [aSliceClaiming(implementingPlanSteps(1))];

    const result = checkPlanCoverage(plan, slices);

    expect(result.isErr() && result.error).toBeInstanceOf(PlanNotCovered);
    expect(result.isErr() && result.error.message).toContain('plan step 2');
  });

  it('rejects a slice claiming a step the plan does not have', () => {
    const { plan } = setup({ steps: [1, 2] });
    const slice = aSliceClaiming(implementingPlanSteps(9));

    const result = checkPlanCoverage(plan, [slice]);

    expect(result.isErr() && result.error).toBeInstanceOf(PlanNotCovered);
    expect(result.isErr() && result.error.message).toContain('plan step 9');
  });

  it('treats a claim of step zero as a step the plan does not have', () => {
    const { plan } = setup({ steps: [1] });
    const slice = aSliceClaiming('Implements plan step 0. ' + faker.lorem.paragraph());

    const result = checkPlanCoverage(plan, [slice]);

    expect(result.isErr() && result.error).toBeInstanceOf(PlanNotCovered);
    expect(result.isErr() && result.error.message).toContain('plan step 0');
  });

  it('rejects a slice description without an Implements reference', () => {
    const { plan } = setup();
    const slice = aPlannedSlice();

    const result = checkPlanCoverage(plan, [slice]);

    expect(result.isErr() && result.error).toBeInstanceOf(PlanNotCovered);
    expect(result.isErr() && result.error.message).toContain(slice.id);
  });

  it('rejects malformed references and ranges', () => {
    const { plan } = setup({ steps: [1, 2, 3] });
    const malformed = [
      `Implements plan step 3 ${faker.lorem.sentence()}`,
      `Implements plan step ${faker.word.words(2)}. ${faker.lorem.sentence()}`,
      `Implements plan steps 3-1. ${faker.lorem.paragraph()}`,
      `Implements plan steps 1-100000. ${faker.lorem.paragraph()}`,
    ];
    const results = malformed.map((description) =>
      checkPlanCoverage(plan, [aPlannedSlice({ description })]),
    );

    expect(results.every((result) => result.isErr())).toBe(true);
  });

  it('rejects a malformed list of steps even when its claims would cover the whole plan', () => {
    const { plan } = setup({ steps: [1] });
    const malformed = [
      `Implements plan steps and 1. ${faker.lorem.paragraph()}`,
      `Implements plan steps 1,,. ${faker.lorem.paragraph()}`,
      `Implements plan steps ,1. ${faker.lorem.paragraph()}`,
      `Implements plan steps 1 and. ${faker.lorem.paragraph()}`,
      `Implements plan steps 1, and. ${faker.lorem.paragraph()}`,
    ];
    const results = malformed.map((description) =>
      checkPlanCoverage(plan, [aSliceClaiming(description)]),
    );

    expect(results.every((result) => result.isErr())).toBe(true);
    expect(
      results.every((result) => result.isErr() && result.error.message.includes('malformed')),
    ).toBe(true);
  });

  it('rejects references whose numbers pass the largest safe integer', () => {
    const { plan } = setup({ steps: [1] });
    const beyond = `${Number.MAX_SAFE_INTEGER + 1}`;
    const malformed = [
      `Implements plan step ${beyond}. ${faker.lorem.paragraph()}`,
      `Implements plan steps ${beyond}-${beyond}. ${faker.lorem.paragraph()}`,
      `Implements plan steps 1-${beyond}. ${faker.lorem.paragraph()}`,
    ];
    const results = malformed.map((description) =>
      checkPlanCoverage(plan, [aSliceClaiming(description)]),
    );

    expect(results.every((result) => result.isErr())).toBe(true);
    expect(
      results.every((result) => result.isErr() && result.error.message.includes('malformed')),
    ).toBe(true);
  });

  it('treats a claim at the largest safe integer as a step the plan does not have', () => {
    const { plan } = setup({ steps: [1] });
    const atBoundary = `${Number.MAX_SAFE_INTEGER}`;
    const slice = aSliceClaiming(
      `Implements plan steps ${atBoundary}-${atBoundary}. ${faker.lorem.paragraph()}`,
    );

    const result = checkPlanCoverage(plan, [slice]);

    expect(result.isErr() && result.error).toBeInstanceOf(PlanNotCovered);
    expect(result.isErr() && result.error.message).toContain(atBoundary);
    expect(result.isErr() && result.error.message).toContain('which the plan does not have');
  });

  it('rejects a plan without step headings', () => {
    const slice = aSliceClaiming(implementingPlanSteps(1));

    const result = checkPlanCoverage(faker.lorem.paragraphs(), [slice]);

    expect(result.isErr() && result.error).toBeInstanceOf(PlanNotCovered);
  });

  it('accepts a plan whose steps are not consecutive from 1, when every step is covered', () => {
    const { plan } = setup({ steps: [2, 4] });
    const slices = [2, 4].map((step) => aSliceClaiming(implementingPlanSteps(step)));

    expect(checkPlanCoverage(plan, slices).isOk()).toBe(true);
  });

  it('rejects a plan step with more than one heading', () => {
    const plan = `${planWithSteps(1, 2)}\n## Step 2 — ${faker.lorem.sentence()}`;
    const slices = [aSliceClaiming(implementingPlanSteps(1, 2))];

    const result = checkPlanCoverage(plan, slices);

    expect(result.isErr() && result.error).toBeInstanceOf(PlanNotCovered);
    expect(result.isErr() && result.error.message).toContain('heading: 2');
  });

  it('rejects a step heading numbered below one', () => {
    const { plan } = setup({ steps: [0, 1] });
    const slices = [aSliceClaiming(implementingPlanSteps(1))];

    const result = checkPlanCoverage(plan, slices);

    expect(result.isErr() && result.error).toBeInstanceOf(PlanNotCovered);
    expect(result.isErr() && result.error.message).toMatch(/\bnot 0\b/);
  });

  it('reports every problem in one error, in the same order every time', () => {
    const { plan } = setup({ steps: [1, 3] });
    const unreferenced = aPlannedSlice();
    const unknown = aSliceClaiming(implementingPlanSteps(9));
    const first = checkPlanCoverage(plan, [unreferenced, unknown]);
    const second = checkPlanCoverage(plan, [unreferenced, unknown]);

    expect(first.isErr() && first.error).toBeInstanceOf(PlanNotCovered);
    const message = first.isErr() ? first.error.message : '';
    expect(message).toContain('plan steps 1, 3');
    expect(message).toContain(unreferenced.id);
    expect(message).toContain(unknown.id);
    expect(message).toContain('plan step 9');
    expect(second.isErr() ? second.error.message : '').toBe(message);
  });

  it('returns success or PlanNotCovered for any plan and any slice descriptions', () => {
    fc.assert(
      fc.property(anyPlan, fc.array(aPlannedSliceDescribedBy(anyDescription)), (plan, slices) => {
        const result = checkPlanCoverage(plan, slices);

        expect(result.isOk() || result.error instanceof PlanNotCovered).toBe(true);
      }),
    );
  });

  function setup(input: { steps?: number[] } = {}) {
    const steps = input.steps ?? [1];
    return { plan: planWithSteps(...steps), steps };
  }
});

function aSliceClaiming(description: string) {
  return aPlannedSlice({ description });
}

function planWithSteps(...steps: number[]): string {
  return steps.map((step) => `## Step ${step} — ${faker.lorem.sentence()}`).join('\n');
}

describe('planStepOutcomes', () => {
  it('completes a step only when a slice claims it and every slice claiming it is approved', () => {
    const plan = planWithSteps(1, 2, 3);
    const approved = aSlice({ status: 'approved', description: implementingPlanSteps(1, 2) });
    const stuck = aSlice({ status: 'stuck', description: implementingPlanSteps(2) });

    const outcomes = planStepOutcomes(plan, [approved, stuck]);

    expect(outcomes.map(({ step, completed }) => ({ step, completed }))).toEqual([
      { step: 1, completed: true },
      { step: 2, completed: false },
      { step: 3, completed: false },
    ]);
    expect(outcomes[1].claimants).toEqual([approved, stuck]);
    expect(outcomes[1].unfinished).toEqual([stuck]);
    expect(outcomes[2].claimants).toEqual([]);
  });

  it('gives a slice claiming several steps, by range or list, to each of them', () => {
    const plan = planWithSteps(1, 2, 3);
    const ranged = aSlice({
      status: 'pending',
      description: `Implements plan steps 1-2. ${faker.lorem.paragraph()}`,
    });
    const listed = aSlice({
      status: 'approved',
      description: `Implements plan steps 2 and 3. ${faker.lorem.paragraph()}`,
    });

    const outcomes = planStepOutcomes(plan, [ranged, listed]);

    expect(outcomes.map((outcome) => outcome.claimants)).toEqual([
      [ranged],
      [ranged, listed],
      [listed],
    ]);
    expect(outcomes.map((outcome) => outcome.unfinished)).toEqual([[ranged], [ranged], []]);
  });

  it('locates each step heading on its line among the surrounding text', () => {
    const plan = [
      `# ${faker.lorem.sentence()}`,
      faker.lorem.paragraph(),
      `## Step 1 — ${faker.lorem.sentence()}`,
      faker.lorem.paragraph(),
      `### Step 9 — ${faker.lorem.sentence()}`,
      `## step 2: ${faker.lorem.sentence()}`,
    ].join('\r\n');

    const outcomes = planStepOutcomes(plan, []);

    expect(outcomes.map(({ step, line }) => ({ step, line }))).toEqual([
      { step: 1, line: 2 },
      { step: 2, line: 5 },
    ]);
  });

  it('gives each heading exactly the slices whose references name its step', () => {
    fc.assert(
      fc.property(planWithClaims, ({ plan, headingSteps, claims }) => {
        const outcomes = planStepOutcomes(
          plan,
          claims.map(({ slice }) => slice),
        );

        expect(outcomes.map((outcome) => outcome.step)).toEqual(headingSteps);
        expect(outcomes.map((outcome) => outcome.claimants.map((slice) => slice.id))).toEqual(
          headingSteps.map((step) =>
            claims.filter(({ steps }) => steps.includes(step)).map(({ slice }) => slice.id),
          ),
        );
      }),
    );
  });
});

/** Mostly small steps, so headings sit next to each other and a reference that reads one too many shows. */
const stepNumber = fc.oneof(
  { arbitrary: fc.integer({ min: 1, max: 15 }), weight: 4 },
  { arbitrary: fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }), weight: 1 },
);

const unsafeNumber = fc
  .bigInt({ min: BigInt(Number.MAX_SAFE_INTEGER) + 1n, max: 10n ** 25n })
  .map(String);

const sliceIdArbitrary = fc.stringMatching(/^[a-z0-9]+(-[a-z0-9]+)*$/);

const lineEnding = fc.constantFrom('\n', '\r\n');

/** A plan line that is not a heading of any level, so it can never be read as a step. */
const proseLine = fc.string().filter((line) => !line.trimStart().startsWith('#'));

/** What follows a heading's step number: nothing, or a delimiter and a title. */
const headingTitle = fc.oneof(
  fc.constant(''),
  fc
    .tuple(fc.constantFrom(' — ', ': ', ' - ', ' '), fc.string())
    .map(([delimiter, title]) => delimiter + title),
);

function stepHeading(step: fc.Arbitrary<string | number>) {
  return fc
    .tuple(
      fc.constantFrom('##', '## '),
      fc.constantFrom('Step', 'step', 'STEP'),
      step,
      headingTitle,
    )
    .map(([hashes, word, number, title]) => `${hashes} ${word} ${number}${title}`);
}

function planOf(lines: fc.Arbitrary<string[]>) {
  return fc.tuple(lines, lineEnding).map(([parts, ending]) => parts.join(ending));
}

const anyPlan = fc.oneof(
  fc.string({ unit: 'grapheme' }),
  planOf(
    fc.array(
      fc.oneof(
        proseLine,
        stepHeading(fc.oneof(stepNumber, fc.constant(0), unsafeNumber)),
        stepHeading(fc.string()),
      ),
    ),
  ),
);

const referenceEnding = fc.tuple(
  fc.constantFrom('.', ':', ';', '!', '?', ' —', ' ', ''),
  fc.oneof(
    fc.constant(''),
    fc.string().map((prose) => ` ${prose}`),
    fc.tuple(fc.string(), fc.string()).map(([first, second]) => ` ${first}\n\n${second}`),
  ),
);

const referenceItem = fc.oneof(
  stepNumber.map(String),
  unsafeNumber,
  fc.constant(''),
  fc
    .tuple(stepNumber, fc.integer({ min: -5, max: 2000 }))
    .map(([start, span]) => `${start}-${start + span}`),
  fc.tuple(unsafeNumber, stepNumber).map(([start, end]) => `${start}-${end}`),
  fc.string(),
);

const referenceSeparator = fc.constantFrom(', ', ',', ' and ', ', and ', ' , ', 'and ');

const malformedReference = fc
  .tuple(
    fc.constantFrom('Implements plan step ', 'Implements plan steps ', 'implements PLAN steps '),
    fc.array(fc.tuple(referenceSeparator, referenceItem), { minLength: 1, maxLength: 6 }),
    referenceEnding,
  )
  .map(
    ([opening, items, [ending, prose]]) =>
      `${opening}${items.map(([separator, item]) => separator + item).join('')}${ending}${prose}`,
  );

const anyDescription = fc.oneof(fc.string({ unit: 'grapheme' }), malformedReference);

function aPlannedSliceDescribedBy(description: fc.Arbitrary<string>) {
  return fc.record<PlannedSlice>({ id: sliceIdArbitrary, title: fc.string(), description });
}

/**
 * A well-formed reference to `steps`: consecutive steps may fold into a range, items are joined by
 * any separator the grammar allows, and any ending punctuation and prose follow.
 */
function referenceTo(steps: readonly number[]) {
  const ordered = [...steps].sort((a, b) => a - b);
  return fc
    .tuple(
      fc.array(fc.boolean(), { minLength: ordered.length, maxLength: ordered.length }),
      fc.array(fc.constantFrom(', ', ',', ' and ', ', and '), {
        minLength: ordered.length,
        maxLength: ordered.length,
      }),
      fc.constantFrom('-', '–', ' - '),
      fc.constantFrom('Implements plan step ', 'Implements plan steps ', 'IMPLEMENTS plan steps '),
      fc.constantFrom('.', ':', ';', '!', '?', ' —'),
      fc.oneof(
        fc.constant(''),
        fc.string().map((prose) => ` ${prose}`),
      ),
    )
    .map(([folds, separators, dash, opening, ending, prose]) => {
      const items = foldedRanges(ordered, folds).map(([start, end]) =>
        start === end ? `${start}` : `${start}${dash}${end}`,
      );
      const list = items.map((item, index) => (index === 0 ? item : separators[index] + item));
      return `${opening}${list.join('')}${ending}${prose}`;
    });
}

function foldedRanges(ordered: readonly number[], folds: readonly boolean[]): [number, number][] {
  const ranges: [number, number][] = [];
  ordered.forEach((step, index) => {
    const last = ranges.at(-1);
    if (last && folds[index] && step === last[1] + 1) last[1] = step;
    else ranges.push([step, step]);
  });
  return ranges;
}

/**
 * A plan whose first heading no slice claims, so a parser that reads a step into a reference it
 * does not name shows up as an extra claimant.
 */
const planWithClaims = fc
  .uniqueArray(stepNumber, { minLength: 2, maxLength: 12 })
  .chain((headingSteps) => {
    const claimable = headingSteps.slice(1);
    const claim = fc.subarray(claimable, { minLength: 1 }).chain((steps) =>
      fc
        .record({
          planned: aPlannedSliceDescribedBy(referenceTo(steps)),
          order: fc.nat(),
          status: fc.constantFrom(...sliceStatusSchema.options),
        })
        .map(({ planned, order, status }) => ({
          steps,
          slice: { ...sliceFromPlan(planned, order), status } satisfies Slice,
        })),
    );
    const sections = fc.tuple(
      fc.array(proseLine, { maxLength: 3 }),
      ...headingSteps.map((step) =>
        fc
          .tuple(stepHeading(fc.constant(step)), fc.array(proseLine, { maxLength: 2 }))
          .map(([heading, prose]) => [heading, ...prose]),
      ),
    );
    return fc.record({
      plan: planOf(sections.map((lines) => lines.flat())),
      headingSteps: fc.constant(headingSteps),
      claims: fc.array(claim, { maxLength: 6 }),
    });
  });
