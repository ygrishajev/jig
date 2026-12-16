import {
  type AgentProvider,
  type AgentStreamEvent,
  createSandbox,
  type CreateSandboxOptions,
  type Sandbox,
} from '@ai-hero/sandcastle';
import { Result } from 'better-result';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Logger } from 'pino';
import { z, type ZodType } from 'zod';

import type { ConfigInvalid } from '../../config/errors.js';
import type { AgentCallEnding } from '../../domain/agent-call.js';
import type { RunId } from '../../domain/run-id.js';
import { runBranchFor } from '../../domain/run-state.js';
import { messageOf } from '../../failures/messages.js';
import {
  AgentOutputInvalid,
  type AgentRole,
  AgentRunFailed,
  type AgentRunInput,
  type AgentSession,
  type ExecResult,
  type SandboxCredentialsInvalid,
  SandboxPreparationInvalid,
  SandboxUnavailable,
  SetupCommandFailed,
} from '../../ports/agent-session.js';
import type { GitCommandFailed } from '../../ports/git-failures.js';
import type { LocalPreparationFailed } from '../../ports/local-state.js';
import type { CurrentTraceContext, EventSink } from '../../ports/observability.js';
import type { SessionCloseFailure } from '../../ports/run-session.js';
import type { SandboxGit } from '../../ports/sandbox-git.js';
import { refuseSymlinks } from '../find-symlink.js';
import { AgentCallInProgress, type AgentCallRecording } from './agent-call-recording.js';
import { type AgentLauncher, runsCodex } from './agents.js';
import { type CodexAuthCache, openCodexAuthCache } from './codex-auth.js';
import { hookManagerOf } from './git-hooks.js';
import { privateCloneDocker } from './private-clone-docker.js';
import type { PrivateClone } from './private-clone-policy.js';
import { shellQuote } from './private-clone-policy.js';
import { SandboxSecrets } from './sandbox-secrets.js';
import { extractOutput, OUTPUT_TAG, outputInstruction } from './structured-output.js';
import { SessionUsageAccountant, type UsageSink } from './usage-accounting.js';

/**
 * Why a sandbox did not open. The configuration, credential, preparation and local file failures
 * are the operator's to fix; the others may pass.
 */
export type SessionOpenFailure =
  | ConfigInvalid
  | SandboxCredentialsInvalid
  | SandboxPreparationInvalid
  | LocalPreparationFailed
  | SandboxUnavailable
  | SetupCommandFailed;

export type SandboxFactory = (options: CreateSandboxOptions) => Promise<Sandbox>;

export interface SandcastleSessionOptions {
  repoRoot: string;
  runId: RunId;
  baseBranch: string;
  imageName: string;
  credentials: Record<string, string>;
  /** The telemetry switches and endpoints jig passes beside the credentials. */
  telemetryEnvironment: Record<string, string>;
  /** What `.sandcastle/.env` adds to the sandbox, so its values are hidden in output too. */
  sandcastleEnvironment: Record<string, string>;
  codexAuthDirectory?: string;
  agents: Record<AgentRole, AgentLauncher>;
  /** Runs once inside the sandbox before any agent, e.g. `npm ci`. */
  setupCommand?: string;
  setupTimeoutSeconds: number;
  idleTimeoutSeconds: number;
  agentLogFile: string;
  events: EventSink;
  /** Which step an agent call runs in, asked when the call starts; absent when telemetry is off. */
  traceContext?: CurrentTraceContext;
  logger: Logger;
  /** Where each finished agent call is recorded; a sandbox outside a run records none. */
  callRecording?: AgentCallRecording;
}

/** A call the sandbox did not finish, classified before its cause becomes an `AgentRunFailed`. */
interface InvocationFailure {
  ending: Exclude<AgentCallEnding, 'completed'>;
  failure: AgentRunFailed;
}

/** One prompt to a role's agent; `continues` resumes its last conversation in this sandbox. */
interface AgentInvocation {
  role: AgentRole;
  prompt: string;
  continues: boolean;
}

/** A command that prepares the sandbox before any agent runs, named the way a failure reports it. */
interface SetupStep {
  name: string;
  command: string;
}

