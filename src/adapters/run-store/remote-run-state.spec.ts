import { faker } from '@faker-js/faker';
import { Result } from 'better-result';
import { describe, expect, it } from 'vitest';

import { aFeaturePlan, aRunState, runId } from '../../../tests/support/builders.js';
import { unwrap } from '../../../tests/support/unwrap.js';
import type { RunId } from '../../domain/run-id.js';
import { runBranchFor, type RunState } from '../../domain/run-state.js';
import { GitCommandFailed, RemoteUnavailable } from '../../ports/git-failures.js';
import { RunStateConflict, RunStateInvalid } from '../../ports/run-state-failures.js';
import { type LeasedUpdate, type RemoteRunRepository, remoteRunStore } from './remote-run-state.js';

describe('remoteRunStore', () => {
  describe('load', () => {
    it('knows nothing about a run the remote does not hold, and fetches nothing', async () => {
      const { store, repository } = setup();
      const id = runId();

      expect(unwrap(await store.load(id))).toBeUndefined();
      expect(repository.local.size).toBe(0);
    });

    it('loads the state the remote holds, leaving the run branch alone when the remote has none', async () => {
      const state = aRunState();
      const { store, repository } = setup();
      repository.publishState(state);

      expect(unwrap(await store.load(state.runId))).toEqual(state);
      expect(repository.local.get(branchRef(state.runId))).toBeUndefined();
    });

    it('refuses a state that is not valid run state', async () => {
      const state = aRunState();
      const { store, repository } = setup();
      repository.publishState(state, stateFiles({ ...state, phase: 'awaitingMerge' }));

      const loaded = await store.load(state.runId);

      expect(loaded.isErr() && loaded.error).toBeInstanceOf(RunStateInvalid);
    });

    it('creates the local run branch at the remote head when this clone has none', async () => {
      const state = aRunState();
      const { store, repository } = setup();
      repository.publishState(state);
      const remoteHead = repository.publishBranch(state.runId, repository.commit());

      unwrap(await store.load(state.runId));

      expect(repository.local.get(branchRef(state.runId))).toBe(remoteHead);
      expect(repository.local.get(trackingRef(repository.remote, state.runId))).toBe(remoteHead);
    });

    it('keeps a local run branch equal to the remote', async () => {
      const state = aRunState();
      const { store, repository } = setup();
      repository.publishState(state);
      const head = repository.publishBranch(state.runId, repository.commit());
      repository.local.set(branchRef(state.runId), head);

      unwrap(await store.load(state.runId));

      expect(repository.local.get(branchRef(state.runId))).toBe(head);
    });

    it('keeps a local run branch that is ahead of the remote', async () => {
      const state = aRunState();
      const { store, repository } = setup();
      repository.publishState(state);
      const remoteHead = repository.publishBranch(state.runId, repository.commit());
      const aheadHead = repository.commit(remoteHead);
      repository.local.set(branchRef(state.runId), aheadHead);

      unwrap(await store.load(state.runId));

      expect(repository.local.get(branchRef(state.runId))).toBe(aheadHead);
    });

    it('moves a local run branch that is behind up to the remote', async () => {
      const state = aRunState();
      const { store, repository } = setup();
      repository.publishState(state);
      const behindHead = repository.commit();
      const remoteHead = repository.publishBranch(state.runId, repository.commit(behindHead));
      repository.local.set(branchRef(state.runId), behindHead);
      repository.checkOut(faker.system.directoryPath(), 'refs/heads/main', repository.commit());

      unwrap(await store.load(state.runId));

      expect(repository.local.get(branchRef(state.runId))).toBe(remoteHead);
    });

    it('fast-forwards the worktree that has a stale run branch checked out', async () => {
      const state = aRunState();
      const { store, repository } = setup();
      repository.publishState(state);
      const behindHead = repository.commit();
      const remoteHead = repository.publishBranch(state.runId, repository.commit(behindHead));
      repository.local.set(branchRef(state.runId), behindHead);
      const mainHead = repository.commit();
      repository.checkOut(faker.system.directoryPath(), 'refs/heads/main', mainHead);
      const runWorktree = faker.system.directoryPath();
      repository.checkOut(runWorktree, branchRef(state.runId), behindHead);

      unwrap(await store.load(state.runId));

      expect(repository.worktrees.get(runWorktree)?.head).toBe(remoteHead);
      expect(repository.local.get(branchRef(state.runId))).toBe(remoteHead);
      expect(repository.local.get('refs/heads/main')).toBe(mainHead);
    });

    it('refuses a run whose branch here and on the remote have diverged', async () => {
      const state = aRunState();
      const { store, repository } = setup();
      repository.publishState(state);
      const base = repository.commit();
      repository.publishBranch(state.runId, repository.commit(base));
      const localHead = repository.commit(base);
      repository.local.set(branchRef(state.runId), localHead);

      const loaded = await store.load(state.runId);

      expect(loaded.isErr() && loaded.error).toBeInstanceOf(RunStateConflict);
      expect(repository.local.get(branchRef(state.runId))).toBe(localHead);
    });

    it('reports an ancestry failure after fetching the remote state and branch', async () => {
      const state = aRunState();
      const failure = aGitCommandFailure();
      const { store, repository } = setup({ failures: { isAncestor: failure } });
      repository.publishState(state);
      const remoteHead = repository.publishBranch(state.runId, repository.commit());
      const localHead = repository.commit(remoteHead);
      repository.local.set(branchRef(state.runId), localHead);

      const loaded = await store.load(state.runId);

      expect(loaded.isErr() && loaded.error).toBe(failure);
      expect(repository.local.get(trackingRef(repository.remote, state.runId))).toBe(remoteHead);
      expect(repository.local.get(stateRef(state.runId))).toBe(
        repository.remoteRefs.get(stateRef(state.runId)),
      );
      expect(repository.local.get(branchRef(state.runId))).toBe(localHead);
    });

    it('reports a worktree listing that fails, moving nothing', async () => {
      const state = aRunState();
      const failure = aGitCommandFailure();
      const { store, repository } = setup({ failures: { listWorktreesPorcelain: failure } });
      repository.publishState(state);
      const behindHead = repository.commit();
      repository.publishBranch(state.runId, repository.commit(behindHead));
      repository.local.set(branchRef(state.runId), behindHead);

      const loaded = await store.load(state.runId);

      expect(loaded.isErr() && loaded.error).toBe(failure);
      expect(repository.local.get(branchRef(state.runId))).toBe(behindHead);
    });

    it('reports a remote it cannot reach', async () => {
      const failure = new RemoteUnavailable({ message: faker.lorem.sentence() });
      const { store } = setup({ failures: { listRemote: failure } });

      const loaded = await store.load(runId());

      expect(loaded.isErr() && loaded.error).toBe(failure);
    });

    it('reports a fetch that fails, before touching the run branch', async () => {
      const state = aRunState();
      const failure = new RemoteUnavailable({ message: faker.lorem.sentence() });
      const { store, repository } = setup({ failures: { fetch: failure } });
      repository.publishState(state);
      repository.publishBranch(state.runId, repository.commit());

      const loaded = await store.load(state.runId);

      expect(loaded.isErr() && loaded.error).toBe(failure);
      expect(repository.local.get(branchRef(state.runId))).toBeUndefined();
    });
  });

  describe('peek', () => {
    it('reads the remote state without creating a ref here', async () => {
      const state = aRunState();
      const { store, repository } = setup();
      repository.publishState(state);
      repository.publishBranch(state.runId, repository.commit());

      expect(unwrap(await store.peek(state.runId))).toEqual(state);
      expect(repository.local.size).toBe(0);
    });

    it('knows nothing about a run the remote does not hold', async () => {
      const { store } = setup();

      expect(unwrap(await store.peek(runId()))).toBeUndefined();
    });

    it('refuses a state commit without a run state file', async () => {
      const state = aRunState();
      const { store, repository } = setup();
      repository.publishState(state, new Map());

      const peeked = await store.peek(state.runId);

      expect(peeked.isErr() && peeked.error).toBeInstanceOf(RunStateInvalid);
    });
  });

  describe('save', () => {
    it('publishes the state with the run branch, commit by commit', async () => {
      const first = aRunState({ phase: 'planning' });
      const latest = aRunState({ ...first, phase: 'designing', plan: aFeaturePlan() });
      const { store, repository } = setup();
      const head = repository.commit();
      repository.local.set(branchRef(first.runId), head);

      unwrap(await store.save(first));
      unwrap(await store.save(latest));

      expect(repository.remoteState(first.runId)).toEqual(latest);
      expect(repository.remoteRefs.get(branchRef(first.runId))).toBe(head);
      expect(repository.history(stateRef(first.runId))).toEqual([
        `jig run ${first.runId}: designing`,
        `jig run ${first.runId}: planning`,
      ]);
    });

    it('publishes the state alone when this clone has no run branch', async () => {
      const state = aRunState();
      const { store, repository } = setup();

      unwrap(await store.save(state));

      expect(repository.remoteState(state.runId)).toEqual(state);
      expect(repository.remoteRefs.has(branchRef(state.runId))).toBe(false);
    });

    it('leaves the run branch here when the run defers its code publication', async () => {
      const state = aRunState({ codePublication: 'deferred', codeRevision: faker.git.commitSha() });
      const { store, repository } = setup();
      repository.local.set(branchRef(state.runId), repository.commit());

      unwrap(await store.save(state));

      expect(repository.remoteState(state.runId)).toEqual(state);
      expect(repository.remoteRefs.has(branchRef(state.runId))).toBe(false);
    });

    it('leases the branch it loaded across a deferred save', async () => {
      const state = aRunState();
      const { store, repository } = setup();
      repository.publishState(state);
      const loadedHead = repository.publishBranch(state.runId, repository.commit());
      unwrap(await store.load(state.runId));
      unwrap(await store.save(aRunState({ ...state, codePublication: 'deferred' })));
      const nextHead = repository.commit(loadedHead);
      repository.local.set(branchRef(state.runId), nextHead);

      unwrap(await store.save(aRunState({ ...state, phase: 'describing' })));

      expect(repository.remoteRefs.get(branchRef(state.runId))).toBe(nextHead);
    });

    it('refuses to replace a state another writer pushed since it was loaded', async () => {
      const state = aRunState({ phase: 'planning' });
      const theirs = aRunState({ ...state, phase: 'designing', plan: aFeaturePlan() });
      const { store, repository } = setup();
      repository.publishState(state);
      unwrap(await store.load(state.runId));
      repository.publishState(theirs);

      const saved = await store.save(aRunState({ ...state, phase: 'designing' }));

      expect(saved.isErr() && saved.error).toBeInstanceOf(RunStateConflict);
      expect(repository.remoteState(state.runId)).toEqual(theirs);
    });

    it('keeps its lease when a push fails, so the next save still matches the remote', async () => {
      const state = aRunState({ phase: 'planning' });
      const failure = new RemoteUnavailable({ message: faker.lorem.sentence() });
      const { store, repository } = setup();
      unwrap(await store.save(state));
      repository.failNextPush(failure);

      const failed = await store.save(aRunState({ ...state, phase: 'designing' }));
      const retried = aRunState({ ...state, phase: 'slices' });
      unwrap(await store.save(retried));

      expect(failed.isErr() && failed.error).toBe(failure);
      expect(repository.remoteState(state.runId)).toEqual(retried);
    });

    it('pushes nothing when the state commit fails', async () => {
      const state = aRunState();
      const failure = aGitCommandFailure();
      const { store, repository } = setup({ failures: { commitFile: failure } });

      const saved = await store.save(state);

      expect(saved.isErr() && saved.error).toBe(failure);
      expect(repository.remoteRefs.size).toBe(0);
    });
  });

  function setup(input: { failures?: Failures } = {}) {
    const repository = new FakeRemoteRunRepository(input.failures ?? {});
    return { store: remoteRunStore(repository), repository };
  }
});

