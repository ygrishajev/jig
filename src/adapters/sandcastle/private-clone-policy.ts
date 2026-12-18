import {
  type BindMountCreateOptions,
  type BindMountSandboxHandle,
  type BindMountSandboxProvider,
  createBindMountSandboxProvider,
} from '@ai-hero/sandcastle';
import { Result } from 'better-result';
import path from 'node:path';
import { type Readable, Transform, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { messageOf } from '../../failures/messages.js';
import { FileNotStaged } from '../../ports/agent-session.js';
import { GitCommandFailed } from '../../ports/git-failures.js';

export interface PrivateCloneSettings {
  imageName: string;
  branch: string;
  baseBranch: string;
  env?: Record<string, string>;
  /** The Codex login, the one thing on the host a sandbox still sees. */
  loginDirectory?: string;
  copyLimitBytes?: number;
}

/** What a private clone observes on the host or asks the host to do. */
export interface PrivateCloneHost {
  docker: DockerCli;
  container: string;
  /** The host user the container runs as; absent on a platform that has none. */
  user?: { uid: number; gid: number };
  homeDirectory: string;
  /** Bundles `refs` into a temporary file, hands its path to `use` and removes it however `use` ends. */
  withBundle(
    repoPath: string,
    refs: string[],
    use: (bundlePath: string) => Promise<void>,
  ): Promise<void>;
  /** The repository's `core.excludesFile`, empty when git names none. */
  configuredExcludesFile(repoPath: string): Promise<string>;
  readFileIfPresent(file: string): string | undefined;
  /** A new owner-only file; it fails with `EEXIST` when the file is already there. */
  createFile(file: string): Writable;
  removeFile(file: string): Promise<void>;
}

/** The docker commands a private clone needs; a spec stands in for them, as docker is not there. */
export interface DockerCli {
  run(args: string[], options?: DockerRunOptions): Promise<DockerRunResult>;
  copyIn(hostPath: string, target: string): Promise<void>;
  stream(args: string[]): { stdout: Readable; finished: Promise<number> };
  remove(container: string): Promise<void>;
  /** Removes the container if jig exits first; the returned function cancels that. */
  removeOnExit(container: string): () => void;
}

export interface DockerRunOptions {
  stdin?: string;
  onLine?: (line: string) => void;
}

export interface DockerRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface PrivateClone {
  provider: BindMountSandboxProvider;
  /** What the provider does when sandcastle asks it for a sandbox. */
  create(options: BindMountCreateOptions): Promise<BindMountSandboxHandle>;
  copyOut(sandboxPath: string, hostPath: string): Promise<Result<void, GitCommandFailed>>;
  /** Copies a host file to the sandbox's staging directory, outside the clone; answers its sandbox path. */
  stage(hostPath: string): Promise<Result<string, FileNotStaged>>;
}

interface CloneStart {
  imageName: string;
  branch: string;
  baseBranch: string;
  loginDirectory?: string;
  hostRepoPath: string;
  env: Record<string, string>;
}

/**
 * A docker sandbox that shares nothing of the repository with the host. Sandcastle offers the
 * worktree and `.git` as mounts and they are ignored: the container gets its own clone of the run
 * and base branches, so nothing it does can reach git state the host later runs git on. Sandcastle
 * keeps its worktree on the host, where its own git commands stay out of the sandbox's reach. See
 * `docs/superpowers/specs/2026-11-04-private-clone-sandbox-design.md`.
 */
export function privateClone(settings: PrivateCloneSettings, host: PrivateCloneHost): PrivateClone {
  const copyLimit = settings.copyLimitBytes ?? COPY_LIMIT_BYTES;
  const create = ({ hostRepoPath, env }: BindMountCreateOptions): Promise<BindMountSandboxHandle> =>
    startWithClone({ ...settings, hostRepoPath, env }, host);
  return {
    provider: createBindMountSandboxProvider({
      name: 'jig-private-clone',
      env: settings.env,
      sandboxHomedir: SANDBOX_HOME,
      create,
    }),
    create,
    copyOut: (sandboxPath, hostPath) => copyBytesOut(host, sandboxPath, hostPath, copyLimit),
    stage: (hostPath) => stageIn(host, hostPath),
  };
}

/** Far more than a run's commits should ever be; stops a sandbox from filling the host's disk. */
const COPY_LIMIT_BYTES = 2 * 1024 ** 3;

async function startWithClone(
  start: CloneStart,
  host: PrivateCloneHost,
): Promise<BindMountSandboxHandle> {
  const { docker, container } = host;
  await mustSucceed(docker.run(containerArguments(start, host)));
  const cancelRemoveOnExit = docker.removeOnExit(container);
  let ready = false;
  try {
    await host.withBundle(start.hostRepoPath, [start.branch, start.baseBranch], (bundle) =>
      docker.copyIn(bundle, `${container}:${INCOMING_BUNDLE}`),
    );
    await mustSucceed(docker.run(inContainer(container, '/', cloneCommand(start))));
    await mustSucceed(
      docker.run(inContainer(container, SANDBOX_WORKSPACE, 'cat > .git/info/exclude', true), {
        stdin: await hostExcludes(start.hostRepoPath, host),
      }),
    );
    ready = true;
  } finally {
    if (!ready) {
      cancelRemoveOnExit();
      await docker.remove(container);
    }
  }
  return {
    worktreePath: SANDBOX_WORKSPACE,
    exec: (command, { onLine, cwd, sudo, stdin } = {}) =>
      docker.run(
        inContainer(
          container,
          cwd ?? SANDBOX_WORKSPACE,
          sudo ? `sudo ${command}` : command,
          stdin !== undefined,
        ),
        { onLine, stdin },
      ),
    copyFileIn: (hostPath, sandboxPath) => docker.copyIn(hostPath, `${container}:${sandboxPath}`),
    copyFileOut: async (sandboxPath, hostPath) => {
      const copied = await copyBytesOut(host, sandboxPath, hostPath, COPY_LIMIT_BYTES);
      if (copied.isErr()) return Promise.reject(copied.error);
    },
    close: async () => {
      cancelRemoveOnExit();
      await docker.remove(container);
    },
  };
}

/** Sandcastle's provider contract reports a failed start by rejecting. */
async function mustSucceed(running: Promise<DockerRunResult>): Promise<void> {
  const { exitCode, stderr } = await running;
  if (exitCode !== 0) {
    return Promise.reject(new Error(`docker failed (exit ${exitCode}): ${stderr.trim()}`));
  }
}

function containerArguments(start: CloneStart, host: PrivateCloneHost): string[] {
  const environment = { ...start.env, ...AGENT_IDENTITY, HOME: SANDBOX_HOME };
  return [
    'run',
    '-d',
    '--name',
    host.container,
    ...(host.user ? ['--user', `${host.user.uid}:${host.user.gid}`] : []),
    ...(start.loginDirectory ? ['-v', `${start.loginDirectory}:${SANDBOX_CODEX_DIRECTORY}:z`] : []),
    ...Object.entries(environment).flatMap(([name, value]) => ['-e', `${name}=${value}`]),
    start.imageName,
  ];
}

/** Set in the container so they override the `user.name` sandcastle copies in from the host. */
const AGENT_IDENTITY = {
  GIT_AUTHOR_NAME: 'jig',
  GIT_AUTHOR_EMAIL: 'jig@users.noreply.invalid',
  GIT_COMMITTER_NAME: 'jig',
  GIT_COMMITTER_EMAIL: 'jig@users.noreply.invalid',
};

const SANDBOX_HOME = '/home/agent';

const SANDBOX_CODEX_DIRECTORY = `${SANDBOX_HOME}/.codex`;

const INCOMING_BUNDLE = '/tmp/in.bundle';

function inContainer(container: string, cwd: string, command: string, keepStdin = false): string[] {
  return ['exec', ...(keepStdin ? ['-i'] : []), '-w', cwd, container, 'sh', '-c', command];
}

/** Drops the remote afterwards: it names a file that is gone, and agents have nowhere to push. */
function cloneCommand({ branch, baseBranch }: { branch: string; baseBranch: string }): string {
  return [
    `git clone -q -b ${shellQuote(branch)} ${INCOMING_BUNDLE} ${SANDBOX_WORKSPACE}`,
    `git -C ${SANDBOX_WORKSPACE} branch -q ${shellQuote(baseBranch)} ${shellQuote(`origin/${baseBranch}`)}`,
    `git -C ${SANDBOX_WORKSPACE} remote remove origin`,
    `rm -f ${INCOMING_BUNDLE}`,
  ].join(' && ');
}

export function shellQuote(argument: string): string {
  return `'${argument.replaceAll("'", `'\\''`)}'`;
}

const SANDBOX_WORKSPACE = `${SANDBOX_HOME}/workspace`;

/** Without these, `git add -A` in the sandbox would commit files the operator's git ignores. */
async function hostExcludes(repoRoot: string, host: PrivateCloneHost): Promise<string> {
  const configured = await host.configuredExcludesFile(repoRoot);
  const files = [
    path.join(repoRoot, '.git', 'info', 'exclude'),
    configured.trim() || path.join(host.homeDirectory, '.config', 'git', 'ignore'),
  ];
  return files
    .map((file) => host.readFileIfPresent(file))
    .filter((contents) => contents !== undefined)
    .join('\n');
}

/**
 * Bytes through `cat`, never `docker cp`: that could bring a symbolic link across, and whatever
 * the sandbox put at this path, the host ends up with a new regular file of its own.
 */
async function copyBytesOut(
  host: PrivateCloneHost,
  sandboxPath: string,
  hostPath: string,
  limit: number,
): Promise<Result<void, GitCommandFailed>> {
  const { docker, container } = host;
  const failed = (reason: string): GitCommandFailed =>
    new GitCommandFailed({
      message: `Could not copy ${sandboxPath} out of the sandbox: ${reason}`,
      command: `docker exec ${container} cat -- ${sandboxPath}`,
      output: reason,
    });
  const { stdout, finished } = docker.stream([
    'exec',
    '-w',
    SANDBOX_WORKSPACE,
    container,
    'cat',
    '--',
    sandboxPath,
  ]);
  const copied = await Result.tryPromise({
    try: () => pipeline(stdout, limitedTo(limit), host.createFile(hostPath)),
    catch: (cause) => failed(messageOf(cause)),
  });
  const exitCode = await finished;
  if (copied.isOk() && exitCode === 0) return Result.ok();
  if (!isAlreadyThere(copied)) await host.removeFile(hostPath);
  return Result.err(copied.isErr() ? copied.error : failed(`cat exited with ${exitCode}`));
}

function limitedTo(limit: number): Transform {
  let seen = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      seen += chunk.length;
      if (seen > limit) done(new Error(`it is larger than ${limit} bytes`));
      else done(null, chunk);
    },
  });
}

function isAlreadyThere(copied: Result<void, GitCommandFailed>): boolean {
  return copied.isErr() && copied.error.output.includes('EEXIST');
}

/** The same `docker cp` sandcastle's provider handle uses to copy a file in. */
async function stageIn(
  host: PrivateCloneHost,
  hostPath: string,
): Promise<Result<string, FileNotStaged>> {
  const { docker, container } = host;
  const sandboxPath = `${SANDBOX_STAGING}/${path.basename(hostPath)}`;
  const failed = (reason: string): FileNotStaged =>
    new FileNotStaged({ message: `Could not copy ${hostPath} into the sandbox: ${reason}` });
  const made = await Result.tryPromise({
    try: () => docker.run(inContainer(container, '/', `mkdir -p ${shellQuote(SANDBOX_STAGING)}`)),
    catch: (cause) => failed(messageOf(cause)),
  });
  if (made.isErr()) return Result.err(made.error);
  if (made.value.exitCode !== 0) return Result.err(failed(made.value.stderr.trim()));
  const copied = await Result.tryPromise({
    try: () => docker.copyIn(hostPath, `${container}:${sandboxPath}`),
    catch: (cause) => failed(messageOf(cause)),
  });
  return copied.map(() => sandboxPath);
}

/** Beside the clone rather than in it, so a staged file never shows up in `git status`. */
const SANDBOX_STAGING = `${SANDBOX_HOME}/jig-staged`;
