import { Result } from 'better-result';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ChangedFile, ChangeKind } from '../../domain/protected-paths.js';
import type { RunId } from '../../domain/run-id.js';
import { runBranchFor } from '../../domain/run-state.js';
import type { CommitSummary } from '../../domain/usage.js';
import type { GitFacts, WorkFacts } from '../../domain/work-facts.js';
import { messageOf } from '../../failures/messages.js';
import type { SandboxUnavailable } from '../../ports/agent-session.js';
import { GitCommandFailed, type RemoteUnavailable } from '../../ports/git-failures.js';
import { LocalStateUnwritable } from '../../ports/local-state.js';
import type { SandboxGit } from '../../ports/sandbox-git.js';
import {
  CommitImportRefused,
  CommitRejected,
  MergeFailed,
  RepoFileReadFailed,
  type ReviewChanges,
  type SaveWorkFailure,
  type Workspace,
} from '../../ports/workspace.js';
import { isBranchMergedInto, mergeBranchInto } from './merge.js';
import { addedLinesIn, PATCH_FORMAT } from './patch.js';
import {
  gitCommand,
  isAncestor,
  isWorkingTreeClean,
  openRepo,
  openRepoWithoutHooks,
} from './repository.js';

export interface GitWorkspaceOptions {
  repoRoot: string;
  worktreePath: string;
  runId: RunId;
  baseBranch: string;
  sandbox: SandboxGit;
  signing: CommitSigning;
}

/** `repo` signs the run branch with the repository's setup when jig merges it; `skip` never does. */
export type CommitSigning = 'repo' | 'skip';

export class GitWorkspace implements Workspace {
  private readonly runBranch: string;

  constructor(private readonly options: GitWorkspaceOptions) {
    this.runBranch = runBranchFor(options.runId);
  }

  saveWork(
    message: string,
    { approved }: { approved: string },
  ): Promise<Result<void, SaveWorkFailure>> {
    return Result.gen(async function* (this: GitWorkspace) {
      yield* Result.await(this.commitInSandbox(message));
      yield* Result.await(this.importCommits(approved));
      return Result.ok();
    }, this);
  }

  private async commitInSandbox(
    message: string,
  ): Promise<Result<void, GitCommandFailed | CommitRejected | SandboxUnavailable>> {
    const status = await this.sandboxGit(['status', '--porcelain']);
    if (status.isErr() || status.value === '') return status.map(() => undefined);
    const added = await this.sandboxGit(['add', '-A']);
    if (added.isErr()) return added.map(() => undefined);
    const committed = await this.options.sandbox.execGit(['commit', '-q', '-m', message]);
    if (committed.isErr()) return Result.err(committed.error);
    const { exitCode, output } = committed.value;
    return exitCode === 0
      ? Result.ok()
      : Result.err(
          new CommitRejected({
            message: `The repository's commit hooks rejected the commit: ${output.trim()}`,
            output: output.trim(),
          }),
        );
  }

  private async sandboxGit(
    args: string[],
  ): Promise<Result<string, GitCommandFailed | SandboxUnavailable>> {
    const ran = await this.options.sandbox.execGit(args);
    if (ran.isErr()) return Result.err(ran.error);
    const { exitCode, output } = ran.value;
    return exitCode === 0
      ? Result.ok(output.trim())
      : Result.err(
          new GitCommandFailed({
            message: `git ${args[0]} failed in the sandbox: ${output.trim()}`,
            command: `git ${args.join(' ')}`,
            output,
          }),
        );
  }