interface Failures {
  listRemote?: RemoteUnavailable;
  fetch?: RemoteUnavailable;
  isAncestor?: GitCommandFailed;
  listWorktreesPorcelain?: GitCommandFailed;
  commitFile?: GitCommandFailed;
}

interface Commit {
  parents: string[];
  files: Map<string, string>;
  message: string;
}

/** A clone and its remote as refs over one shared commit graph, the way git keeps them. */
class FakeRemoteRunRepository implements RemoteRunRepository {
  readonly remote = faker.word.noun();
  readonly local = new Map<string, string>();
  readonly remoteRefs = new Map<string, string>();
  readonly worktrees = new Map<string, { ref: string; head: string }>();
  private readonly commits = new Map<string, Commit>();
  private nextPushFailure?: RemoteUnavailable;

  constructor(private readonly failures: Failures) {}

  commit(...parents: string[]): string {
    return this.addCommit({ parents, files: new Map(), message: faker.lorem.sentence() });
  }

  publishState(state: RunState, files = stateFiles(state)): void {
    const ref = stateRef(state.runId);
    const parent = this.remoteRefs.get(ref);
    const commit = this.addCommit({
      parents: parent ? [parent] : [],
      files,
      message: faker.lorem.sentence(),
    });
    this.remoteRefs.set(ref, commit);
  }

