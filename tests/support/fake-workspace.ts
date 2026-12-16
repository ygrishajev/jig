import { faker } from '@faker-js/faker';
import { panic, Result } from 'better-result';
import { diffLines } from 'diff';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import type { ChangedFile } from '../../src/domain/protected-paths.js';
import type { AddedLine } from '../../src/domain/review-evidence.js';
import type { GitFacts, WorkFacts } from '../../src/domain/work-facts.js';
import type { SandboxUnavailable } from '../../src/ports/agent-session.js';
import type { GitCommandFailed } from '../../src/ports/git-failures.js';
import {
  CommitImportRefused,
  CommitRejected,
  MergeFailed,
  type RepoFileReadFailed,
  type ReviewChanges,
  type Workspace,
} from '../../src/ports/workspace.js';
import type { FakeAgentSession } from './fakes.js';

type Files = Record<string, string>;

interface FakeCommit {
  sha: string;
  message: string;
  files: Files;
}

/**
 * A run branch kept in memory, taking its work from the sandbox a fake agent writes to. A commit
 * is the files it holds, so the same files are the same tree, as they are in git.
 */
export class FakeWorkspace implements Workspace {
  mergeAttempts = 0;
  private readonly root = aCommitOf({}, faker.git.commitMessage());
  private readonly commits = [this.root];
  private sandboxHead = this.root;
  private base: Files = this.root.files;
  private readonly rejections: string[] = [];
  private mergeRefusals = 0;
  private readonly reviewDiffFailures: GitCommandFailed[] = [];
  private readonly repoFiles = new Map<string, Result<string, RepoFileReadFailed>>();

  constructor(private readonly sandbox: Pick<FakeAgentSession, 'sandboxPath' | 'sandboxDown'>) {}

  /** The commits the run made, oldest first, as anyone reading its branch sees them. */
  get history() {
    return this.commits.slice(1).map(({ message, files }) => ({ message, files }));
  }

  /** Whether the base branch holds exactly what the run branch does. */
  get merged() {
    return treeOf(this.base) === treeOf(this.tip.files);
  }

  /** The repository's hooks refuse the next commit, printing `output`. */
  rejectNextCommit(output: string) {
    this.rejections.push(output);
  }

  /** The next merge fails, as one does when the base branch is dirty or conflicts. */
  refuseNextMerge() {
    this.mergeRefusals += 1;
  }

  failNextReviewDiff(failure: GitCommandFailed) {
    this.reviewDiffFailures.push(failure);
  }

  writeRepoFile(relativePath: string, contents: string) {
    this.repoFiles.set(relativePath, Result.ok(contents));
  }

  /** The file is there, but every read of it fails until it is written again. */
  makeRepoFileUnreadable(relativePath: string, failure: RepoFileReadFailed) {
    this.repoFiles.set(relativePath, Result.err(failure));
  }

  /** A person merges the run branch, outside jig. */
  mergeByHand() {
    this.base = this.tip.files;
  }

  /** A commit that reaches the run branch on the host without going through the sandbox. */
  commitOnHost() {
    const files = { ...this.tip.files, [`${faker.string.uuid()}.txt`]: faker.lorem.sentence() };
    this.commits.push(aCommitOf(files, faker.git.commitMessage()));
  }

  async saveWork(message: string, { approved }: { approved: string }) {
    const files = await this.sandboxFiles();
    const dirty = treeOf(files) !== treeOf(this.sandboxHead.files);
    const output = dirty ? this.rejections.shift() : undefined;
    if (output !== undefined) {
      return Result.err(new CommitRejected({ message: faker.lorem.sentence(), output }));
    }
    if (!this.commits.some(({ sha }) => sha === approved)) {
      return Result.err(new CommitImportRefused({ message: faker.lorem.sentence() }));
    }
    if (dirty) {
      this.sandboxHead = aCommitOf(files, message);
      this.commits.push(this.sandboxHead);
    }
    return Result.ok();
  }

  async headCommit() {
    return Result.ok(this.tip.sha);
  }

  async forkPoint() {
    return Result.ok(this.root.sha);
  }

