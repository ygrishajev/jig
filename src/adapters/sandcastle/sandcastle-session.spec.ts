import type {
  AgentProvider,
  AgentStreamEvent,
  Sandbox,
  SandboxRunOptions,
} from '@ai-hero/sandcastle';
import { faker } from '@faker-js/faker';
import { panic } from 'better-result';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { z } from 'zod';

import { runId } from '../../../tests/support/builders.js';
import { RecordingEventSink, SteppingClock } from '../../../tests/support/fakes.js';
import { tempDirectory } from '../../../tests/support/temp-directory.js';
import { unwrap } from '../../../tests/support/unwrap.js';
import type { AgentChoice } from '../../config/agent-policy.js';
import { AGENT_NAMES } from '../../domain/agent-name.js';
import { byRole } from '../../domain/agent-role.js';
import {
  AgentOutputInvalid,
  type AgentRole,
  AgentRunFailed,
  SandboxPreparationInvalid,
  SandboxUnavailable,
  SetupCommandFailed,
} from '../../ports/agent-session.js';
import { LocalPreparationFailed } from '../../ports/local-state.js';
import type { CurrentTraceContext } from '../../ports/observability.js';
import { InMemoryPendingAgentCalls } from '../run-store/in-memory-pending-agent-calls.js';
import { type AgentLauncher, agentLauncher } from './agents.js';
import { openCodexAuthCache } from './codex-auth.js';
import { type SandboxFactory, SandcastleSession } from './sandcastle-session.js';
import { OUTPUT_TAG } from './structured-output.js';