  publishBranch(id: RunId, head: string): string {
    this.remoteRefs.set(branchRef(id), head);
    return head;
  }

  checkOut(worktree: string, ref: string, head: string): void {
    this.local.set(ref, head);
    this.worktrees.set(worktree, { ref, head });
  }

  failNextPush(failure: RemoteUnavailable): void {
    this.nextPushFailure = failure;
  }

  remoteState(id: RunId): unknown {
    const commit = this.commits.get(this.remoteRefs.get(stateRef(id)) ?? '');
    return JSON.parse(commit?.files.get('run.json') ?? 'null');
  }

  history(ref: string): string[] {
    const messages: string[] = [];
    let commit = this.commits.get(this.local.get(ref) ?? '');
    while (commit) {
      messages.push(commit.message);
      commit = this.commits.get(commit.parents[0] ?? '');
    }
    return messages;
  }

  async listRemote(refs: string[]) {
    if (this.failures.listRemote) return Result.err(this.failures.listRemote);
    const held = refs.flatMap((ref): [string, string][] => {
      const commit = this.remoteRefs.get(ref);
      return commit ? [[ref, commit]] : [];
    });
    return Result.ok(new Map(held));
  }

  async fetch(refspecs: string[]) {
    if (this.failures.fetch) return Result.err(this.failures.fetch);
    for (const refspec of refspecs) {
      const [source = '', destination = ''] = refspec.replace(/^\+/, '').split(':');
      const commit = this.remoteRefs.get(source);
      if (commit) this.local.set(destination, commit);
    }
    return Result.ok();
  }

