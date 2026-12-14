import { faker } from '@faker-js/faker';
import { defaultTextMapGetter, ROOT_CONTEXT, trace } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { panic, Result } from 'better-result';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import {
  aJigConfig,
  anImplementation,
  aRunState,
  everyStepOn,
  runId,
  runSettings,
  sliceId,
} from '../../tests/support/builders.js';
import {
  FakeAgentSession,
  InMemoryConfigSource,
  InMemoryPresetSource,
  InMemoryRunStore,
} from '../../tests/support/fakes.js';
import { recordingTelemetry } from '../../tests/support/recording-telemetry.js';
import { tempDirectory } from '../../tests/support/temp-directory.js';
import { unwrap } from '../../tests/support/unwrap.js';
import { createConsoleLogger, createRunLogger } from '../adapters/logging/create-logger.js';
import { sandcastleSessionOptions } from '../adapters/sandcastle/open-session.js';
import type { LogDestination } from '../adapters/telemetry/log-destination.js';
import { parseEnvironment } from '../config/environment.js';
import type { JigConfig } from '../config/load-config.js';
import type { RunEvent, StepLocation } from '../domain/events.js';
import type { RunId } from '../domain/run-id.js';
import type { SliceStatus } from '../domain/slice.js';
import type { EventSink } from '../ports/observability.js';
import type { SandboxImages } from '../ports/sandbox-images.js';
import { runRuntimeFactory, type RunRuntimeWiring } from './run-runtime.js';
import type { InvocationTelemetry } from './runtime-wiring.js';