  /**
   * Commits cross as a bundle, read as data: the host never opens the sandbox's repository, and
   * believes nothing it reports until the fetched commits bear it out.
   */
  private importCommits(approved: string): Promise<Result<void, SaveWorkFailure>> {
    return Result.gen(async function* (this: GitWorkspace) {
      const head = yield* Result.await(this.sandboxGit(['rev-parse', 'HEAD']));
      if (head === (yield* Result.await(this.headCommit()))) return Result.ok();
      if (head === approved) return this.moveRunBranchTo(approved);
      const fetched = yield* Result.await(this.fetchFromSandbox(approved));
      if (fetched !== head) {
        return Result.err(
          new CommitImportRefused({
            message: `The sandbox reported ${head} as its head, but its bundle holds ${fetched}.`,
          }),
        );
      }
      if (!(yield* Result.await(isAncestor(this.options.repoRoot, approved, fetched)))) {
        return Result.err(
          new CommitImportRefused({
            message: `The sandbox rewrote approved commit ${approved}, so its work was not taken.`,
          }),
        );
      }
      return this.moveRunBranchTo(fetched);
    }, this);
  }

  private moveRunBranchTo(commit: string): Promise<Result<void, GitCommandFailed>> {
    return gitCommand('reset', async () => {
      await openRepoWithoutHooks(this.options.worktreePath).raw(['reset', '-q', '--hard', commit]);
    });
  }

  private fetchFromSandbox(
    approved: string,
  ): Promise<Result<string, GitCommandFailed | SandboxUnavailable | LocalStateUnwritable>> {
    return Result.gen(async function* (this: GitWorkspace) {
      const directory = yield* Result.await(makeImportDirectory());
      try {
        const hostBundle = path.join(directory, 'out.bundle');
        yield* Result.await(
          this.sandboxGit([
            'bundle',
            'create',
            '-q',
            OUTGOING_BUNDLE,
            this.runBranch,
            `^${approved}`,
          ]),
        );
        yield* Result.await(this.options.sandbox.copyOut(OUTGOING_BUNDLE, hostBundle));
        return gitCommand('fetch', async () => {
          const git = openRepoWithoutHooks(this.options.worktreePath);
          await git.raw([
            '-c',
            'fetch.fsckObjects=true',
            'fetch',
            '-q',
            hostBundle,
            this.runBranch,
          ]);
          return (await git.revparse(['FETCH_HEAD'])).trim();
        });
      } finally {
        await removeImportDirectory(directory);
      }
    }, this);
  }

  headCommit(): Promise<Result<string, GitCommandFailed>> {
    return gitCommand('rev-parse', async () =>
      (await openRepo(this.options.repoRoot).revparse([this.runBranch])).trim(),
    );
  }

  forkPoint(): Promise<Result<string, GitCommandFailed>> {
    return gitCommand('merge-base', async () => {
      const forkPoint = await openRepo(this.options.repoRoot).raw([
        'merge-base',
        this.options.baseBranch,
        this.runBranch,
      ]);
      return forkPoint.trim();
    });
  }

  summariseCommitsSince(since: string): Promise<Result<CommitSummary, GitCommandFailed>> {
    return Result.gen(async function* (this: GitWorkspace) {
      const sha = yield* Result.await(this.headCommit());
      const diff = yield* Result.await(
        gitCommand('diff', () => openRepo(this.options.repoRoot).diffSummary([since, sha])),
      );
      return Result.ok({
        sha,
        filesChanged: diff.changed,
        insertions: diff.insertions,
        deletions: diff.deletions,
      });
    }, this);
  }

  reviewChangesSince(start: string): Promise<Result<ReviewChanges, GitCommandFailed>> {
    return Result.gen(async function* (this: GitWorkspace) {
      const end = yield* Result.await(this.headCommit());
      const nameStatus = yield* Result.await(this.diff(['--name-status', '-z'], start, end));
      const patch = yield* Result.await(this.diff(PATCH_FORMAT, start, end));
      return addedLinesIn(patch).map((addedLines) => ({
        end,
        changedFiles: parseChangedFiles(nameStatus),
        addedLines,
      }));
    }, this);
  }

  private diff(
    format: readonly string[],
    start: string,
    end: string,
  ): Promise<Result<string, GitCommandFailed>> {
    return gitCommand('diff', () =>
      openRepoWithoutHooks(this.options.worktreePath).raw([
        'diff',
        ...REVIEW_DIFF_OPTIONS,
        ...format,
        start,
        end,
      ]),
    );
  }

