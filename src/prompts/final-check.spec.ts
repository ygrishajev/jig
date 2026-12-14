import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import { FINAL_CHECK_OUTPUT_TAIL } from '../domain/final-check.js';
import { finalCheckPrompt, type FinalCheckVerification } from './final-check.js';

describe('finalCheckPrompt', () => {
  it('presents the original request, the plan and the range for the reviewer to judge the run by', () => {
    const input = setup({});

    const prompt = finalCheckPrompt(input);

    expect(prompt).toContain(input.request);
    expect(prompt).toContain(input.plan);
    expect(prompt).toContain(input.range);
    expect(prompt.indexOf(input.request)).toBeLessThan(prompt.indexOf(input.plan));
  });

  it.each([true, false])(
    'states the recorded command for the range whether it passed or not: %s',
    (passed) => {
      const command = verifyCommand();
      const input = setup({ verification: { command, passed, output: failure() } });

      const lines = finalCheckPrompt(input).split('\n');

      expect(lines.find((line) => line.includes(command))).toContain(input.range);
    },
  );

  it('includes the output of a failed verification and leaves out that of a passed one', () => {
    const command = verifyCommand();
    const output = failure();

    const failed = finalCheckPrompt(setup({ verification: { command, passed: false, output } }));
    const passed = finalCheckPrompt(setup({ verification: { command, passed: true, output } }));

    expect(failed).toContain(output);
    expect(passed).not.toContain(output);
  });

  it('treats a verification without a command as no configured verification', () => {
    const output = failure();
    const input = setup({});

    const prompt = finalCheckPrompt({ ...input, verification: { passed: false, output } });

    expect(prompt).toBe(finalCheckPrompt(input));
  });

  it.each([FINAL_CHECK_OUTPUT_TAIL - 1, FINAL_CHECK_OUTPUT_TAIL])(
    'keeps failed output of %i characters whole',
    (length) => {
      const output = faker.string.alphanumeric({ length });

      const prompt = failedWith(output);

      expect(prompt).toContain(output);
      expect(prompt).not.toContain(`…${output}`);
    },
  );

  it('cuts failed output past the limit to its marked tail', () => {
    const output = faker.string.alphanumeric({ length: FINAL_CHECK_OUTPUT_TAIL + 1 });

    const prompt = failedWith(output);

    expect(prompt).toContain(`…${output.slice(-FINAL_CHECK_OUTPUT_TAIL)}`);
    expect(prompt).not.toContain(output);
  });

  it('replaces the absent-verification guidance for a recorded result', () => {
    const input = setup({});
    const recorded = finalCheckPrompt({
      ...input,
      verification: { command: verifyCommand(), passed: faker.datatype.boolean() },
    });

    const absentGuidance = linesOnlyIn(finalCheckPrompt(input), recorded);

    expect(absentGuidance).not.toEqual([]);
    for (const line of absentGuidance) expect(recorded).not.toContain(line);
  });

  function failedWith(output: string) {
    return finalCheckPrompt(
      setup({ verification: { command: verifyCommand(), passed: false, output } }),
    );
  }

  function setup(input: { verification?: FinalCheckVerification }) {
    return {
      request: `# ${faker.lorem.sentence()}\n\n${faker.lorem.paragraph()}`,
      plan: `# Plan\n\n${faker.lorem.paragraph()}`,
      range: `${faker.git.commitSha()}..HEAD`,
      verification: input.verification,
    };
  }
});

function linesOnlyIn(text: string, other: string): string[] {
  const otherLines = new Set(other.split('\n'));
  return text.split('\n').filter((line) => !otherLines.has(line));
}

function verifyCommand() {
  return `npm run ${faker.lorem.slug()}`;
}

function failure() {
  return faker.lorem.paragraph();
}