describe('runRuntimeFactory', () => {
  it('opens no sandbox, image or run log until the run asks for one', async () => {
    const { openRuntime, openSession, images, repoRoot } = await setup({});

    await openRuntime();

    expect(openSession).not.toHaveBeenCalled();
    expect(images).not.toHaveBeenCalled();
    expect(existsSync(path.join(repoRoot, '.jig'))).toBe(false);
  });

  it('logs the run and opens its sandbox over one console log', async () => {
    const { openRuntime, openSession, consoleLog } = await setup({});
    const { run } = await openRuntime();

    unwrap(await run.sandbox.openScope(aRun(), new InMemoryRunStore()));

    expect(consoleLog).toHaveBeenCalledTimes(1);
    expect(openSession.mock.calls[0]?.[0].logger).toBe(run.log);
  });

  it('opens the sandbox with the config and environment the runtime was opened with', async () => {
    const sandboxImage = faker.word.noun();
    const { openRuntime, openSession, request } = await setup({ config: { sandboxImage } });

    unwrap(await (await openRuntime()).run.sandbox.openScope(aRun(), new InMemoryRunStore()));

    expect(openSession.mock.calls[0]?.[0]).toMatchObject({
      config: request.config,
      environment: request.environment,
      imageName: sandboxImage,
    });
  });

  it('refuses a step whose agent has no credential in the environment it was opened with', async () => {
    const { openRuntime } = await setup({ environment: {} });

    expect((await openRuntime()).run.sandbox.checkCredentials().isErr()).toBe(true);
  });

  it('runs the engine under the settings resolved from the config it was opened with', async () => {
    const settings = runSettings({ maxStepRetries: faker.number.int({ min: 0, max: 5 }) });
    const resolve = vi.fn(() => settings);
    const { openRuntime, request } = await setup({ runSettings: resolve });

    const scope = unwrap(
      await (await openRuntime()).run.sandbox.openScope(aRun(), new InMemoryRunStore()),
    );

    expect(resolve).toHaveBeenCalledWith(request.config);
    expect(scope.engineDependencies.settings).toBe(settings);
  });

  it('gives every run its own events, metrics and workspace over the shared console log', async () => {
    const { openRuntime, openSession } = await setup({});
    const { sandbox, records, log } = (await openRuntime()).run;
    const firstRun = aRun();
    const secondRun = aRun();
    const firstRetries = faker.number.int({ min: 1, max: 3 });
    const secondRetries = firstRetries + faker.number.int({ min: 1, max: 3 });

    const first = unwrap(await sandbox.openScope(firstRun, new InMemoryRunStore()));
    const second = unwrap(await sandbox.openScope(secondRun, new InMemoryRunStore()));
    publishRetries(first.engineDependencies.events, firstRun.runId, firstRetries);
    publishRetries(second.engineDependencies.events, secondRun.runId, secondRetries);

    const metricsOf = ({ runId: id }: { runId: RunId }) =>
      unwrap(records.metricsSummary(aRunState({ runId: id }))).thisMachine;
    expect(metricsOf(firstRun).retries).toBe(firstRetries);
    expect(metricsOf(secondRun).retries).toBe(secondRetries);
    expect(second.engineDependencies.ports.workspace).not.toBe(
      first.engineDependencies.ports.workspace,
    );
    expect(openSession.mock.calls.map(([context]) => context.logger)).toEqual([log, log]);
  });

  it("records each run's agent calls where its engine saves them, and starts runs as its jig version", async () => {
    const { openRuntime, openSession, jigVersion } = await setup({});
    const { run } = await openRuntime();

    const scope = unwrap(await run.sandbox.openScope(aRun(), new InMemoryRunStore()));

    expect(openSession.mock.calls[0]?.[1].agentCalls?.calls).toBe(scope.engineDependencies.calls);
    expect(run.jigVersion).toBe(jigVersion);
  });

  it("lets the invocation's tracing hear a run's events until the scope is disposed", async () => {
    const { telemetry, observer } = recordingTelemetry();
    const heard = vi.spyOn(observer, 'handle');
    const { openRuntime } = await setup({ telemetry });
    const run = aRun();
    const scope = unwrap(
      await (await openRuntime()).run.sandbox.openScope(run, new InMemoryRunStore()),
    );
    const event: RunEvent = { type: 'runResumed', runId: run.runId, phase: 'context' };

    scope.engineDependencies.events.publish(event);
    await scope.dispose();
    scope.engineDependencies.events.publish(event);

    expect(heard.mock.calls).toEqual([[event]]);
  });

  it("starts telemetry from the parsed environment before the console log, and exports the console's records", async () => {
    const recording = recordingTelemetry();
    const { openRuntime, consoleLog, request, startedWith, order } = await setup({
      telemetry: recording.telemetry,
      environment: {
        ANTHROPIC_API_KEY: faker.string.alphanumeric(20),
        OTEL_EXPORTER_OTLP_ENDPOINT: faker.internet.url(),
      },
    });

    await openRuntime();

    expect(startedWith).toEqual([request.environment.telemetry]);
    expect(consoleLog).toHaveBeenCalledWith('json', 'debug', recording.telemetry.logDestination);
    expect(order).toEqual(['telemetry', 'console log']);
  });

  it('exports each run record under the span its event opened or ended, and a record outside the run under none', async () => {
    const recording = recordingTelemetry();
    const { openRuntime, openSession } = await setup({ telemetry: recording.telemetry });
    const runtime = await openRuntime();
    const run = aRun();
    const slice = sliceId();
    const at = (sliceStatus: SliceStatus): StepLocation => ({
      phase: 'slices',
      sliceId: slice,
      sliceStatus,
      sliceAttempt: 1,
    });
    const reason = faker.lorem.sentence();
    const warning = faker.lorem.sentence();

    runtime.run.log.warn(warning);
    const scope = unwrap(await runtime.run.sandbox.openScope(run, new InMemoryRunStore()));
    const { events } = scope.engineDependencies;
    const traceContext = sessionOptionsOf(openSession.mock.calls[0]).traceContext;
    const runEvents: RunEvent[] = [
      { type: 'runResumed', runId: run.runId, phase: 'slices' },
      { type: 'stepStarted', runId: run.runId, at: at('pending') },
      {
        type: 'agentToolCall',
        runId: run.runId,
        role: 'implementer',
        tool: faker.word.verb(),
        args: '',
      },
      stepFinished(run.runId, at('pending')),
      { type: 'stepStarted', runId: run.runId, at: at('in_review') },
      { type: 'stepFailed', runId: run.runId, at: at('in_review'), reason, durationMs: 1 },
      { type: 'stepRetried', runId: run.runId, at: at('in_review'), attempt: 1, reason },
      { type: 'stepStarted', runId: run.runId, at: at('in_review') },
      stepFinished(run.runId, at('in_review')),
      { type: 'stepStarted', runId: run.runId, at: at('pending') },
      stepFinished(run.runId, at('pending')),
      { type: 'runFailed', runId: run.runId, phase: 'slices', reason },
    ];
    for (const event of runEvents) events.publish(event);
    const afterStep = traceContext?.currentTraceparent();
    await scope.dispose();
    runtime.run.log.warn(warning);

    const [pending, review, retried, pendingAgain] = recording.spanIds();
    const runSpan = recording.spanNamed('jig.run');
    const sliceSpan = recording.spanNamed(`jig.slice ${slice}`);
    expect(recording.records.map((record) => record.spanId)).toEqual([
      undefined,
      runSpan,
      pending,
      pending,
      pending,
      review,
      review,
      sliceSpan,
      retried,
      retried,
      pendingAgain,
      pendingAgain,
      runSpan,
      undefined,
    ]);
    expect(recording.records[0]).toMatchObject({ message: warning, spanId: undefined });
    expect(afterStep).toBeUndefined();
    expect(recording.timeline).not.toContain('shutdown');
  });

  it('waits for telemetry to shut down when the runtime is disposed', async () => {
    const recording = recordingTelemetry();
    const { openRuntime } = await setup({ telemetry: recording.telemetry });
    const runtime = await openRuntime();
    let disposed = false;

    const disposing = runtime.dispose().then(() => {
      disposed = true;
    });
    await Promise.resolve();
    const disposedBeforeShutdownFinished = disposed;
    recording.finishShutdown();
    await disposing;

    expect(disposedBeforeShutdownFinished).toBe(false);
    expect(recording.timeline).toEqual(['shutdown', 'shut down']);
  });

  it('shuts telemetry down and passes the panic on when the console log cannot be built', async () => {
    const recording = recordingTelemetry({ holdShutdown: false });
    const bug = new Error(faker.lorem.sentence());
    const { openRuntime } = await setup({
      telemetry: recording.telemetry,
      consoleLog: () => {
        throw bug;
      },
    });

    const thrown = await openRuntime().catch((error: unknown) => error);

    expect(thrown).toBe(bug);
    expect(recording.timeline).toEqual(['shutdown', 'shut down']);
  });

  it("launches an agent called in a step under that step's span", async () => {
    const recording = recordingTelemetry();
    const { openRuntime, openSession } = await setup({ telemetry: recording.telemetry });
    const run = aRun();
    const at: StepLocation = { phase: 'planning' };
    const scope = unwrap(
      await (await openRuntime()).run.sandbox.openScope(run, new InMemoryRunStore()),
    );
    const { events } = scope.engineDependencies;
    const options = sessionOptionsOf(openSession.mock.calls[0]);

    events.publish({ type: 'runResumed', runId: run.runId, phase: 'planning' });
    events.publish({ type: 'stepStarted', runId: run.runId, at });
    const launched = options.agents.planner.launch(options.traceContext?.currentTraceparent());
    events.publish({
      type: 'stepFailed',
      runId: run.runId,
      at,
      reason: faker.lorem.sentence(),
      durationMs: 1,
    });

    expect(decodedContext(launched.env)).toEqual(recording.spanIdentities()[0]);
  });

  it('starts the sandbox with no trace context, and agents with no trace parent, when telemetry is off', async () => {
    const { openRuntime, openSession } = await setup({
      environment: {
        ANTHROPIC_API_KEY: faker.string.alphanumeric(20),
        TRACEPARENT: faker.string.uuid(),
      },
    });
    const { sandbox } = (await openRuntime()).run;

    unwrap(await sandbox.openScope(aRun(), new InMemoryRunStore()));
    const options = sessionOptionsOf(openSession.mock.calls[0]);

    expect(options.traceContext).toBeUndefined();
    expect(options.credentials).not.toHaveProperty('TRACEPARENT');
    expect(options.agents.implementer.launch(undefined).env).toEqual({});
  });

  async function setup(input: {
    config?: Partial<JigConfig>;
    environment?: NodeJS.ProcessEnv;
    runSettings?: RunRuntimeWiring['runSettings'];
    telemetry?: InvocationTelemetry;
    consoleLog?: () => Logger;
  }) {
    const order: string[] = [];
    const startedWith: unknown[] = [];
    const repoRoot = await tempDirectory('jig-run-runtime-');
    const session = () => new FakeAgentSession(repoRoot);
    const openSession = vi.fn<RunRuntimeWiring['openSession']>(async () => Result.ok(session()));
    const images = vi.fn((): SandboxImages => mock<SandboxImages>());
    const consoleLog = vi.fn<RunRuntimeWiring['consoleLog']>((format, level, exported) => {
      order.push('console log');
      if (input.consoleLog) return input.consoleLog();
      return input.telemetry
        ? createConsoleLogger(format, level, quietStreams(exported))
        : mock<Logger>();
    });
    const request = {
      repoRoot,
      logFormat: 'json' as const,
      environment: unwrap(
        parseEnvironment(
          input.environment ?? { ANTHROPIC_API_KEY: faker.string.alphanumeric(20) },
          faker.system.directoryPath(),
        ),
      ),
      configSource: new InMemoryConfigSource(),
      config: aJigConfig({ ...everyStepOn(), ...input.config }),
      presetSource: new InMemoryPresetSource(),
    };
    const jigVersion = faker.system.semver();
    const open = runRuntimeFactory(jigVersion, {
      logLevel: input.telemetry ? 'debug' : 'silent',
      consoleLog,
      runLog: (format, logFile, level, exported) =>
        createRunLogger(format, logFile, level, quietStreams(exported)),
      images,
      openSession,
      ...(input.telemetry && {
        startTelemetry: async (settings) => {
          order.push('telemetry');
          startedWith.push(settings);
          return input.telemetry;
        },
      }),
      ...(input.runSettings && { runSettings: input.runSettings }),
    });
    return {
      openRuntime: () => open(request),
      openSession,
      images,
      consoleLog,
      request,
      repoRoot,
      jigVersion,
      order,
      startedWith,
    };
  }
});