  async readRepoFile(
    relativePath: string,
  ): Promise<Result<string | undefined, RepoFileReadFailed>> {
    const filePath = path.join(this.options.repoRoot, relativePath);
    const read = await Result.tryPromise({
      try: () => readFile(filePath, 'utf-8'),
      catch: (cause) =>
        new RepoFileReadFailed({ message: `Cannot read ${filePath}: ${messageOf(cause)}`, cause }),
    });
    return read.tryRecover((failure) =>
      isMissingFile(failure.cause) ? Result.ok(undefined) : Result.err(failure),
    );
  }

  collectFacts(): Promise<Result<WorkFacts, GitCommandFailed | SandboxUnavailable>> {
    return Result.gen(async function* (this: GitWorkspace) {
      return Result.ok({
        host: yield* Result.await(this.hostFacts()),
        sandbox: yield* Result.await(this.sandboxFacts()),
      });
    }, this);
  }

  /** The run branch as the host holds it: its tip, the content that tip holds, and whether its worktree is clean. */
  private hostFacts(): Promise<Result<GitFacts, GitCommandFailed>> {
    return Result.gen(async function* (this: GitWorkspace) {
      const commit = yield* Result.await(
        gitCommand('rev-parse', () => openRepo(this.options.repoRoot).revparse([this.runBranch])),
      );
      const tree = yield* Result.await(
        gitCommand('rev-parse', () =>
          openRepo(this.options.repoRoot).revparse([`${this.runBranch}^{tree}`]),
        ),
      );
      const clean = yield* Result.await(isWorkingTreeClean(this.options.worktreePath));
      return Result.ok({ commit: commit.trim(), tree: tree.trim(), clean });
    }, this);
  }

  /** The sandbox clone as it stands: its head, the content that head holds, and whether it is clean. */
  private sandboxFacts(): Promise<Result<GitFacts, GitCommandFailed | SandboxUnavailable>> {
    return Result.gen(async function* (this: GitWorkspace) {
      const commit = yield* Result.await(this.sandboxGit(['rev-parse', 'HEAD']));
      const tree = yield* Result.await(this.sandboxGit(['rev-parse', 'HEAD^{tree}']));
      const status = yield* Result.await(this.sandboxGit(['status', '--porcelain']));
      return Result.ok({ commit, tree, clean: status === '' });
    }, this);
  }

  async mergeRunBranch({
    approved,
  }: {
    approved: string | undefined;
  }): Promise<Result<void, MergeFailed>> {
    const { repoRoot, baseBranch, signing } = this.options;
    const tip = await this.refuseUnapprovedTip(approved);
    if (tip.isErr()) return tip;
    if (signing === 'repo') {
      const signed = await this.signRunBranch();
      if (signed.isErr()) return signed;
    }
    const merged = await mergeBranchInto(repoRoot, this.runBranch, baseBranch, {
      sign: signing === 'repo',
    });
    if (merged.isOk()) return Result.ok();
    await abortMergeInProgress(repoRoot);
    return Result.err(
      new MergeFailed({
        message: `Merging "${this.runBranch}" into "${baseBranch}" failed: ${merged.error.message}`,
      }),
    );
  }

  /** By content, not SHA: signing rewrites the commits, and a merge may be tried again after it. */
  private async refuseUnapprovedTip(
    approved: string | undefined,
  ): Promise<Result<void, MergeFailed>> {
    const trees = await gitCommand('rev-parse', async () => {
      const git = openRepo(this.options.repoRoot);
      return [
        await git.revparse([`${this.runBranch}^{tree}`]),
        approved && (await git.revparse([`${approved}^{tree}`])),
      ];
    });
    if (trees.isErr()) return Result.err(new MergeFailed({ message: trees.error.message }));
    return trees.value[0] === trees.value[1]
      ? Result.ok()
      : Result.err(
          new MergeFailed({
            message: `Refusing to merge "${this.runBranch}": its tip is not the last approved commit.`,
          }),
        );
  }

