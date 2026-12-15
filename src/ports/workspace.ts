import { type Result, TaggedError } from 'better-result';

import type { ChangedFile } from '../domain/protected-paths.js';
import type { AddedLine } from '../domain/review-evidence.js';
import type { CommitSummary } from '../domain/usage.js';
import type { WorkFacts } from '../domain/work-facts.js';
import type { SandboxUnavailable } from './agent-session.js';
import type { GitCommandFailed, RemoteUnavailable } from './git-failures.js';
import type { LocalStateUnwritable } from './local-state.js';

/** The run's branch, seen from the host, and how the sandbox's work reaches it. */
export interface Workspace {
  /**
   * Commits whatever is uncommitted in the sandbox, through the repository's own commit hooks, then brings its commits onto the run branch.
   * Work after `approved` may be replaced; `approved` itself must stay in the history.
   */
  saveWork(message: string, options: { approved: string }): Promise<Result<void, SaveWorkFailure>>;
  /** The commit at the tip of the run branch. */
  headCommit(): Promise<Result<string, GitCommandFailed>>;
  /** The base branch commit the run branch was cut from. */
  forkPoint(): Promise<Result<string, GitCommandFailed>>;
  /** HEAD, with the size of everything committed after `since`. */
  summariseCommitsSince(since: string): Promise<Result<CommitSummary, GitCommandFailed>>;
  /**
   * What the run branch changed from `start` to the tip it resolved as `end`: each file and how,
   * and every line it added, at its destination path and one-based line number.
   */
  reviewChangesSince(start: string): Promise<Result<ReviewChanges, GitCommandFailed>>;
  /** Where the run's work stands right now: the host's run branch and the sandbox clone beside it. */
  collectFacts(): Promise<Result<WorkFacts, GitCommandFailed | SandboxUnavailable>>;
  /** Reads a file from the operator's repository, relative to its root; undefined when absent. */
  readRepoFile(relativePath: string): Promise<Result<string | undefined, RepoFileReadFailed>>;
  /**
   * Fails with `MergeFailed` when the branch's content is not what `approved` holds, the base
   * branch is not checked out, is dirty, or conflicts.
   */
  mergeRunBranch(options: { approved: string | undefined }): Promise<Result<void, MergeFailed>>;
  /** Whether the run's changes are in the base, locally or on its remote, by any kind of merge. */
  isRunBranchMerged(): Promise<Result<boolean, GitCommandFailed | RemoteUnavailable>>;
}

/** Why the sandbox's work did not reach the run branch. */
export type SaveWorkFailure =
  | GitCommandFailed
  | CommitImportRefused
  | CommitRejected
  | SandboxUnavailable
  | LocalStateUnwritable;

export interface ReviewChanges {
  end: string;
  changedFiles: ChangedFile[];
  addedLines: AddedLine[];
}

/** Every failure a workspace method returns. */
export type WorkspaceFailure =
  | SaveWorkFailure
  | MergeFailed
  | GitCommandFailed
  | RemoteUnavailable
  | SandboxUnavailable
  | RepoFileReadFailed;

/**
 * A file in the operator's repository is there but cannot be read: a permission, a directory in its
 * place. Treating it as absent would silently drop what the operator put there, so the run stops
 * until they repair it; `cause` is what the filesystem reported.
 */
export class RepoFileReadFailed extends TaggedError('RepoFileReadFailed')<{
  message: string;
  cause: unknown;
}> {
  readonly kind = 'fatal' as const;
}

export class MergeFailed extends TaggedError('MergeFailed')<{ message: string }> {
  readonly kind = 'block' as const;
}

/** The sandbox's commits were not taken: its answers did not add up, or it rewrote approved work. */
export class CommitImportRefused extends TaggedError('CommitImportRefused')<{ message: string }> {
  readonly kind = 'block' as const;
}

/** The target repository's commit hooks refused the commit; `output` is what they printed. */
export class CommitRejected extends TaggedError('CommitRejected')<{
  message: string;
  output: string;
}> {
  readonly kind = 'block' as const;
}
