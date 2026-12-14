import { Result } from 'better-result';

import type { RunId } from '../../domain/run-id.js';
import {
  defersCodePublication,
  runBranchFor,
  type RunState,
  runStateSchema,
} from '../../domain/run-state.js';
import { messageOf } from '../../failures/messages.js';
import type { GitCommandFailed, RemoteUnavailable } from '../../ports/git-failures.js';
import { RunStateConflict, RunStateInvalid } from '../../ports/run-state-failures.js';
import type { RunStore } from '../../ports/run-store.js';

/** The git operations a remote run store makes, on this clone and its remote. */
export interface RemoteRunRepository {
  readonly remote: string;
  /** The commit each of `refs` points at on the remote, for those it has. */
  listRemote(refs: string[]): Promise<Result<Map<string, string>, RemoteFailure>>;
  fetch(refspecs: string[]): Promise<Result<void, RemoteFailure>>;
  revision(ref: string): Promise<string | undefined>;
  showFile(ref: string, file: string): Promise<Result<string, GitCommandFailed>>;
  /** The files of the remote's `ref`, read without creating or moving a ref here. */
  peekRemoteFiles(
    ref: string,
  ): Promise<Result<Map<string, string> | undefined, RemoteFailure | GitCommandFailed>>;
  isAncestor(ancestor: string, descendant: string): Promise<Result<boolean, GitCommandFailed>>;
  /** Points `ref` at `to` only while it still points at `expected`; `undefined` expects no ref. */
  updateRef(
    ref: string,
    to: string,
    expected: string | undefined,
  ): Promise<Result<void, GitCommandFailed>>;
  /** `git worktree list --porcelain`. */
  listWorktrees(): Promise<Result<string, GitCommandFailed>>;
  fastForwardWorktree(worktree: string, to: string): Promise<Result<void, GitCommandFailed>>;
  /** Commits `contents` as the only file on top of `ref` and moves `ref` to that commit. */
  commitFile(
    ref: string,
    file: string,
    contents: string,
    message: string,
  ): Promise<Result<string, GitCommandFailed>>;
  /** Pushes every update or none. */
  pushLeased(updates: LeasedUpdate[]): Promise<Result<void, RemoteFailure>>;
}

type RemoteFailure = RunStateConflict | RemoteUnavailable;

/** A ref update a push makes only while the remote still holds `expected`, or nothing for none. */
export interface LeasedUpdate {
  ref: string;
  expected?: string;
  source: string;
}

/** What the remote held for a run when this store last looked or pushed; a save leases against it. */
interface RemoteRun {
  state?: string;
  branch?: string;
}

/**
 * Keeps each run's state as a commit on a hidden `refs/jig/<runId>` ref and pushes it, with the
 * run branch, to a remote — so another machine, such as a retried CI job, can resume the run.
 * The hidden ref keeps state commits out of the repository's branch list. A save only replaces
 * what this store last saw on the remote, so a concurrent writer is refused rather than overwritten.
 * A run that defers its code publication pushes its state alone: the branch stays on this clone.
 */
export function remoteRunStore(repository: RemoteRunRepository): RunStore {
  const seenOnRemote = new Map<RunId, RemoteRun>();
  return {
    load: (runId) =>
      Result.gen(async function* () {
        const remoteRun = yield* Result.await(fetchRun(repository, runId));
        seenOnRemote.set(runId, remoteRun);
        if (!remoteRun.state) return Result.ok(undefined);
        if (remoteRun.branch) {
          yield* Result.await(catchUpRunBranch(repository, runId, remoteRun.branch));
        }
        const shown = yield* Result.await(repository.showFile(stateRef(runId), STATE_FILE));
        return parseState(shown, repository.remote);
      }),
    peek: (runId) =>
      Result.gen(async function* () {
        const files = yield* Result.await(repository.peekRemoteFiles(stateRef(runId)));
        if (!files) return Result.ok(undefined);
        return parseState(files.get(STATE_FILE) ?? '', repository.remote);
      }),
    save: (state) =>
      Result.gen(async function* () {
        const commit = yield* Result.await(
          repository.commitFile(
            stateRef(state.runId),
            STATE_FILE,
            `${JSON.stringify(state, null, 2)}\n`,
            `jig run ${state.runId}: ${state.phase}`,
          ),
        );
        const branch = defersCodePublication(state)
          ? undefined
          : await repository.revision(branchRef(state.runId));
        const lease = seenOnRemote.get(state.runId) ?? {};
        yield* Result.await(repository.pushLeased(leasedUpdates(state.runId, lease, branch)));
        seenOnRemote.set(state.runId, { state: commit, branch: branch ?? lease.branch });
        return Result.ok();
      }),
  };
}

