import { Result } from 'better-result';

import type { RepositoryChanged } from '../domain/errors.js';
import { requireCleanEntry, requireUnchangedWork } from '../domain/repository-integrity.js';
import type { SandboxUnavailable } from '../ports/agent-session.js';
import type { GitCommandFailed } from '../ports/git-failures.js';
import type { Workspace } from '../ports/workspace.js';

/** Why a guarded call's repositories could not be trusted: they changed, or could not be observed. */
export type RepositoryGuardFailure = RepositoryChanged | GitCommandFailed | SandboxUnavailable;

/**
 * Runs an agent call that must leave the repositories alone. It starts only on clean repositories,
 * and a change seen once the call ends outranks whatever the call returned, a failure included.
 * Only the two ends are observed: a change the call undoes before it ends goes unseen.
 */
export function withUnchangedRepository<T, E>(
  step: string,
  workspace: Workspace,
  call: () => Promise<Result<T, E>>,
): Promise<Result<T, E | RepositoryGuardFailure>> {
  return Result.gen(async function* () {
    const before = yield* Result.await(workspace.collectFacts());
    yield* requireCleanEntry(step, before);
    const called = await call();
    const after = yield* Result.await(workspace.collectFacts());
    yield* requireUnchangedWork(step, before, after);
    return called;
  });
}