/** A command's streams once every credential in them is hidden. */
interface CommandOutput {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/**
 * One sandcastle sandbox for the whole run: every agent call and command runs in the same warm
 * container, over a private clone; sandcastle keeps a worktree of the run branch on the host.
 */
export class SandcastleSession implements AgentSession, SandboxGit {
  private readonly usage = new SessionUsageAccountant();

  private constructor(
    private readonly sandbox: Sandbox,
    private readonly options: SandcastleSessionOptions,
    private readonly clone: PrivateClone,
    private readonly secrets: SandboxSecrets,
    private readonly codexAuth?: CodexAuthCache,
  ) {}

  /**
   * The repository path is resolved first: git records a worktree's real path, so a repository
   * opened through a symlink would leave git unusable inside the container.
   */
  static async open(
    options: SandcastleSessionOptions,
    start: SandboxFactory = createSandbox,
  ): Promise<Result<SandcastleSession, SessionOpenFailure>> {
    const repoRoot = await Result.tryPromise({
      try: () => realpath(options.repoRoot),
      catch: (cause) =>
        new SandboxPreparationInvalid({
          message: `Cannot resolve the repository path ${options.repoRoot}: ${messageOf(cause)}`,
        }),
    });
    if (repoRoot.isErr()) return Result.err(repoRoot.error);
    const ignored = await ignoreSandcastleDirectory(repoRoot.value);
    if (ignored.isErr()) return Result.err(ignored.error);
    const codexAuth = await openCodexAuth(options);
    if (codexAuth.isErr()) return Result.err(codexAuth.error);
    const cache = codexAuth.value;
    const secrets = new SandboxSecrets(options, cache);
    const clone = privateCloneDocker({
      imageName: options.imageName,
      branch: runBranchFor(options.runId),
      baseBranch: options.baseBranch,
      env: { ...options.telemetryEnvironment, ...options.credentials },
      loginDirectory: cache?.directory,
    });
    const sandbox = await Result.tryPromise({
      try: () =>
        start({
          branch: runBranchFor(options.runId),
          baseBranch: options.baseBranch,
          cwd: repoRoot.value,
          sandbox: clone.provider,
        }),
      catch: sandboxStartFailure,
    });
    if (sandbox.isErr()) {
      await releaseAfterFailedOpen(cache, options.logger);
      return Result.err(sandbox.error);
    }
    const ready = await runSetupSteps(
      sandbox.value,
      setupSteps(repoRoot.value, options.setupCommand),
      secrets,
      options,
    );
    if (ready.isErr()) {
      await releaseAfterFailedOpen(cache, options.logger);
      return Result.err(ready.error);
    }
    return Result.ok(new SandcastleSession(sandbox.value, options, clone, secrets, cache));
  }

  get worktreePath(): string {
    return this.sandbox.worktreePath;
  }

  async run({ role, prompt }: AgentRunInput): Promise<Result<void, AgentRunFailed>> {
    const reply = await this.invoke({ role, prompt, continues: false });
    return reply.map(() => undefined);
  }

  private async invoke({
    role,
    prompt,
    continues,
  }: AgentInvocation): Promise<Result<string, AgentRunFailed>> {
    const agent = this.agentFor(role);
    const call = new AgentCallInProgress(role, this.options.callRecording);
    const reply = await this.usage.account(
      { agent, continues },
      this.usageSinkFor(role, call),
      (readLine) =>
        this.reply(role, continues ? continuing(agent) : agent, prompt, (event) =>
          this.publishAgentEvent(role, event, readLine),
        ),
    );
    call.ended(reply.isOk() ? 'completed' : reply.error.ending);
    return reply.mapError(({ failure }) => failure);
  }

  private agentFor(role: AgentRole): AgentProvider {
    return this.options.agents[role].launch(this.options.traceContext?.currentTraceparent());
  }

  /** Each accepted measurement goes to the call's record and out as a run event, once. */
  private usageSinkFor(role: AgentRole, call: AgentCallInProgress): UsageSink {
    const { runId, events } = this.options;
    return {
      reported: (usage) => {
        call.reported(usage);
        events.publish({ type: 'agentUsage', runId, role, ...usage });
      },
      tokensIncomplete: () => call.tokensIncomplete(),
    };
  }

