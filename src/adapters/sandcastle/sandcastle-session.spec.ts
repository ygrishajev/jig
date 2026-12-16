import type {
  AgentProvider,
  AgentStreamEvent,
  Sandbox,
  SandboxRunOptions,
} from '@ai-hero/sandcastle';
import { faker } from '@faker-js/faker';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { panic } from 'better-result';
import { mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { z } from 'zod';

import {
  aFeaturePlan,
  aRunState,
  codexLogin,
  codexLoginTokens,
  runId,
} from '../../../tests/support/builders.js';
import {
  InMemoryRunStore,
  RecordingEventSink,
  SteppingClock,
} from '../../../tests/support/fakes.js';
import { tempDirectory } from '../../../tests/support/temp-directory.js';
import { unwrap } from '../../../tests/support/unwrap.js';
import type { AgentChoice } from '../../config/agent-policy.js';
import { AGENT_NAMES } from '../../domain/agent-name.js';
import { byRole } from '../../domain/agent-role.js';
import { checkpointWithAgentCalls } from '../../flow/checkpoint.js';
import { LoggingObserver } from '../../observers/logging-observer.js';
import { TracingObserver } from '../../observers/tracing-observer.js';
import {
  AgentOutputInvalid,
  type AgentRole,
  AgentRunFailed,
  SandboxPreparationInvalid,
  SandboxUnavailable,
  SetupCommandFailed,
} from '../../ports/agent-session.js';
import { LocalPreparationFailed } from '../../ports/local-state.js';
import type { CurrentTraceContext, EventSink } from '../../ports/observability.js';
import { createConsoleLogger } from '../logging/create-logger.js';
import { InMemoryPendingAgentCalls } from '../run-store/in-memory-pending-agent-calls.js';
import { type AgentLauncher, agentLauncher } from './agents.js';
import { openCodexAuthCache } from './codex-auth.js';
import { type SandboxFactory, SandcastleSession } from './sandcastle-session.js';
import { OUTPUT_TAG } from './structured-output.js';
import type { CodexTotal } from './usage.js';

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

  it('saves one record per Codex call with only the verified increases of each, and publishes each once', async () => {
    const threadId = faker.string.uuid();
    const first = { input: 400, cachedInput: 100, output: 50 };
    const middle = { input: 550, cachedInput: 150, output: 70 };
    const last = { input: 700, cachedInput: 250, output: 90 };
    const { open, events, calls, agents } = await setup({
      replies: [
        {
          stdout: faker.lorem.paragraph(),
          events: [
            codexThread(threadId),
            codexCompletion(first),
            codexCompletion(first),
            codexCompletion(middle),
          ],
        },
        {
          stdout: tagged(outputAnswer()),
          events: [codexThread(threadId), codexCompletion(last)],
        },
      ],
    });
    agents.planner = unwrap(agentLauncher('codex', faker.word.noun()));

    await (await open()).runForOutput(outputCall());

    const saved = await checkpointed(calls);
    expect(saved.map((call) => call.usage)).toStrictEqual([
      { tokens: { input: 400, cacheRead: 150, output: 70 } },
      { tokens: { input: 50, cacheRead: 100, output: 20 } },
    ]);
    expect(publishedUsage(events)).toEqual([
      { tokens: { input: 300, cacheRead: 100, output: 50 } },
      { tokens: { input: 100, cacheRead: 50, output: 20 } },
      { tokens: { input: 50, cacheRead: 100, output: 20 } },
    ]);
    expect(JSON.stringify(saved)).not.toContain(threadId);
  });

  it('counts a Codex call after another role ran from zero, not from the earlier total', async () => {
    const earlier = { input: 900, cachedInput: 300, output: 80 };
    const later = { input: 120, cachedInput: 20, output: 9 };
    const { open, events, calls, agents } = await setup({
      replies: [
        { stdout: '', events: [codexThread(faker.string.uuid()), codexCompletion(earlier)] },
        { stdout: '' },
        { stdout: '', events: [codexThread(faker.string.uuid()), codexCompletion(later)] },
      ],
    });
    agents.planner = unwrap(agentLauncher('codex', faker.word.noun()));
    agents.reviewer = unwrap(agentLauncher('codex', faker.word.noun()));
    const session = await open();

    await session.run({ role: 'planner', prompt: faker.lorem.paragraph() });
    await session.run({ role: 'implementer', prompt: faker.lorem.paragraph() });
    await session.run({ role: 'reviewer', prompt: faker.lorem.paragraph() });

    const usages = [
      { tokens: { input: 600, cacheRead: 300, output: 80 } },
      undefined,
      { tokens: { input: 100, cacheRead: 20, output: 9 } },
    ];
    expect((await checkpointed(calls)).map((call) => call.usage)).toStrictEqual(usages);
    expect(publishedUsage(events)).toEqual([usages[0], usages[2]]);
  });

  it('keeps the total a Codex call accepted before a truncated completion, whatever it reports later, leaves its resume unknown and counts the next fresh call', async () => {
    const threadId = faker.string.uuid();
    const recovered = { input: 75, cachedInput: 25, output: 4 };
    const { open, events, calls, agents } = await setup({
      replies: [
        {
          stdout: faker.lorem.paragraph(),
          events: [
            codexThread(threadId),
            codexCompletion({ input: 100, cachedInput: 0, output: 0 }),
            rawLine(codexCompletionLine({ input: 140, cachedInput: 0, output: 0 }).slice(0, 30)),
            codexCompletion({ input: 150, cachedInput: 0, output: 0 }),
            codexCompletion({ input: 160, cachedInput: 0, output: 0 }),
          ],
        },
        {
          stdout: tagged(outputAnswer()),
          events: [
            codexThread(threadId),
            codexCompletion({ input: 180, cachedInput: 0, output: 0 }),
          ],
        },
        { stdout: '', events: [codexThread(faker.string.uuid()), codexCompletion(recovered)] },
      ],
    });
    agents.planner = unwrap(agentLauncher('codex', faker.word.noun()));
    const session = await open();

    await session.runForOutput(outputCall());
    await session.run({ role: 'planner', prompt: faker.lorem.paragraph() });

    const saved = await checkpointed(calls);
    expect(saved.map((call) => call.usage)).toStrictEqual([
      { tokens: { input: 100, cacheRead: 0, output: 0 }, tokensIncomplete: true },
      undefined,
      { tokens: { input: 50, cacheRead: 25, output: 4 } },
    ]);
    expect(publishedUsage(events)).toEqual([
      { tokens: { input: 100, cacheRead: 0, output: 0 } },
      { tokens: { input: 50, cacheRead: 25, output: 4 } },
    ]);
    expect(JSON.stringify(saved)).not.toContain(threadId);
  });

  it.each([
    ['prints a line that is not JSON before any total', () => [rawLine(faker.lorem.sentence())]],
    ['completes without usage', () => [rawLine(JSON.stringify({ type: 'turn.completed' }))]],
    [
      'reports more cached input than input',
      () => [codexCompletion({ input: 10, cachedInput: 11, output: 1 })],
    ],
  ])(
    'saves no usage for a Codex call that %s, nor for its resume, and counts the next fresh call',
    async (_case, invalidating) => {
      const threadId = faker.string.uuid();
      const recovered = { input: 75, cachedInput: 25, output: 4 };
      const { open, events, calls, agents } = await setup({
        replies: [
          {
            stdout: faker.lorem.paragraph(),
            events: [
              codexThread(threadId),
              ...invalidating(),
              codexCompletion({ input: 40, cachedInput: 0, output: 2 }),
              codexCompletion({ input: 60, cachedInput: 0, output: 3 }),
            ],
          },
          {
            stdout: tagged(outputAnswer()),
            events: [
              codexThread(threadId),
              codexCompletion({ input: 90, cachedInput: 0, output: 5 }),
            ],
          },
          { stdout: '', events: [codexThread(faker.string.uuid()), codexCompletion(recovered)] },
        ],
      });
      agents.planner = unwrap(agentLauncher('codex', faker.word.noun()));
      const session = await open();

      await session.runForOutput(outputCall());
      await session.run({ role: 'planner', prompt: faker.lorem.paragraph() });

      const recoveredUsage = { tokens: { input: 50, cacheRead: 25, output: 4 } };
      expect((await checkpointed(calls)).map((call) => call.usage)).toStrictEqual([
        undefined,
        undefined,
        recoveredUsage,
      ]);
      expect(publishedUsage(events)).toEqual([recoveredUsage]);
    },
  );

  it('marks the usage of a Codex call that went quiet after a total as incomplete, and counts the next fresh call', async () => {
    const { open, calls, agents } = await setup({
      replies: [
        {
          fail: sandcastleFailure('AgentIdleTimeoutError'),
          events: [
            codexThread(faker.string.uuid()),
            codexCompletion({ input: 20, cachedInput: 5, output: 3 }),
          ],
        },
        {
          stdout: '',
          events: [
            codexThread(faker.string.uuid()),
            codexCompletion({ input: 30, cachedInput: 10, output: 6 }),
          ],
        },
      ],
    });
    agents.implementer = unwrap(agentLauncher('codex', faker.word.noun()));
    const session = await open();

    await session.run({ role: 'implementer', prompt: faker.lorem.paragraph() });
    await session.run({ role: 'implementer', prompt: faker.lorem.paragraph() });

    expect(calls.snapshot()).toMatchObject([
      {
        ending: 'idleTimeout',
        usage: { tokens: { input: 15, cacheRead: 5, output: 3 }, tokensIncomplete: true },
      },
      { ending: 'completed', usage: { tokens: { input: 20, cacheRead: 10, output: 6 } } },
    ]);
    expect(calls.snapshot()[1].usage).not.toHaveProperty('tokensIncomplete');
  });

  it("puts each accepted Codex increase on the open step's span as reported, and nothing for a call without usage", async () => {
    const exporter = new InMemorySpanExporter();
    const tracing = new TracingObserver(
      new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }).getTracer(
        'test',
      ),
    );
    const { open, agents, id } = await setup({
      events: { publish: (event) => tracing.handle(event) },
      replies: [
        {
          stdout: '',
          events: [
            codexThread(faker.string.uuid()),
            codexCompletion({ input: 60, cachedInput: 10, output: 7 }),
          ],
        },
        { stdout: '', events: [codexThread(faker.string.uuid())] },
      ],
    });
    agents.reviewer = unwrap(agentLauncher('codex', faker.word.noun()));
    const at = { phase: 'planning', sliceId: undefined, sliceStatus: undefined } as const;
    const session = await open();

    tracing.handle({ type: 'stepStarted', runId: id, at });
    await session.run({ role: 'reviewer', prompt: faker.lorem.paragraph() });
    await session.run({ role: 'reviewer', prompt: faker.lorem.paragraph() });
    tracing.handle({
      type: 'stepFinished',
      runId: id,
      at,
      outcome: { type: 'featurePlanned', plan: aFeaturePlan() },
      durationMs: 1,
    });

    const step = exporter.getFinishedSpans().find((span) => span.name === 'jig.step planning');
    expect(step?.events.map((event) => event.attributes)).toStrictEqual([
      {
        'gen_ai.agent.name': 'reviewer',
        'gen_ai.usage.input_tokens': 50,
        'gen_ai.usage.output_tokens': 7,
        'jig.usage.cache_read_tokens': 10,
      },
    ]);
  });

  it("returns a command's exit code with its stdout and stderr together, whitespace included", async () => {
    const stdout = faker.lorem.sentence();
    const stderr = faker.lorem.sentence();
    const exitCode = faker.number.int({ min: 0, max: 255 });
    const { open } = await setup({ exitCode, stdout: `  ${stdout}`, stderr: `${stderr}\n` });

    expect(unwrap(await (await open()).exec(faker.lorem.word()))).toEqual({
      exitCode,
      output: `  ${stdout}${stderr}\n`,
    });
  });

  it("hides the injected credentials, however short, and the Codex login, as copied and as refreshed, in a failed command's whole output", async () => {
    const credential = faker.string.alphanumeric(40);
    const shortCredential = shortSecret();
    const fromSandcastleEnv = faker.string.alphanumeric(40);
    const shortFromSandcastleEnv = shortSecret();
    const original = codexLoginTokens();
    const refreshed = codexLoginTokens();
    const { open, codexLoginCopy } = await setup({
      codexLogin: codexLogin(original),
      credentials: { ANTHROPIC_API_KEY: credential, OPENAI_API_KEY: shortCredential },
      sandcastleEnvironment: {
        [faker.word.noun().toUpperCase()]: fromSandcastleEnv,
        SERVICE_PASSWORD: shortFromSandcastleEnv,
      },
      exitCode: faker.number.int({ min: 1, max: 255 }),
      stdout: `  ${credential} ${original.access_token} ${shortFromSandcastleEnv}\n`,
      stderr: `${fromSandcastleEnv} ${refreshed.refresh_token} ${shortCredential}\n\t`,
    });
    const session = await open();
    await writeFile(path.join(await codexLoginCopy(), 'auth.json'), codexLogin(refreshed));

    const hidden = '  *** *** ***\n*** *** ***\n\t';
    expect(unwrap(await session.exec(faker.lorem.word())).output).toBe(hidden);
    expect(unwrap(await session.execGit([faker.lorem.word()])).output).toBe(hidden);
  });

  it("withholds a command's output when the Codex login it may have refreshed cannot be read", async () => {
    const credential = faker.string.alphanumeric(40);
    const { open, codexLoginCopy } = await setup({
      withCodexLogin: true,
      credentials: { ANTHROPIC_API_KEY: credential },
      stdout: credential,
    });
    const session = await open();
    const copy = path.join(await codexLoginCopy(), 'auth.json');
    await rm(copy);
    await symlink(path.join(await tempDirectory(), 'auth.json'), copy);

    const result = await session.exec(faker.lorem.word());

    expect(result.isErr() && result.error).toBeInstanceOf(SandboxUnavailable);
    expect(result.isErr() && result.error.message).not.toContain(credential);
  });

  it('hides credentials in the failure of a command the sandbox could not run', async () => {
    const credential = faker.string.alphanumeric(40);
    const { open } = await setup({
      credentials: { ANTHROPIC_API_KEY: credential },
      execFails: new Error(`${faker.lorem.sentence()} ${credential}`),
    });

    const result = await (await open()).exec(faker.lorem.word());

    expect(result.isErr() && result.error.message).toContain('***');
    expect(result.isErr() && result.error.message).not.toContain(credential);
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

  it("hides credentials in a failed setup command's output before keeping its end", async () => {
    const credential = faker.string.alphanumeric(40);
    const rest = faker.string.alpha(SETUP_OUTPUT_TAIL - credential.length + 10);
    const { failure } = await setup({
      setupCommand: `npm ${faker.word.verb()}`,
      credentials: { ANTHROPIC_API_KEY: credential },
      exitCode: 1,
      stderr: `  ${credential}${rest}\n`,
    });

    const error = await failure();

    expect(error).toMatchObject({ output: `  ***${rest}\n` });
    expect(error.message).not.toContain(credential.slice(-10));
  });

  it('keeps credentials, however short, out of the console and exported logs that report a failed setup command', async () => {
    const credential = faker.string.alphanumeric(40);
    const shortCredential = shortSecret();
    const shortFromSandcastleEnv = shortSecret();
    const { failure, id } = await setup({
      setupCommand: `npm ${faker.word.verb()}`,
      credentials: { ANTHROPIC_API_KEY: credential, OPENAI_API_KEY: shortCredential },
      sandcastleEnvironment: { SERVICE_PASSWORD: shortFromSandcastleEnv },
      exitCode: 1,
      stdout: `${faker.lorem.sentence()} ${credential} ${shortCredential} ${shortFromSandcastleEnv}`,
    });
    const printed = new CapturedLines();
    const exported = new CapturedLines();
    const logging = new LoggingObserver(
      createConsoleLogger('json', 'debug', { console: printed, exported }),
    );

    logging.handle({
      type: 'stepRetried',
      runId: id,
      at: { phase: 'planning' },
      attempt: 1,
      reason: (await failure()).message,
    });

    for (const lines of [printed.text(), exported.text()]) {
      expect(lines).toContain('***');
      expect(lines).not.toContain(credential);
      expect(lines).not.toContain(shortCredential);
      expect(lines).not.toContain(shortFromSandcastleEnv);
    }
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
    codexLogin?: string;
    husky?: boolean;
    execResults?: { exitCode: number; stderr?: string }[];
    outsideARun?: boolean;
    traceparents?: (string | undefined)[];
    events?: EventSink;
    credentials?: Record<string, string>;
    sandcastleEnvironment?: Record<string, string>;
  }) {
    const repoRoot = await tempDirectory('jig-session-');
    if (input.husky) await mkdir(path.join(repoRoot, '.husky'));
    const execResults = [...(input.execResults ?? [])];
    const codexAuth =
      input.withCodexLogin || input.codexLogin
        ? await codexLoginDirectory(input.codexLogin)
        : undefined;
    const codexAuthDirectory = codexAuth?.directory;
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
          credentials: input.credentials ?? {},
          telemetryEnvironment: {},
          sandcastleEnvironment: input.sandcastleEnvironment ?? {},
          agents,
          setupCommand: input.setupCommand,
          setupTimeoutSeconds: input.setupTimeoutSeconds ?? 60,
          idleTimeoutSeconds: 60,
          agentLogFile: path.join(repoRoot, 'agents.log'),
          events: input.events ?? events,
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
      codexLoginCopy: () => codexLoginCopy(codexAuth?.login ?? panic('No Codex login set up')),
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

async function codexLoginDirectory(login = codexLogin()) {
  const directory = await tempDirectory('jig-codex-');
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, 'auth.json'), login);
  return { directory, login };
}

/**
 * The private copy of `login` an open session mounts. The session does not expose it, so it is
 * found where the cache makes it, by the random tokens no other spec's copy shares.
 */
async function codexLoginCopy(login: string): Promise<string> {
  const copies = (await readdir(tmpdir()))
    .filter((name) => name.startsWith('jig-codex-auth-'))
    .map((name) => path.join(tmpdir(), name));
  const contents = await Promise.all(
    copies.map((copy) => readFile(path.join(copy, 'auth.json'), 'utf8').catch(() => '')),
  );
  const found = copies[contents.indexOf(login)];
  if (!found) panic('No copy of the Codex login found');
  return found;
}

function shortSecret() {
  return faker.string.alpha({ length: 7, casing: 'upper' });
}

class CapturedLines {
  private readonly lines: string[] = [];

  write(line: string): void {
    this.lines.push(line);
  }

  text(): string {
    return this.lines.join('');
  }
}

const SETUP_OUTPUT_TAIL = 3000;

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

function rawLine(line: string): AgentStreamEvent {
  return { type: 'raw', line, iteration: 1, timestamp: new Date() };
}

function codexThread(threadId: string) {
  return rawLine(JSON.stringify({ type: 'thread.started', thread_id: threadId }));
}

/** A Codex `turn.completed` line carrying the session's running total. */
function codexCompletionLine(total: CodexTotal) {
  return JSON.stringify({
    type: 'turn.completed',
    usage: {
      input_tokens: total.input,
      cached_input_tokens: total.cachedInput,
      output_tokens: total.output,
    },
  });
}

function codexCompletion(total: CodexTotal) {
  return rawLine(codexCompletionLine(total));
}

/** The usage each agentUsage event published, as a call record holds it. */
function publishedUsage(events: RecordingEventSink) {
  return events.ofType('agentUsage').map(({ costUsd, tokens }) => ({ costUsd, tokens }));
}

/** The agent calls a run saves at its next checkpoint, as its saved state holds them. */
async function checkpointed(calls: InMemoryPendingAgentCalls) {
  const saved = await checkpointWithAgentCalls(aRunState({ agentCalls: [] }), {
    store: new InMemoryRunStore(),
    calls,
  });
  return unwrap(saved).agentCalls;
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
