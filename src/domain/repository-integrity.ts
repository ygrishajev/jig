import { Result } from 'better-result';

import { RepositoryChanged } from './errors.js';
import type { GitFacts, WorkFacts } from './work-facts.js';

/** A step starts only on repositories that hold no uncommitted changes, so a later change is its own. */
export function requireCleanEntry(step: string, facts: WorkFacts): Result<void, RepositoryChanged> {
  const dirty = SIDES.filter(({ side }) => !facts[side].clean);
  if (dirty.length === 0) return Result.ok();
  return Result.err(
    new RepositoryChanged({
      message: `jig did not start ${step}: there are uncommitted changes in ${dirty.map(({ name }) => name).join(' and ')}. Remove them, then resume the run.`,
    }),
  );
}

/** The two repositories a run's work lives in, and how a message names each. */
const SIDES: ReadonlyArray<{ side: keyof WorkFacts; name: string }> = [
  { side: 'host', name: 'the run branch on the host' },
  { side: 'sandbox', name: 'the sandbox clone' },
];

/**
 * The repositories stand exactly where they stood before the step: the same head, the same tree,
 * and the same cleanliness on both sides. A new commit with an unchanged tree still counts.
 */
export function requireUnchangedWork(
  step: string,
  before: WorkFacts,
  after: WorkFacts,
): Result<void, RepositoryChanged> {
  const changes = SIDES.flatMap(({ side, name }) => changesOn(name, before[side], after[side]));
  if (changes.length === 0) return Result.ok();
  return Result.err(
    new RepositoryChanged({
      message: `The repository changed while jig was ${step}, and jig kept the changes: ${changes.join('; ')}. Inspect and remove them, then resume the run.`,
    }),
  );
}

function changesOn(where: string, before: GitFacts, after: GitFacts): string[] {
  return [
    ...(before.commit === after.commit
      ? []
      : [`${where} moved from commit ${before.commit} to ${after.commit}`]),
    ...(before.tree === after.tree
      ? []
      : [`${where} changed its tree from ${before.tree} to ${after.tree}`]),
    ...(before.clean === after.clean
      ? []
      : [`${where} ${after.clean ? 'lost its' : 'gained'} uncommitted changes`]),
  ];
}