  private reply(
    role: AgentRole,
    agent: AgentProvider,
    prompt: string,
    onAgentStreamEvent: (event: AgentStreamEvent) => void,
  ): Promise<Result<string, InvocationFailure>> {
    return Result.tryPromise({
      try: async () => {
        const result = await this.sandbox.run({
          agent,
          prompt,
          idleTimeoutSeconds: this.options.idleTimeoutSeconds,
          logging: { type: 'file', path: this.options.agentLogFile, onAgentStreamEvent },
        });
        return result.stdout;
      },
      catch: (error): InvocationFailure => ({
        ending: sandcastleFailureTag(error) === IDLE_TIMEOUT_TAG ? 'idleTimeout' : 'failed',
        failure: new AgentRunFailed({
          message: `The ${role} agent failed: ${messageOf(error)}`,
        }),
      }),
    });
  }

  private publishAgentEvent(
    role: AgentRole,
    event: AgentStreamEvent,
    readLine: (line: string) => void,
  ): void {
    const { runId, events } = this.options;
    if (event.type === 'text')
      events.publish({ type: 'agentMessage', runId, role, text: event.message });
    if (event.type === 'raw') readLine(event.line);
    if (event.type === 'toolCall') {
      events.publish({
        type: 'agentToolCall',
        runId,
        role,
        tool: event.name,
        args: event.formattedArgs,
      });
    }
  }

  async runForOutput<T>({
    role,
    prompt,
    schema,
  }: AgentRunInput & { schema: ZodType<T> }): Promise<
    Result<T, AgentRunFailed | AgentOutputInvalid>
  > {
    const reply = await this.invoke({
      role,
      prompt: `${prompt}\n\n${outputInstruction()}`,
      continues: false,
    });
    if (reply.isErr()) return Result.err(reply.error);
    return this.parseWithCorrections(role, reply.value, schema);
  }

  private async parseWithCorrections<T>(
    role: AgentRole,
    firstReply: string,
    schema: ZodType<T>,
  ): Promise<Result<T, AgentRunFailed | AgentOutputInvalid>> {
    let reply = firstReply;
    for (let correction = 0; ; correction++) {
      const parsed = extractOutput(reply, schema);
      if (parsed.isOk() || correction >= OUTPUT_CORRECTIONS) return parsed;
      const corrected = await this.invoke({
        role,
        prompt: correctionPrompt(parsed.error.message),
        continues: true,
      });
      if (corrected.isErr()) return Result.err(corrected.error);
      reply = corrected.value;
    }
  }

  async exec(command: string): Promise<Result<ExecResult, SandboxUnavailable>> {
    const result = await execInSandbox(this.sandbox, command, this.secrets);
    return result.map(({ exitCode, stdout, stderr }) => ({
      exitCode,
      output: `${stdout}${stderr}`,
    }));
  }

  async execGit(args: string[]): Promise<Result<ExecResult, SandboxUnavailable>> {
    const result = await execInSandbox(
      this.sandbox,
      ['git', ...args].map(shellQuote).join(' '),
      this.secrets,
    );
    return result.map(({ exitCode, stdout, stderr }) => ({
      exitCode,
      output: exitCode === 0 ? stdout : `${stdout}${stderr}`,
    }));
  }

  copyOut(sandboxPath: string, hostPath: string): Promise<Result<void, GitCommandFailed>> {
    return this.clone.copyOut(sandboxPath, hostPath);
  }