/** Brings the run's refs over from the remote; the run branch lands on a remote-tracking ref. */
function fetchRun(
  repository: RemoteRunRepository,
  runId: RunId,
): Promise<Result<RemoteRun, RemoteFailure>> {
  return Result.gen(async function* () {
    const refsOnRemote = yield* Result.await(
      repository.listRemote([stateRef(runId), branchRef(runId)]),
    );
    if (!refsOnRemote.has(stateRef(runId))) return Result.ok({});
    const hasBranch = refsOnRemote.has(branchRef(runId));
    const tracking = trackingRef(repository.remote, runId);
    yield* Result.await(
      repository.fetch([
        `+${stateRef(runId)}:${stateRef(runId)}`,
        ...(hasBranch ? [`+${branchRef(runId)}:${tracking}`] : []),
      ]),
    );
    return Result.ok({
      state: await repository.revision(stateRef(runId)),
      branch: hasBranch ? await repository.revision(tracking) : undefined,
    });
  });
}

function stateRef(runId: RunId): string {
  return `refs/jig/${runId}`;
}

function branchRef(runId: RunId): string {
  return `refs/heads/${runBranchFor(runId)}`;
}

function trackingRef(remote: string, runId: RunId): string {
  return `refs/remotes/${remote}/${runBranchFor(runId)}`;
}

/**
 * Moves the local run branch to the remote's when it is behind, keeps it when it is ahead with
 * commits not pushed yet, and refuses when the two have diverged.
 */
function catchUpRunBranch(
  repository: RemoteRunRepository,
  runId: RunId,
  remoteHead: string,
): Promise<Result<void, RunStateConflict | GitCommandFailed>> {
  return Result.gen(async function* () {
    const local = await repository.revision(branchRef(runId));
    if (!local) return repository.updateRef(branchRef(runId), remoteHead, undefined);
    const remoteIsAncestor = yield* Result.await(repository.isAncestor(remoteHead, local));
    if (remoteIsAncestor) return Result.ok();
    const localIsAncestor = yield* Result.await(repository.isAncestor(local, remoteHead));
    if (!localIsAncestor) {
      return Result.err(
        new RunStateConflict({
          message: `The run branch "${runBranchFor(runId)}" here and on ${repository.remote} have diverged.`,
        }),
      );
    }
    return fastForward(repository, runId, local, remoteHead);
  });
}

/** Git refuses to move a branch a worktree has checked out, so that worktree is moved instead. */
function fastForward(
  repository: RemoteRunRepository,
  runId: RunId,
  from: string,
  to: string,
): Promise<Result<void, GitCommandFailed>> {
  return Result.gen(async function* () {
    const worktrees = yield* Result.await(repository.listWorktrees());
    const worktree = worktreeWithCheckedOut(worktrees, branchRef(runId));
    return worktree
      ? repository.fastForwardWorktree(worktree, to)
      : repository.updateRef(branchRef(runId), to, from);
  });
}

function worktreeWithCheckedOut(porcelain: string, ref: string): string | undefined {
  const entry = porcelain
    .split('\n\n')
    .map((block) => block.split('\n'))
    .find((lines) => lines.includes(`branch ${ref}`));
  return entry?.[0]?.replace(/^worktree /, '');
}

/** The one file a state commit holds. */
const STATE_FILE = 'run.json';

function parseState(shown: string, remote: string): Result<RunState, RunStateInvalid> {
  return Result.try({
    try: () => runStateSchema.parse(JSON.parse(shown)),
    catch: (cause) =>
      new RunStateInvalid({
        message: `The run's state on ${remote} is not valid: ${messageOf(cause)}`,
      }),
  });
}

function leasedUpdates(runId: RunId, lease: RemoteRun, branch: string | undefined): LeasedUpdate[] {
  const state = { ref: stateRef(runId), expected: lease.state, source: stateRef(runId) };
  if (!branch) return [state];
  return [state, { ref: branchRef(runId), expected: lease.branch, source: branchRef(runId) }];
}
