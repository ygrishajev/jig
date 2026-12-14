import type { Result } from 'better-result';

import type { RunId } from '../../domain/run-id.js';
import type { RunState } from '../../domain/run-state.js';
import type { GitCommandFailed } from '../../ports/git-failures.js';
import type { RunStore, RunStoreFailure } from '../../ports/run-store.js';
import { RemoteRef } from '../git/remote-ref.js';
import { isAncestor } from '../git/repository.js';
import { type RemoteRunRepository, remoteRunStore } from './remote-run-state.js';

/** A remote run store on this clone's git and its `remote`; see `remoteRunStore`. */
export class GitRemoteRunStore implements RunStore {
  private readonly store: RunStore;

  constructor(repoRoot: string, remote = 'origin') {
    this.store = remoteRunStore(gitRemoteRunRepository(repoRoot, remote));
  }

  load(runId: RunId): Promise<Result<RunState | undefined, RunStoreFailure>> {
    return this.store.load(runId);
  }

  peek(runId: RunId): Promise<Result<RunState | undefined, RunStoreFailure>> {
    return this.store.peek(runId);
  }

  save(state: RunState): Promise<Result<void, RunStoreFailure>> {
    return this.store.save(state);
  }
}

function gitRemoteRunRepository(repoRoot: string, remote: string): RemoteRunRepository {
  const refs = new RemoteRef(repoRoot, remote);
  const run = async (args: string[]): Promise<Result<void, GitCommandFailed>> =>
    (await refs.required(args)).map(() => undefined);
  return {
    remote,
    listRemote: (wanted) => refs.list(wanted),
    fetch: (refspecs) => refs.fetch(refspecs),
    revision: (ref) => refs.revision(ref),
    showFile: (ref, file) => refs.required(['show', `${ref}:${file}`]),
    peekRemoteFiles: (ref) => refs.peek(ref),
    isAncestor: (ancestor, descendant) => isAncestor(repoRoot, ancestor, descendant),
    createRef: (ref, at) => run(['update-ref', ref, at, '']),
    moveRef: (ref, from, to) => run(['update-ref', ref, to, from]),
    listWorktreesPorcelain: () => refs.required(['worktree', 'list', '--porcelain']),
    fastForwardWorktree: (worktree, to) =>
      run(['-C', worktree, 'merge', '--ff-only', '--quiet', to]),
    commitFile: (ref, file, contents, message) => refs.commitFile(ref, file, contents, message),
    pushLeased: (updates) => refs.pushLeased(updates),
  };
}
