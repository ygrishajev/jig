import { Result } from 'better-result';
import path from 'node:path';
import lockfile from 'proper-lockfile';

import type { RunId } from '../../domain/run-id.js';
import { messageOf } from '../../failures/messages.js';
import { LocalStateUnwritable } from '../../ports/local-state.js';
import type { RunLock } from '../../ports/run-lock.js';
import { RunInProgress, RunLockLost } from '../../ports/run-state-failures.js';
import { onLocalState } from './local-state.js';
import { findLinkInRunDirectory, makeRunDirectory, runDirectory } from './run-paths.js';

/**
 * Makes this process the run's only writer until the returned lock is released. A second
 * process fails at once with `RunInProgress` rather than waiting for the first to finish. Every
 * write of a run comes after this lock, so a run directory holding a link is refused here. A lock
 * that stops being refreshed in time is lost for good: another process may take the run over.
 * `staleAfterMs` exists so a spec can see a loss without waiting the production interval.
 */
export async function lockRun(
  repoRoot: string,
  runId: RunId,
  { staleAfterMs = STALE_LOCK_MS }: { staleAfterMs?: number } = {},
): Promise<Result<RunLock, RunInProgress | LocalStateUnwritable>> {
  const directory = runDirectory(repoRoot, runId);
  const lockfilePath = path.join(directory, 'run.lock');
  const link = await onLocalState(directory, async () => findLinkInRunDirectory(repoRoot, runId));
  if (link.isErr()) return Result.err(link.error);
  if (link.value) {
    return Result.err(
      new LocalStateUnwritable({
        message: `Refusing to use run "${runId}": ${link.value} is a symbolic link.`,
        path: link.value,
      }),
    );
  }
  const ownership = { lost: false };
  const locked = await Result.tryPromise({
    try: async () => {
      await makeRunDirectory(repoRoot, runId);
      return lockfile.lock(directory, {
        lockfilePath,
        realpath: false,
        stale: staleAfterMs,
        retries: 0,
        onCompromised: () => {
          ownership.lost = true;
        },
      });
    },
    catch: (cause) =>
      hasCode(cause, 'ELOCKED')
        ? new RunInProgress({
            message: `Run "${runId}" is already running in another jig process.`,
          })
        : new LocalStateUnwritable({
            message: `Cannot lock run "${runId}" at ${lockfilePath}: ${messageOf(cause)}`,
            path: lockfilePath,
          }),
  });
  return locked.map((unlock) => ({
    checkHeld: () =>
      ownership.lost
        ? Result.err(
            new RunLockLost({
              message: `Run "${runId}" lost its lock at ${lockfilePath}, so another jig process may be running it; nothing more is saved.`,
            }),
          )
        : Result.ok(),
    release: () => releaseLock(unlock, runId, lockfilePath),
  }));
}

/**
 * A live holder refreshes its lock every half of this; a lock left this long without a refresh
 * belongs to a process that died, and the next run takes it over.
 */
const STALE_LOCK_MS = 30_000;

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

async function releaseLock(
  unlock: () => Promise<void>,
  runId: RunId,
  lockfilePath: string,
): Promise<Result<void, LocalStateUnwritable>> {
  const unlocked = await Result.tryPromise({
    try: () => unlock(),
    catch: (cause): ReleaseFailure =>
      hasCode(cause, 'ERELEASED')
        ? ALREADY_RELEASED
        : new LocalStateUnwritable({
            message: `Cannot release run "${runId}" at ${lockfilePath}: ${messageOf(cause)}`,
            path: lockfilePath,
          }),
  });
  return unlocked.tryRecover((failure) =>
    failure === ALREADY_RELEASED ? Result.ok() : Result.err(failure),
  );
}

const ALREADY_RELEASED = 'already-released';

type ReleaseFailure = typeof ALREADY_RELEASED | LocalStateUnwritable;