  async close(): Promise<Result<void, SessionCloseFailure>> {
    const stopped = await stopSandbox(this.sandbox);
    const released = (await this.codexAuth?.close()) ?? Result.ok();
    if (stopped.isOk()) return released;
    if (released.isErr()) {
      this.options.logger.warn(
        { err: released.error },
        'cleanup failed after the sandbox did not stop',
      );
    }
    return stopped;
  }
}

/** Also replaces a catch-all `*`, which would hide the Dockerfile from the repository. */
export async function ignoreSandcastleDirectory(
  repoRoot: string,
): Promise<Result<void, SandboxPreparationInvalid | LocalPreparationFailed>> {
  const directory = path.join(repoRoot, '.sandcastle');
  const gitignore = path.join(directory, '.gitignore');
  const refused = refuseSymlinks([directory, gitignore]);
  if (refused.isErr()) return refused;
  return Result.tryPromise({
    try: async () => {
      if (existsSync(gitignore) && !ignoresEverything(await readFile(gitignore, 'utf-8'))) return;
      await mkdir(directory, { recursive: true });
      await writeFile(gitignore, SANDCASTLE_GITIGNORE);
    },
    catch: (cause) =>
      new SandboxPreparationInvalid({
        message: `Could not write ${gitignore}: ${messageOf(cause)}`,
      }),
  });
}

function ignoresEverything(gitignore: string): boolean {
  return gitignore.split('\n').some((line) => line.trim() === '*');
}

/**
 * What sandcastle writes under `.sandcastle/` is scratch; the Dockerfile there is the
 * repository's own and gets committed. Untracked scratch would block the final merge.
 */
const SANDCASTLE_GITIGNORE = 'worktrees/\nlogs/\n.env\n';

async function openCodexAuth(
  options: SandcastleSessionOptions,
): Promise<Result<CodexAuthCache | undefined, SandboxCredentialsInvalid>> {
  return options.codexAuthDirectory
    ? openCodexAuthCache(options.codexAuthDirectory)
    : Result.ok(undefined);
}

/**
 * Sandcastle's own `onSandboxReady` hooks ignore a command's exit code and timeout in
 * `createSandbox`, so the setup command is run here, where both are checked.
 */
function sandboxStartFailure(error: unknown): SandboxPreparationInvalid | SandboxUnavailable {
  const message = `Could not start the sandbox: ${messageOf(error)}`;
  const tag = sandcastleFailureTag(error);
  return tag && CONFIGURATION_FAILURES.has(tag)
    ? new SandboxPreparationInvalid({ message: message })
    : new SandboxUnavailable({ message: message });
}

function sandcastleFailureTag(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  const cause = sandcastleFailureSchema.safeParse(Reflect.get(error, FIBER_FAILURE_CAUSE));
  return cause.success ? cause.data.error._tag : undefined;
}

const sandcastleFailureSchema = z.object({
  _tag: z.literal('Fail'),
  error: z.object({ _tag: z.string() }),
});

/**
 * Sandcastle runs on Effect, whose `runPromise` rejects with a FiberFailure carrying the cause
 * under this symbol; a plain failure's cause names sandcastle's tagged error.
 */
const FIBER_FAILURE_CAUSE = Symbol.for('effect/Runtime/FiberFailure/Cause');

/**
 * The sandcastle failures a retry cannot fix. Sandcastle reports a Docker daemon that is down, an
 * image it cannot use and a git worktree it could not create all as `WorktreeError`, so only a
 * repository path it cannot use is told apart; the rest is retried a bounded number of times.
 */
const CONFIGURATION_FAILURES = new Set(['CwdError']);

/** The open already failed, so a failure to release the login is logged and the open's failure kept. */
async function releaseAfterFailedOpen(
  cache: CodexAuthCache | undefined,
  logger: Logger,
): Promise<void> {
  const released = await cache?.close();
  if (released?.isErr())
    logger.warn({ err: released.error }, 'cleanup failed after the open failed');
}

async function runSetupSteps(
  sandbox: Sandbox,
  steps: SetupStep[],
  secrets: SandboxSecrets,
  options: SandcastleSessionOptions,
): Promise<Result<void, SandboxUnavailable | SetupCommandFailed>> {
  for (const step of steps) {
    const ran = await runSetupStep(sandbox, step, secrets, options);
    if (ran.isErr()) return ran;
  }
  return Result.ok();
}

async function runSetupStep(
  sandbox: Sandbox,
  step: SetupStep,
  secrets: SandboxSecrets,
  { setupTimeoutSeconds, logger }: SandcastleSessionOptions,
): Promise<Result<void, SandboxUnavailable | SetupCommandFailed>> {
  const failure = await setupFailure(sandbox, step, secrets, setupTimeoutSeconds);
  if (!failure) return Result.ok();
  const stopped = await stopSandbox(sandbox);
  if (stopped.isErr()) logger.warn({ err: stopped.error }, 'cleanup failed after the setup failed');
  return Result.err(failure);
}

async function setupFailure(
  sandbox: Sandbox,
  { name, command }: SetupStep,
  secrets: SandboxSecrets,
  timeoutSeconds: number,
): Promise<SandboxUnavailable | SetupCommandFailed | undefined> {
  const timer = new AbortController();
  const ran = await Promise.race([
    execInSandbox(sandbox, command, secrets, name),
    delay(timeoutSeconds * 1000, undefined, { signal: timer.signal }),
  ]).finally(() => timer.abort());
  if (!ran) {
    return new SetupCommandFailed({
      message: `${name} did not finish within ${timeoutSeconds}s`,
      output: '',
    });
  }
  if (ran.isErr()) return ran.error;
  const finished = ran.value;
  if (finished.exitCode === 0) return undefined;
  const output = `${finished.stdout}${finished.stderr}`.slice(-SETUP_OUTPUT_TAIL);
  return new SetupCommandFailed({
    message: `${name} exited with ${finished.exitCode}:\n${output}`,
    output,
  });
}

/**
 * A container that died under a command is Docker's trouble, not the command's answer. Its output,
 * and a failure that quotes it, leave only once the credentials in them are hidden; when the
 * sandbox's Codex login cannot be read to hide it, the output is withheld.
 */
async function execInSandbox(
  sandbox: Sandbox,
  command: string,
  secrets: SandboxSecrets,
  name = 'a command in the sandbox',
): Promise<Result<CommandOutput, SandboxUnavailable>> {
  const ran = await Result.tryPromise({
    try: () => sandbox.exec(command),
    catch: (cause) =>
      new SandboxUnavailable({ message: `Could not run ${name}: ${messageOf(cause)}` }),
  });
  const hider = await secrets.hider();
  if (hider.isErr()) {
    return Result.err(
      new SandboxUnavailable({
        message: `The output of ${name} is withheld: ${hider.error.message}`,
      }),
    );
  }
  const hide = hider.value;
  return ran
    .map(({ exitCode, stdout, stderr }) => ({
      exitCode,
      stdout: hide(stdout),
      stderr: hide(stderr),
    }))
    .mapError((failure) => new SandboxUnavailable({ message: hide(failure.message) }));
}

/** How much of a failed setup command's output is kept; the end is where the error is. */
const SETUP_OUTPUT_TAIL = 3000;

function stopSandbox(sandbox: Sandbox): Promise<Result<void, SandboxUnavailable>> {
  return Result.tryPromise({
    try: async () => {
      await sandbox.close();
    },
    catch: (cause) =>
      new SandboxUnavailable({ message: `Could not stop the sandbox: ${messageOf(cause)}` }),
  });
}

/**
 * The setup command, then the repository's git hooks, so commits made in the sandbox meet the
 * same checks as the operator's. Without a setup command nothing installed the hook manager.
 */
function setupSteps(repoRoot: string, setupCommand: string | undefined): SetupStep[] {
  if (!setupCommand) return [];
  const steps = [{ name: `setupCommand "${setupCommand}"`, command: setupCommand }];
  const hooks = hookManagerOf(repoRoot);
  if (!hooks) return steps;
  return [
    ...steps,
    {
      name: `installing ${hooks.name}'s git hooks ("${hooks.installCommand}")`,
      command: hooks.installCommand,
    },
  ];
}

/** The same agent, resuming its last conversation in this sandbox instead of starting a new one. */
function continuing(agent: AgentProvider): AgentProvider {
  return {
    ...agent,
    buildPrintCommand: (options) => {
      const built = agent.buildPrintCommand(options);
      if (runsCodex(agent)) {
        return {
          ...built,
          command: `${built.command.replace(/^codex exec\b/, 'codex exec resume --last')} -`,
        };
      }
      return { ...built, command: `${built.command} --continue` };
    },
  };
}

/** Sandcastle's failure for an agent that printed nothing for `idleTimeoutSeconds`. */
const IDLE_TIMEOUT_TAG = 'AgentIdleTimeoutError';

/** How many times an agent is asked, in its own session, to correct output that did not parse. */
const OUTPUT_CORRECTIONS = 1;

function correctionPrompt(problem: string): string {
  return [
    `Your result could not be used: ${problem}`,
    `Reply again with only the corrected result inside <${OUTPUT_TAG}></${OUTPUT_TAG}> tags.`,
  ].join('\n');
}