  /** Runs only when the operator asked, and only now, so SHAs stay stable for the whole run. */
  private async signRunBranch(): Promise<Result<void, MergeFailed>> {
    const forkPoint = await this.forkPoint();
    if (forkPoint.isErr()) return Result.err(new MergeFailed({ message: forkPoint.error.message }));
    const git = openRepoWithoutHooks(this.options.worktreePath);
    const signed = await gitCommand('rebase', () =>
      git.raw(['rebase', '-q', '--force-rebase', '--gpg-sign', forkPoint.value]),
    );
    if (signed.isOk()) return Result.ok();
    await git.raw(['rebase', '--abort']).catch(() => undefined);
    return Result.err(
      new MergeFailed({ message: `Could not sign "${this.runBranch}": ${signed.error.message}` }),
    );
  }

  isRunBranchMerged(): Promise<Result<boolean, GitCommandFailed | RemoteUnavailable>> {
    return isBranchMergedInto(this.options.repoRoot, this.runBranch, this.options.baseBranch);
  }
}

function makeImportDirectory(): Promise<Result<string, LocalStateUnwritable>> {
  const prefix = path.join(tmpdir(), 'jig-import-');
  return Result.tryPromise({
    try: () => mkdtemp(prefix),
    catch: (cause) =>
      new LocalStateUnwritable({
        message: `Cannot make a directory for the sandbox's commits: ${messageOf(cause)}`,
        path: prefix,
      }),
  });
}

/** Inside the clone's `.git`, so a bundle can never be committed by `git add -A`. */
const OUTGOING_BUNDLE = '.git/jig-out.bundle';

/** The bundle in it is already fetched; a leftover in the temp directory harms nothing. */
async function removeImportDirectory(directory: string): Promise<void> {
  await rm(directory, { recursive: true, force: true }).catch(() => undefined);
}

/** Reads `git diff --name-status -z` output: a status, then a path — and the new path after the old when the status renames or copies. */
function parseChangedFiles(raw: string): ChangedFile[] {
  const changes: ChangedFile[] = [];
  const fields = raw.split('\0');
  for (let at = 0; at < fields.length;) {
    const status = fields[at++];
    if (!status) break;
    const letter = status.charAt(0);
    const path = fields[at++];
    const newPath = TWO_PATH_STATUS_LETTERS.includes(letter) ? fields[at++] : path;
    if (!path || !newPath) break;
    changes.push({ path: newPath, kind: KIND_OF_STATUS[letter] ?? 'modified' });
  }
  return changes;
}

/** The statuses git reports as `S<score>`, carrying the new path after the old one. */
const TWO_PATH_STATUS_LETTERS = ['R', 'C'];

const KIND_OF_STATUS: Record<string, ChangeKind> = {
  A: 'added',
  C: 'added',
  D: 'deleted',
  M: 'modified',
  R: 'renamed',
  T: 'modified',
};

/**
 * Both diffs a review reads take these, so they agree on renames whatever the repository's own
 * diff settings say: no external diff or text conversion, no colour, submodules as one line each.
 */
const REVIEW_DIFF_OPTIONS = [
  '--no-ext-diff',
  '--no-textconv',
  '--no-color',
  '--submodule=short',
  '--find-renames',
] as const;

/** Only a path with nothing at it is absent; anything else in the way is a failure to report. */
function isMissingFile(cause: unknown): boolean {
  return cause instanceof Error && 'code' in cause && cause.code === 'ENOENT';
}

/** Leaves the operator's repository as it was; there is nothing to abort when git never started merging. */
async function abortMergeInProgress(repoRoot: string): Promise<void> {
  await openRepo(repoRoot)
    .raw(['merge', '--abort'])
    .catch(() => undefined);
}