describe('SandcastleSession', () => {
  it('uses Codex resume syntax when correcting invalid output', async () => {
    const answer = { summary: faker.lorem.sentence() };
    const { open, runs, agents } = await setup({
      replies: [{ stdout: faker.lorem.sentence() }, { stdout: tagged(answer) }],
    });
    agents.planner = unwrap(agentLauncher('codex', faker.word.noun()));
    expect(unwrap(await (await open()).runForOutput(outputCall()))).toEqual(answer);
    const prompt = faker.lorem.sentence();
    const command = runs[1].agent.buildPrintCommand({ ...printOptions(), prompt });
    expect(command.command).toContain('codex exec resume --last');
    expect(command.command).not.toContain('--continue');
    expect(command.stdin).toBe(prompt);
  });

  it('returns the result the agent tagged in its reply', async () => {
    const answer = { summary: faker.lorem.sentence() };
    const { open } = await setup({ replies: [{ stdout: tagged(answer) }] });

    expect(unwrap(await (await open()).runForOutput(outputCall()))).toEqual(answer);
  });

  it('asks the same agent, in its own conversation, to correct a reply that did not parse', async () => {
    const answer = { summary: faker.lorem.sentence() };
    const { open, runs, printCommand } = await setup({
      replies: [{ stdout: faker.lorem.paragraph() }, { stdout: tagged(answer) }],
    });

    const result = await (await open()).runForOutput(outputCall());

    expect(unwrap(result)).toEqual(answer);
    expect(runs).toHaveLength(2);
    expect(runs[0].agent.buildPrintCommand(printOptions()).command).toBe(printCommand);
    expect(runs[1].agent.buildPrintCommand(printOptions()).command).toBe(
      `${printCommand} --continue`,
    );
    expect(runs[1].prompt).toContain(OUTPUT_TAG);
  });

  it('asks once for a correction, then reports output it cannot parse', async () => {
    const { open, runs, calls } = await setup({
      replies: [{ stdout: tagged({ wrong: 1 }) }, { stdout: tagged({ wrong: 2 }) }],
    });

    const result = await (await open()).runForOutput(outputCall());

    expect(result.isErr() && result.error).toBeInstanceOf(AgentOutputInvalid);
    expect(runs).toHaveLength(2);
    expect(calls.snapshot().map((call) => call.ending)).toEqual(['completed', 'completed']);
  });

  it('reports a correction the sandbox could not run as a failed agent run', async () => {
    const { open, runs, calls } = await setup({
      replies: [{ stdout: faker.lorem.paragraph() }, { fail: new Error(faker.lorem.sentence()) }],
    });

    const result = await (await open()).runForOutput(outputCall());

    expect(result.isErr() && result.error).toBeInstanceOf(AgentRunFailed);
    expect(runs).toHaveLength(2);
    expect(calls.snapshot().map((call) => call.ending)).toEqual(['completed', 'failed']);
  });

  it("publishes a correction's agent messages as run events for its role", async () => {
    const first = faker.lorem.sentence();
    const corrected = faker.lorem.sentence();
    const call = outputCall();
    const { open, events, id } = await setup({
      replies: [
        { stdout: faker.lorem.paragraph(), events: [aTextEvent(first)] },
        { stdout: tagged({ summary: faker.lorem.sentence() }), events: [aTextEvent(corrected)] },
      ],
    });

    await (await open()).runForOutput(call);

    expect(events.ofType('agentMessage')).toEqual([
      { type: 'agentMessage', runId: id, role: call.role, text: first },
      { type: 'agentMessage', runId: id, role: call.role, text: corrected },
    ]);
  });

  it('reports an agent the sandbox could not run as a failed agent run', async () => {
    const { open } = await setup({ replies: [{ fail: new Error(faker.lorem.sentence()) }] });

    const result = await (
      await open()
    ).run({
      role: 'implementer',
      prompt: faker.lorem.paragraph(),
    });

    expect(result.isErr() && result.error).toBeInstanceOf(AgentRunFailed);
  });

  it("runs each role's own agent with the prompt it was given", async () => {
    const prompt = faker.lorem.paragraph();
    const { open, runs, agents } = await setup({ replies: [{ stdout: '' }] });

    await (await open()).run({ role: 'reviewer', prompt });

    expect(runs[0]).toMatchObject({ agent: agents.reviewer.launch(undefined), prompt });
  });

  it('launches each call in the step running when it starts, and outside any once none is', async () => {
    const first = faker.string.uuid();
    const second = faker.string.uuid();
    const { open, runs, launchedIn } = await setup({
      replies: [{ stdout: '' }, { stdout: '' }, { stdout: '' }],
      traceparents: [first, second, undefined],
    });
    const session = await open();

    for (let call = 0; call < 3; call++) {
      await session.run({ role: 'implementer', prompt: faker.lorem.paragraph() });
    }

    expect(runs.map(({ agent }) => launchedIn(agent))).toEqual([first, second, undefined]);
  });

  it('asks again for the step when it corrects structured output, continuing the same agent', async () => {
    const asked = faker.string.uuid();
    const corrected = faker.string.uuid();
    const { open, runs, launchedIn, printCommand } = await setup({
      replies: [{ stdout: faker.lorem.paragraph() }, { stdout: tagged(outputAnswer()) }],
      traceparents: [asked, corrected],
    });

    await (await open()).runForOutput(outputCall());

    expect(runs.map(({ agent }) => launchedIn(agent))).toEqual([asked, corrected]);
    expect(runs[1].agent.buildPrintCommand(printOptions()).command).toBe(
      `${printCommand} --continue`,
    );
  });

  it('launches outside any step once the step that corrected output has closed', async () => {
    const { open, runs, launchedIn } = await setup({
      replies: [{ stdout: faker.lorem.paragraph() }, { stdout: tagged(outputAnswer()) }],
      traceparents: [faker.string.uuid(), undefined],
    });

    await (await open()).runForOutput(outputCall());

    expect(launchedIn(runs[1].agent)).toBeUndefined();
  });

  it("publishes the agent's messages, tool calls and usage as run events for its role", async () => {
    const text = faker.lorem.sentence();
    const tool = faker.word.verb();
    const args = faker.lorem.words();
    const costUsd = faker.number.float({ min: 0.01, max: 1, fractionDigits: 4 });
    const input = faker.number.int({ min: 1, max: 10_000 });
    const { open, events, id } = await setup({
      replies: [
        {
          stdout: '',
          events: [
            aTextEvent(text),
            {
              type: 'toolCall',
              name: tool,
              formattedArgs: args,
              iteration: 1,
              timestamp: new Date(),
            },
            { type: 'raw', line: faker.lorem.sentence(), iteration: 1, timestamp: new Date() },
            {
              type: 'raw',
              line: JSON.stringify({
                type: 'result',
                total_cost_usd: costUsd,
                usage: { input_tokens: input },
              }),
              iteration: 1,
              timestamp: new Date(),
            },
          ],
        },
      ],
    });

    await (await open()).run({ role: 'implementer', prompt: faker.lorem.paragraph() });

    expect(events.events).toEqual([
      { type: 'agentMessage', runId: id, role: 'implementer', text },
      { type: 'agentToolCall', runId: id, role: 'implementer', tool, args },
      {
        type: 'agentUsage',
        runId: id,
        role: 'implementer',
        costUsd,
        tokens: { input },
      },
    ]);
  });

  it("records a finished call with its role's configured agent and model, its timing and summed usage", async () => {
    const reported = [
      usageLine({ cost: 0, input: count() }),
      usageLine({ cost: 0.5, input: count() }),
    ];
    const { open, calls, choices, clockStepMs } = await setup({
      replies: [{ stdout: faker.lorem.sentence(), events: reported.map(({ event }) => event) }],
    });

    await (await open()).run({ role: 'reviewer', prompt: faker.lorem.paragraph() });

    expect(calls.snapshot()).toStrictEqual([
      {
        id: expect.any(String),
        role: 'reviewer',
        agent: choices.reviewer.provider,
        model: choices.reviewer.model,
        startedAt: new Date(clockStepMs).toISOString(),
        durationMs: clockStepMs,
        ending: 'completed',
        usage: {
          costUsd: 0.5,
          tokens: { input: reported[0].input + reported[1].input },
        },
      },
    ]);
  });

  it('records a call whose agent reported no usage without any', async () => {
    const { open, calls } = await setup({ replies: [{ stdout: '' }] });

    await (await open()).run({ role: 'implementer', prompt: faker.lorem.paragraph() });

    expect(calls.snapshot()).toHaveLength(1);
    expect(calls.snapshot()[0]).not.toHaveProperty('usage');
  });

  it('records the first reply and its correction as two calls, each with its own id', async () => {
    const { open, calls } = await setup({
      replies: [
        { stdout: faker.lorem.paragraph() },
        { stdout: tagged({ summary: faker.lorem.word() }) },
      ],
    });

    await (await open()).runForOutput(outputCall());

    const recorded = calls.snapshot();
    expect(recorded.map((call) => call.ending)).toEqual(['completed', 'completed']);
    expect(new Set(recorded.map((call) => call.id)).size).toBe(2);
  });

  it('records an agent that went quiet as an idle timeout, with the usage it reported first', async () => {
    const { event, input } = usageLine({ cost: 0.1, input: count() });
    const { open, calls } = await setup({
      replies: [{ fail: sandcastleFailure('AgentIdleTimeoutError'), events: [event] }],
    });

    const result = await (await open()).run({ role: 'planner', prompt: faker.lorem.paragraph() });

    expect(result.isErr() && result.error).toBeInstanceOf(AgentRunFailed);
    expect(calls.snapshot()).toMatchObject([
      { ending: 'idleTimeout', usage: { costUsd: 0.1, tokens: { input } } },
    ]);
  });

  it('records a call the sandbox could not finish for another reason as failed', async () => {
    const { open, calls } = await setup({
      replies: [{ fail: sandcastleFailure('AgentError') }],
    });

    await (await open()).run({ role: 'planner', prompt: faker.lorem.paragraph() });

    expect(calls.snapshot().map((call) => call.ending)).toEqual(['failed']);
  });

  it('records no call for a sandbox outside a run', async () => {
    const { open, calls } = await setup({ replies: [{ stdout: '' }], outsideARun: true });

    await (await open()).run({ role: 'planner', prompt: faker.lorem.paragraph() });

    expect(calls.snapshot()).toEqual([]);
  });

  it("returns a command's exit code with its stdout and stderr together", async () => {
    const stdout = faker.lorem.sentence();
    const stderr = faker.lorem.sentence();
    const exitCode = faker.number.int({ min: 0, max: 255 });
    const { open } = await setup({ exitCode, stdout: `  ${stdout}`, stderr: `${stderr}\n` });

    expect(unwrap(await (await open()).exec(faker.lorem.word()))).toEqual({
      exitCode,
      output: `${stdout}${stderr}`,
    });
  });

  it('reports a command the sandbox could not run as an unavailable sandbox', async () => {
    const { open } = await setup({ execFails: new Error(faker.lorem.sentence()) });

    const result = await (await open()).exec(faker.lorem.word());

    expect(result.isErr() && result.error).toBeInstanceOf(SandboxUnavailable);
  });

  it('reports a sandbox that will not stop, and still lets go of the Codex login', async () => {
    const { open, codexLoginIsFree } = await setup({
      closeFails: new Error(faker.lorem.sentence()),
      withCodexLogin: true,
    });

    const closed = await (await open()).close();

    expect(closed.isErr() && closed.error).toBeInstanceOf(SandboxUnavailable);
    expect(await codexLoginIsFree()).toBe(true);
  });

  it('starts no sandbox when the sandcastle gitignore links out of the repository', async () => {
    const start = vi.fn<SandboxFactory>();
    const { failure, repoRoot } = await setup({ start });
    const outside = path.join(await tempDirectory(), faker.string.uuid());
    const original = `${faker.lorem.word()}\n*\n`;
    await writeFile(outside, original);
    await mkdir(path.join(repoRoot, '.sandcastle'));
    await symlink(outside, path.join(repoRoot, '.sandcastle', '.gitignore'));

    expect(await failure()).toBeInstanceOf(LocalPreparationFailed);
    expect(start).not.toHaveBeenCalled();
    expect(await readFile(outside, 'utf-8')).toBe(original);
  });

  it('treats a repository path sandcastle cannot use as a configuration problem', async () => {
    const { failure } = await setup({ start: rejectingWith(sandcastleFailure('CwdError')) });

    expect(await failure()).toBeInstanceOf(SandboxPreparationInvalid);
  });

  it.each(['WorktreeError', 'ContainerStartTimeoutError', 'DockerError', 'ExecError'])(
    'treats %s while starting as a sandbox that may well start on the next try',
    async (tag) => {
      const { failure } = await setup({ start: rejectingWith(sandcastleFailure(tag)) });

      const error = await failure();

      expect(error).toBeInstanceOf(SandboxUnavailable);
    },
  );

  it("treats a failure that is not one of sandcastle's own as one worth retrying", async () => {
    const { failure } = await setup({
      start: rejectingWith(new Error(faker.lorem.sentence())),
    });

    expect(await failure()).toBeInstanceOf(SandboxUnavailable);
  });

  it('reports a sandbox that will not start as unavailable', async () => {
    const { failure, codexLoginIsFree } = await setup({
      start: rejectingWith(new Error(faker.lorem.sentence())),
      withCodexLogin: true,
    });

    expect(await failure()).toBeInstanceOf(SandboxUnavailable);
    expect(await codexLoginIsFree()).toBe(true);
  });

  it('runs the setup command in the new sandbox before handing it over', async () => {
    const setupCommand = `npm ${faker.word.verb()}`;
    const { open, sandbox } = await setup({ setupCommand, exitCode: 0 });

    await open();

    expect(sandbox.exec).toHaveBeenCalledWith(setupCommand);
    expect(sandbox.close).not.toHaveBeenCalled();
  });

  it("installs the repository's git hooks after the setup command", async () => {
    const setupCommand = `npm ${faker.word.verb()}`;
    const { open, sandbox } = await setup({ setupCommand, husky: true });

    await open();

    expect(sandbox.exec.mock.calls.map(([command]) => command)).toEqual([
      setupCommand,
      'npx --no -- husky',
    ]);
  });

  it('installs no git hooks without a setup command to install their manager', async () => {
    const { open, sandbox } = await setup({ husky: true });

    await open();

    expect(sandbox.exec).not.toHaveBeenCalled();
  });

  it('closes the sandbox and reports git hooks that fail to install', async () => {
    const output = faker.lorem.sentence();
    const { failure, sandbox } = await setup({
      setupCommand: `npm ${faker.word.verb()}`,
      husky: true,
      execResults: [{ exitCode: 0 }, { exitCode: 1, stderr: output }],
    });

    const error = await failure();

    expect(error).toBeInstanceOf(SetupCommandFailed);
    expect(error).toMatchObject({ output });
    expect(sandbox.close).toHaveBeenCalled();
  });

  it('reports a setup command that exits non-zero with its output', async () => {
    const output = faker.lorem.sentence();
    const { failure, sandbox } = await setup({
      setupCommand: `npm ${faker.word.verb()}`,
      exitCode: faker.number.int({ min: 1, max: 255 }),
      stderr: output,
    });

    const error = await failure();

    expect(error).toBeInstanceOf(SetupCommandFailed);
    expect(error).toMatchObject({ output });
    expect(sandbox.close).toHaveBeenCalled();
  });

  it('closes the sandbox and reports the setup command when it outlives its timeout', async () => {
    const { failure, sandbox } = await setup({
      setupCommand: `npm ${faker.word.verb()}`,
      setupTimeoutSeconds: 0.01,
      hangs: true,
    });

    expect(await failure()).toBeInstanceOf(SetupCommandFailed);
    expect(sandbox.close).toHaveBeenCalled();
  });

  it('closes the sandbox and retries when the setup command could not be run at all', async () => {
    const { failure, sandbox } = await setup({
      setupCommand: `npm ${faker.word.verb()}`,
      execFails: new Error(faker.lorem.sentence()),
    });

    expect(await failure()).toBeInstanceOf(SandboxUnavailable);
    expect(sandbox.close).toHaveBeenCalled();
  });

  it('keeps the setup failure when the sandbox will not stop after it', async () => {
    const { failure } = await setup({
      setupCommand: `npm ${faker.word.verb()}`,
      exitCode: 1,
      closeFails: new Error(faker.lorem.sentence()),
    });

    expect(await failure()).toBeInstanceOf(SetupCommandFailed);
  });

  async function setup(input: {
    start?: SandboxFactory;
    closeFails?: Error;
    setupCommand?: string;
    setupTimeoutSeconds?: number;
    exitCode?: number;
    stdout?: string;
    stderr?: string;
    hangs?: boolean;
    execFails?: Error;
    replies?: Reply[];
    withCodexLogin?: boolean;
    husky?: boolean;
    execResults?: { exitCode: number; stderr?: string }[];
    outsideARun?: boolean;
    traceparents?: (string | undefined)[];
  }) {
    const repoRoot = await tempDirectory('jig-session-');
    if (input.husky) await mkdir(path.join(repoRoot, '.husky'));
    const execResults = [...(input.execResults ?? [])];
    const codexAuthDirectory = input.withCodexLogin ? await codexLoginDirectory() : undefined;
    const id = runId();
    const events = new RecordingEventSink();
    const replies = [...(input.replies ?? [])];
    const runs: SandboxRunOptions[] = [];
    const result = {
      exitCode: input.exitCode ?? 0,
      stdout: input.stdout ?? '',
      stderr: input.stderr ?? '',
    };
    const sandbox = mock<Sandbox>({
      worktreePath: repoRoot,
      exec: vi.fn<Sandbox['exec']>(async () => {
        if (input.execFails) throw input.execFails;
        if (input.hangs) return new Promise(() => {});
        const scripted = execResults.shift();
        return scripted ? { stdout: '', stderr: '', ...scripted } : result;
      }),
      run: vi.fn<Sandbox['run']>(async (options) => {
        runs.push(options);
        const reply = replies.shift();
        if (!reply) panic('No sandbox reply scripted');
        for (const event of reply.events ?? []) {
          if (options.logging?.type === 'file') options.logging.onAgentStreamEvent?.(event);
        }
        if ('fail' in reply) throw reply.fail;
        return { iterations: [], stdout: reply.stdout, commits: [] };
      }),
      close: input.closeFails
        ? vi.fn<Sandbox['close']>().mockRejectedValue(input.closeFails)
        : vi.fn<Sandbox['close']>().mockResolvedValue({}),
    });
    const start: SandboxFactory = input.start ?? (async () => sandbox);
    const printCommand = `${faker.word.noun()} -p`;
    const anAgent = (): AgentLauncher => {
      const ordinary = providerLaunchedIn(undefined, printCommand);
      return {
        launch: (traceparent) =>
          traceparent === undefined ? ordinary : providerLaunchedIn(traceparent, printCommand),
      };
    };
    const agents: Record<AgentRole, AgentLauncher> = {
      planner: anAgent(),
      implementer: anAgent(),
      reviewer: anAgent(),
      describer: anAgent(),
    };
    const calls = new InMemoryPendingAgentCalls();
    const clockStepMs = faker.number.int({ min: 1, max: 60_000 });
    const choices = byRole((): AgentChoice => ({
      provider: faker.helpers.arrayElement(AGENT_NAMES),
      model: faker.word.noun(),
    }));
    const tryOpen = () =>
      SandcastleSession.open(
        {
          repoRoot,
          codexAuthDirectory,
          runId: id,
          baseBranch: 'main',
          imageName: `sandcastle:${faker.word.noun()}`,
          credentials: {},
          agents,
          setupCommand: input.setupCommand,
          setupTimeoutSeconds: input.setupTimeoutSeconds ?? 60,
          idleTimeoutSeconds: 60,
          agentLogFile: path.join(repoRoot, 'agents.log'),
          events,
          traceContext: input.traceparents && changingTraceContext(input.traceparents),
          logger: pino({ level: 'silent' }),
          callRecording: input.outsideARun
            ? undefined
            : { calls, clock: new SteppingClock(clockStepMs), choices },
        },
        start,
      );
    const open = async () => unwrap(await tryOpen());
    const failure = async () => {
      const result = await tryOpen();
      if (result.isOk()) panic('The session opened');
      return result.error;
    };
    const codexLoginIsFree = async () => {
      if (!codexAuthDirectory) return false;
      const cache = unwrap(await openCodexAuthCache(codexAuthDirectory));
      await cache.close();
      return true;
    };
    return {
      open,
      failure,
      codexLoginIsFree,
      sandbox,
      runs,
      agents,
      printCommand,
      events,
      id,
      repoRoot,
      calls,
      choices,
      clockStepMs,
      launchedIn: (agent: AgentProvider) => agent.env[LAUNCHED_IN],
    };
  }
});

