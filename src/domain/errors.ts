import { TaggedError } from 'better-result';

/**
 * How the engine reacts to a failure: try the step again, stop and wait for a person, or abort
 * the run. A failure is always the failing step's own; it never becomes work for another role.
 */
export type FailureKind = 'retry' | 'block' | 'fatal';

/** A failure worth another attempt: a step, or a sandbox that did not start, gets bounded retries. */
export function isTransient(error: { kind: FailureKind }): boolean {
  return error.kind === 'retry';
}

/**
 * The planner's slices do not cover its plan. Its message carries the check's diagnostics, which
 * say what the plan holds that no slice covers.
 */
export class PlanNotCovered extends TaggedError('PlanNotCovered')<{ message: string }> {
  readonly kind = 'retry' as const;
}

/**
 * The design still carries consequential findings after the planner's one revision and its
 * re-review. Only the operator can settle them, so the run stops before any slice is written.
 */
export class DesignUnresolved extends TaggedError('DesignUnresolved')<{
  message: string;
  findingIds: string[];
}> {
  readonly kind = 'block' as const;
}

/**
 * A step that must leave the repositories alone found them dirty before it ran, or saw them change
 * while it ran. jig keeps the changes as evidence, so only a person can settle them.
 */
export class RepositoryChanged extends TaggedError('RepositoryChanged')<{ message: string }> {
  readonly kind = 'block' as const;
}
