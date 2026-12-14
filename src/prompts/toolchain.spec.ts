import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import { toolchainPrompt, type ToolchainPromptInput } from './toolchain.js';

describe('toolchainPrompt', () => {
  it('gives the agent the Dockerfile the sandbox is built from', () => {
    const input = setup({});

    expect(toolchainPrompt(input)).toContain(input.dockerfile);
  });

  it.each(['setupCommand', 'verifyCommand'] as const)(
    'offers the current %s without inventing the other one',
    (field) => {
      const command = `npm run ${faker.lorem.slug()}`;

      const prompt = toolchainPrompt(setup({ [field]: command }));

      expect(prompt).toContain(command);
      expect(prompt).not.toContain(String(undefined));
    },
  );

  it('asks for a fix of the previous failure only when there was one', () => {
    const previousFailure = faker.lorem.paragraph();
    const input = setup({});

    const retry = toolchainPrompt({ ...input, previousFailure });
    const firstAttempt = toolchainPrompt(input);

    const added = linesOnlyIn(retry, firstAttempt);

    expect(added).toContain(previousFailure);
    expect(added.length).toBeGreaterThan(1);
    expect(linesOnlyIn(firstAttempt, retry)).toEqual([]);
  });

  function setup(input: Partial<ToolchainPromptInput>) {
    return {
      dockerfile: `FROM node:22-bookworm\nRUN ${faker.lorem.words()}`,
      ...input,
    };
  }
});

function linesOnlyIn(text: string, other: string): string[] {
  const otherLines = new Set(other.split('\n'));
  return text.split('\n').filter((line) => !otherLines.has(line));
}