async function codexLoginDirectory() {
  const directory = await tempDirectory('jig-codex-');
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, 'auth.json'),
    JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: {
        access_token: faker.string.alphanumeric(40),
        id_token: faker.string.alphanumeric(40),
        refresh_token: faker.string.alphanumeric(40),
        account_id: faker.string.uuid(),
      },
    }),
  );
  return directory;
}

/**
 * Sandcastle runs on Effect, whose `runPromise` rejects with a FiberFailure that carries the
 * tagged error under this symbol — the shape `createSandbox` was seen to reject with.
 */
function sandcastleFailure(tag: string) {
  const failure = new Error(faker.lorem.sentence());
  Object.defineProperty(failure, Symbol.for('effect/Runtime/FiberFailure/Cause'), {
    value: { _tag: 'Fail', error: { _tag: tag, message: failure.message } },
  });
  return failure;
}

type Reply =
  { stdout: string; events?: AgentStreamEvent[] } | { fail: Error; events?: AgentStreamEvent[] };

function count() {
  return faker.number.int({ min: 0, max: 50_000 });
}

/** A Claude closing event reporting `cost` and `input` tokens, as the agent's raw stream carries it. */
function usageLine({ cost, input }: { cost: number; input: number }) {
  const event: AgentStreamEvent = {
    type: 'raw',
    line: JSON.stringify({ type: 'result', total_cost_usd: cost, usage: { input_tokens: input } }),
    iteration: 1,
    timestamp: new Date(),
  };
  return { event, input };
}