  async summariseCommitsSince(since: string) {
    const filesChanged = this.changesSince(since).length;
    return Result.ok({ sha: this.tip.sha, filesChanged, insertions: filesChanged, deletions: 0 });
  }

  async reviewChangesSince(start: string): Promise<Result<ReviewChanges, GitCommandFailed>> {
    const failure = this.reviewDiffFailures.shift();
    if (failure) return Result.err(failure);
    const before = this.filesAt(start);
    const after = this.tip.files;
    return Result.ok({
      end: this.tip.sha,
      changedFiles: this.changesSince(start),
      addedLines: Object.keys(after).flatMap((file) =>
        addedLinesOf(file, before[file] ?? '', after[file]),
      ),
    });
  }

  async collectFacts(): Promise<Result<WorkFacts, SandboxUnavailable>> {
    if (this.sandbox.sandboxDown) return Result.err(this.sandbox.sandboxDown);
    const clean = treeOf(await this.sandboxFiles()) === treeOf(this.sandboxHead.files);
    return Result.ok({
      host: factsOf(this.tip, true),
      sandbox: factsOf(this.sandboxHead, clean),
    });
  }

  async readRepoFile(
    relativePath: string,
  ): Promise<Result<string | undefined, RepoFileReadFailed>> {
    return this.repoFiles.get(relativePath) ?? Result.ok(undefined);
  }

  async mergeRunBranch({ approved }: { approved: string | undefined }) {
    this.mergeAttempts += 1;
    const reviewed = this.commits.find(({ sha }) => sha === approved);
    const refused = this.mergeRefusals > 0;
    this.mergeRefusals = Math.max(0, this.mergeRefusals - 1);
    if (refused || !reviewed || treeOf(reviewed.files) !== treeOf(this.tip.files)) {
      return Result.err(new MergeFailed({ message: faker.lorem.sentence() }));
    }
    this.mergeByHand();
    return Result.ok();
  }

  async isRunBranchMerged() {
    return Result.ok(this.merged);
  }

  private get tip() {
    return this.commits.at(-1) ?? this.root;
  }

  private filesAt(commit: string): Files {
    const files = this.commits.find(({ sha }) => sha === commit)?.files;
    if (!files) panic(`The fake run branch has no commit ${commit}`);
    return files;
  }

  private changesSince(start: string): ChangedFile[] {
    const before = this.filesAt(start);
    const after = this.tip.files;
    const touched = [...new Set([...Object.keys(before), ...Object.keys(after)])];
    return touched
      .filter((file) => before[file] !== after[file])
      .map((file) => ({ path: file, kind: kindOfChange(before[file], after[file]) }));
  }

  private async sandboxFiles(): Promise<Files> {
    const entries = await readdir(this.sandbox.sandboxPath, {
      recursive: true,
      withFileTypes: true,
    });
    const contents = entries
      .filter((entry) => entry.isFile())
      .map(async (entry) => {
        const file = path.join(entry.parentPath, entry.name);
        return [
          path.relative(this.sandbox.sandboxPath, file),
          await readFile(file, 'utf-8'),
        ] as const;
      });
    return Object.fromEntries(await Promise.all(contents));
  }
}

function aCommitOf(files: Files, message: string): FakeCommit {
  return { sha: faker.git.commitSha(), message, files };
}

function addedLinesOf(path: string, before: string, after: string): AddedLine[] {
  const added: AddedLine[] = [];
  let line = 1;
  for (const { added: isAdded, removed, value, count } of diffLines(before, after)) {
    if (removed) continue;
    if (isAdded) {
      const texts = value.split('\n').slice(0, count);
      texts.forEach((text, offset) => added.push({ path, line: line + offset, text }));
    }
    line += count;
  }
  return added;
}

function treeOf(files: Files): string {
  const sorted = Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1));
  return createHash('sha1').update(JSON.stringify(sorted)).digest('hex');
}

function factsOf({ sha, files }: FakeCommit, clean: boolean): GitFacts {
  return { commit: sha, tree: treeOf(files), clean };
}

function kindOfChange(before: string | undefined, after: string | undefined) {
  if (before === undefined) return 'added';
  return after === undefined ? 'deleted' : 'modified';
}