function publishRetries(events: EventSink, runId: RunId, count: number) {
  for (let attempt = 1; attempt <= count; attempt++) {
    events.publish({
      type: 'stepRetried',
      runId,
      at: { phase: 'slices', sliceId: undefined, sliceStatus: undefined },
      attempt,
      reason: faker.lorem.sentence(),
    });
  }
}

function stepFinished(id: RunId, at: StepLocation): RunEvent {
  return { type: 'stepFinished', runId: id, at, outcome: anImplementation(), durationMs: 1 };
}

/** The console is left quiet; only the exported destination is read back. */
function quietStreams(exported: LogDestination | undefined) {
  return { console: { write: () => {} }, exported };
}

function aRun() {
  return { runId: runId(), baseBranch: faker.git.branch() };
}

function sessionOptionsOf(call: Parameters<RunRuntimeWiring['openSession']> | undefined) {
  if (!call) panic('The sandbox was not opened');
  return unwrap(sandcastleSessionOptions(...call));
}

function decodedContext(env: Record<string, string>) {
  const extracted = new W3CTraceContextPropagator().extract(
    ROOT_CONTEXT,
    { traceparent: env.TRACEPARENT },
    defaultTextMapGetter,
  );
  const context = trace.getSpanContext(extracted);
  return context && { traceId: context.traceId, spanId: context.spanId };
}