  async revision(ref: string) {
    return this.local.get(ref);
  }

  async showFile(ref: string, file: string) {
    const contents = this.commits.get(this.local.get(ref) ?? '')?.files.get(file);
    return contents === undefined ? Result.err(aGitCommandFailure()) : Result.ok(contents);
  }

  async peekRemoteFiles(ref: string) {
    const commit = this.commits.get(this.remoteRefs.get(ref) ?? '');
    return Result.ok(commit && new Map(commit.files));
  }

  async isAncestor(ancestor: string, descendant: string) {
    if (this.failures.isAncestor) return Result.err(this.failures.isAncestor);
    return Result.ok(this.reaches(descendant, ancestor));
  }

  async createRef(ref: string, at: string) {
    return this.updateLocalRef(ref, undefined, at);
  }

  async moveRef(ref: string, from: string, to: string) {
    return this.updateLocalRef(ref, from, to);
  }

  async listWorktreesPorcelain() {
    if (this.failures.listWorktreesPorcelain)
      return Result.err(this.failures.listWorktreesPorcelain);
    const blocks = [...this.worktrees].map(
      ([path, { ref, head }]) => `worktree ${path}\nHEAD ${head}\nbranch ${ref}`,
    );
    return Result.ok(blocks.join('\n\n'));
  }

  async fastForwardWorktree(path: string, to: string) {
    const worktree = this.worktrees.get(path);
    if (!worktree || !this.reaches(to, worktree.head)) return Result.err(aGitCommandFailure());
    worktree.head = to;
    this.local.set(worktree.ref, to);
    return Result.ok();
  }

  async commitFile(ref: string, file: string, contents: string, message: string) {
    if (this.failures.commitFile) return Result.err(this.failures.commitFile);
    const parent = this.local.get(ref);
    const commit = this.addCommit({
      parents: parent ? [parent] : [],
      files: new Map([[file, contents]]),
      message,
    });
    this.local.set(ref, commit);
    return Result.ok(commit);
  }

  async pushLeased(updates: LeasedUpdate[]) {
    const failure = this.nextPushFailure;
    this.nextPushFailure = undefined;
    if (failure) return Result.err(failure);
    if (updates.some(({ ref, expected }) => this.remoteRefs.get(ref) !== expected)) {
      return Result.err(new RunStateConflict({ message: faker.lorem.sentence() }));
    }
    for (const { ref, source } of updates) this.remoteRefs.set(ref, this.local.get(source) ?? '');
    return Result.ok();
  }

  private updateLocalRef(ref: string, from: string | undefined, to: string) {
    const checkedOut = [...this.worktrees.values()].some((worktree) => worktree.ref === ref);
    if (checkedOut || this.local.get(ref) !== from) return Result.err(aGitCommandFailure());
    this.local.set(ref, to);
    return Result.ok();
  }

  private addCommit(commit: Commit): string {
    const sha = faker.git.commitSha();
    this.commits.set(sha, commit);
    return sha;
  }

  private reaches(from: string, target: string): boolean {
    if (from === target) return true;
    return (this.commits.get(from)?.parents ?? []).some((parent) => this.reaches(parent, target));
  }
}

function stateFiles(state: object) {
  return new Map([['run.json', JSON.stringify(state)]]);
}

function aGitCommandFailure() {
  return new GitCommandFailed({
    message: faker.lorem.sentence(),
    command: `git ${faker.word.verb()}`,
    output: faker.lorem.sentence(),
  });
}

function stateRef(id: RunId) {
  return `refs/jig/${id}`;
}

function branchRef(id: RunId) {
  return `refs/heads/${runBranchFor(id)}`;
}

function trackingRef(remote: string, id: RunId) {
  return `refs/remotes/${remote}/${runBranchFor(id)}`;
}
