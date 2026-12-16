import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import { gitFacts, workFacts } from '../../tests/support/builders.js';
import { RepositoryChanged } from './errors.js';
import { requireCleanEntry, requireUnchangedWork } from './repository-integrity.js';
import type { GitFacts, WorkFacts } from './work-facts.js';

describe('requireCleanEntry', () => {
  it('lets a step start on two clean repositories', () => {
    expect(requireCleanEntry(faker.lorem.words(3), workFacts()).isOk()).toBe(true);
  });

  it.each(['host', 'sandbox'] as const)(
    'refuses to start a step while the %s holds uncommitted changes, naming the step',
    (side) => {
      const step = faker.lorem.words(3);
      const facts = { ...workFacts(), [side]: gitFacts({ clean: false }) };

      const result = requireCleanEntry(step, facts);

      expect(result.isErr() && result.error).toBeInstanceOf(RepositoryChanged);
      expect(result.isErr() && result.error.message).toContain(step);
    },
  );
});

describe('requireUnchangedWork', () => {
  it('accepts repositories that stand exactly where they stood', () => {
    const before = workFacts();

    expect(requireUnchangedWork(faker.lorem.words(3), before, structuredClone(before)).isOk()).toBe(
      true,
    );
  });

  it.each<[string, keyof WorkFacts, (facts: GitFacts) => GitFacts]>([
    [
      'a new commit on the host that keeps its tree',
      'host',
      (facts) => ({ ...facts, commit: faker.git.commitSha() }),
    ],
    [
      'a different tree in the sandbox',
      'sandbox',
      (facts) => ({ ...facts, tree: faker.git.commitSha() }),
    ],
    ['uncommitted changes left on the host', 'host', (facts) => ({ ...facts, clean: false })],
  ])('reports %s as a change made during the step', (_change, side, change) => {
    const step = faker.lorem.words(3);
    const before = workFacts();
    const after = { ...before, [side]: change(before[side]) };

    const result = requireUnchangedWork(step, before, after);

    expect(result.isErr() && result.error).toBeInstanceOf(RepositoryChanged);
    expect(result.isErr() && result.error.message).toContain(step);
  });
});
