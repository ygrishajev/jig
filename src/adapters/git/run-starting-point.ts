import { Result } from 'better-result';

import type { GitCommandFailed, RepositoryInvalid } from '../../ports/git-failures.js';
import { getCurrentBranch } from './branch.js';
import { exactHead } from './run-history.js';

/** Where a new run in `repoRoot` starts: the branch checked out there, and the commit it is at. */
export function runStartingPoint(repoRoot: string): {
  startingPoint(): Promise<
    Result<
      { baseBranch: string; startingCommit: string | undefined },
      RepositoryInvalid | GitCommandFailed
    >
  >;
} {
  return {
    startingPoint: async () => {
      const baseBranch = await getCurrentBranch(repoRoot);
      if (baseBranch.isErr()) return Result.err(baseBranch.error);
      const startingCommit = await exactHead(repoRoot, 'HEAD');
      if (startingCommit.isErr()) return Result.err(startingCommit.error);
      return Result.ok({ baseBranch: baseBranch.value, startingCommit: startingCommit.value });
    },
  };
}
