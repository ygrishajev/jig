import type { Result } from 'better-result';

import type { LocalStateUnwritable } from './local-state.js';
import type { RunLockLost } from './run-state-failures.js';

/** This process's ownership of one run: while it holds, no other process writes the run. */
export interface RunLock {
  /** Answers at once; once ownership is lost it stays lost, so a later check never passes again. */
  checkHeld(): Result<void, RunLockLost>;
  /** Gives the run up; a lock already lost releases without failing. */
  release(): Promise<Result<void, LocalStateUnwritable>>;
}