/** Where a fake launcher records the traceparent a provider was launched with. */
const LAUNCHED_IN = 'launchedIn';

function providerLaunchedIn(traceparent: string | undefined, printCommand: string): AgentProvider {
  return {
    name: faker.word.noun(),
    env: traceparent === undefined ? {} : { [LAUNCHED_IN]: traceparent },
    captureSessions: false,
    buildPrintCommand: () => ({ command: printCommand }),
    parseStreamLine: () => [],
  };
}

/** Answers each lookup with the next traceparent, as the open step changes between calls. */
function changingTraceContext(traceparents: (string | undefined)[]): CurrentTraceContext {
  const remaining = [...traceparents];
  return {
    currentTraceparent: () => {
      if (remaining.length === 0) panic('No trace context scripted');
      return remaining.shift();
    },
  };
}

const answerSchema = z.object({ summary: z.string() });

function outputAnswer() {
  return { summary: faker.lorem.sentence() };
}

function outputCall() {
  const role: AgentRole = 'planner';
  return { role, prompt: faker.lorem.paragraph(), schema: answerSchema };
}

function aTextEvent(message: string): AgentStreamEvent {
  return { type: 'text', message, iteration: 1, timestamp: new Date() };
}

function tagged(value: unknown) {
  return `${faker.lorem.sentence()}\n<${OUTPUT_TAG}>${JSON.stringify(value)}</${OUTPUT_TAG}>`;
}

function printOptions() {
  return { prompt: faker.lorem.sentence(), dangerouslySkipPermissions: true };
}

function rejectingWith(error: Error): SandboxFactory {
  return async () => {
    throw error;
  };
}
