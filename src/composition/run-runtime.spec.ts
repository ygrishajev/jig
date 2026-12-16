import { faker } from '@faker-js/faker';
import { defaultTextMapGetter, ROOT_CONTEXT, trace } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { panic, Result } from 'better-result';
import { existsSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, type Mock, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import {
  aJigConfig,
  anAgentCall,
  aRunState,
  everyStepOn,
  runId,
  runSettings,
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
import { runLogFile } from '../adapters/local-store/run-paths.js';
import { createConsoleLogger, createRunLogger } from '../adapters/logging/create-logger.js';
import {
  openSandcastleSession,
  type StartSandcastleSession,
} from '../adapters/sandcastle/open-session.js';
import { parseEnvironment } from '../config/environment.js';
import type { JigConfig } from '../config/load-config.js';
import type { RunEvent, StepLocation } from '../domain/events.js';
import type { RunId } from '../domain/run-id.js';
import { SandboxUnavailable } from '../ports/agent-session.js';
import type { EventSink } from '../ports/observability.js';
import { RunInProgress } from '../ports/run-state-failures.js';
import type { SandboxImages } from '../ports/sandbox-images.js';
import { runRuntimeFactory, type RunRuntimeWiring } from './run-runtime.js';
import type { InvocationTelemetry } from './runtime-wiring.js';

describe('runRuntimeFactory', () => {
  it('opens no sandbox, image or run log until the run asks for one, then builds the image over its console log and environment', async () => {
    const { openRuntime, openSession, images, repoRoot, request } = await setup({
      config: { sandboxImage: faker.word.noun() },
    });

    const runtime = await openRuntime();
    const untouched = {
      sessions: openSession.mock.calls.length,
      images: images.mock.calls.length,
      runLog: existsSync(path.join(repoRoot, '.jig')),
    };
    const ensured = await runtime.run.sandbox.ensureImage();
    await runtime.dispose();

    expect(untouched).toEqual({ sessions: 0, images: 0, runLog: false });
    expect(ensured.isOk()).toBe(true);
    expect(images).toHaveBeenCalledWith(runtime.run.log, request.environment);
  });

  it('logs to the console and each run at info unless told otherwise', async () => {
    const { openRuntime, consoleLog, runLog } = await setup({ defaultLogLevel: true });
    const { run } = await openRuntime();

    unwrap(await run.sandbox.openScope(aRun(), new InMemoryRunStore()));

    expect([consoleLog.mock.calls[0]?.[1], runLog.mock.calls[0]?.[2]]).toEqual(['info', 'info']);
  });

  it('locks each run in the repository it was opened over', async () => {
    const { openRuntime } = await setup({});
    const { run } = await openRuntime();
    const id = runId();

    const lock = unwrap(await run.lockRun(id));
    const second = await run.lockRun(id);
    unwrap(await lock.release());

    expect(second.isErr() && second.error).toBeInstanceOf(RunInProgress);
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

  it('gives every run its own events, log, metrics and workspace over the shared console log, until its scope is disposed', async () => {
    const { openRuntime, openSession, repoRoot } = await setup({});
    const { sandbox, records, log } = (await openRuntime()).run;
    const firstRun = aRun();
    const secondRun = aRun();
    const firstRetries = faker.number.int({ min: 1, max: 3 });
    const secondRetries = firstRetries + faker.number.int({ min: 1, max: 3 });

    const first = unwrap(await sandbox.openScope(firstRun, new InMemoryRunStore()));
    const second = unwrap(await sandbox.openScope(secondRun, new InMemoryRunStore()));
    publishRetries(first.engineDependencies.events, firstRun.runId, firstRetries);
    publishRetries(second.engineDependencies.events, secondRun.runId, secondRetries);

    await first.dispose();
    publishRetries(first.engineDependencies.events, firstRun.runId, 1);
    const repoFile = { name: faker.system.fileName(), content: faker.lorem.paragraph() };
    await writeFile(path.join(repoRoot, repoFile.name), repoFile.content);

    const metricsOf = ({ runId: id }: { runId: RunId }) =>
      unwrap(records.metricsSummary(aRunState({ runId: id }))).thisMachine;
    const runLogOf = ({ runId: id }: { runId: RunId }) => runLogLines(repoRoot, id);
    expect(metricsOf(firstRun).retries).toBe(firstRetries);
    expect(metricsOf(secondRun).retries).toBe(secondRetries);
    expect(runLogOf(firstRun)).toEqual(
      Array(firstRetries).fill(
        expect.objectContaining({ event: 'stepRetried', runId: firstRun.runId }),
      ),
    );
    expect(runLogOf(secondRun)).toEqual(
      Array(secondRetries).fill(
        expect.objectContaining({ event: 'stepRetried', runId: secondRun.runId }),
      ),
    );
    expect(second.engineDependencies.ports.workspace).not.toBe(
      first.engineDependencies.ports.workspace,
    );
    expect(
      (await second.engineDependencies.ports.workspace.readRepoFile(repoFile.name)).unwrap(),
    ).toBe(repoFile.content);
    expect(openSession.mock.calls.map(([context]) => context.logger)).toEqual([log, log]);
  });

  it("writes a sandbox that did not start at once into the run's own log, under the run's id", async () => {
    const { openRuntime, startSession, repoRoot } = await setup({
      runSettings: () => runSettings({ maxStepRetries: 1 }),
    });
    const failure = new SandboxUnavailable({ message: faker.lorem.sentence() });
    startSession.mockResolvedValueOnce(Result.err(failure));
    const run = aRun();

    unwrap(await (await openRuntime()).run.sandbox.openScope(run, new InMemoryRunStore()));

    expect(runLogLines(repoRoot, run.runId)).toEqual([
      expect.objectContaining({
        level: 40,
        runId: run.runId,
        err: expect.objectContaining({ message: failure.message }),
      }),
    ]);
  });

  it("records each run's agent calls where its engine saves them, and saves runs as its jig version", async () => {
    const { openRuntime, openSession, jigVersion } = await setup({});
    const { run } = await openRuntime();
    const call = anAgentCall();
    const store = new InMemoryRunStore();

    const scope = unwrap(await run.sandbox.openScope(aRun(), new InMemoryRunStore()));
    openSession.mock.calls[0]?.[1].agentCalls?.calls.record(call);
    const before = Date.now();
    unwrap(await run.runStores.combined([store]).save(aRunState()));

    expect(scope.engineDependencies.calls.snapshot()).toEqual([call]);
    expect(run.jigVersion).toBe(jigVersion);
    expect(store.saved.map((state) => state.jigVersion)).toEqual([jigVersion]);
    expect(Date.parse(store.saved[0]?.savedAt ?? '')).toBeGreaterThanOrEqual(before);
    expect(Date.parse(store.saved[0]?.savedAt ?? '')).toBeLessThanOrEqual(Date.now());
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

  it("starts telemetry from the parsed environment before the console log, and exports the run log's records under the run's spans and a record outside the run under none", async () => {
    const recording = recordingTelemetry();
    const { openRuntime, request, startedWith, order } = await setup({
      telemetry: recording.telemetry,
      environment: {
        ANTHROPIC_API_KEY: faker.string.alphanumeric(20),
        OTEL_EXPORTER_OTLP_ENDPOINT: faker.internet.url(),
      },
    });
    const runtime = await openRuntime();
    const run = aRun();
    const at: StepLocation = { phase: 'planning' };

    runtime.run.log.warn(faker.lorem.sentence());
    const scope = unwrap(await runtime.run.sandbox.openScope(run, new InMemoryRunStore()));
    const { events } = scope.engineDependencies;
    events.publish({ type: 'runResumed', runId: run.runId, phase: 'planning' });
    events.publish({ type: 'stepStarted', runId: run.runId, at });
    events.publish({ type: 'runFinished', runId: run.runId, phase: 'planning' });
    await scope.dispose();
    runtime.run.log.warn(faker.lorem.sentence());

    expect(startedWith).toEqual([request.environment.telemetry]);
    expect(order).toEqual(['telemetry', 'console log']);
    const runSpan = recording.spanNamed('jig.run');
    expect(recording.records.map((record) => record.spanId)).toEqual([
      undefined,
      runSpan,
      recording.spanNamed('jig.step planning'),
      runSpan,
      undefined,
    ]);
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

  it('shuts telemetry down and passes the panic on when the console log cannot be built, warning on a console log built then if the shutdown fails', async () => {
    const bug = new Error(faker.lorem.sentence());
    const shutdownFailure = new Error(faker.lorem.sentence());
    const shutdown = vi.fn(() => Promise.reject(shutdownFailure));
    const { openRuntime, consoleLog, consoleLines } = await setup({
      telemetry: { observer: recordingTelemetry().observer, shutdown },
      firstConsoleLogPanics: bug,
    });

    const thrown = await openRuntime().catch((error: unknown) => error);

    expect(thrown).toBe(bug);
    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(consoleLog).toHaveBeenCalledTimes(2);
    expect(consoleLines()).toEqual([
      expect.objectContaining({
        level: 40,
        err: expect.objectContaining({ message: shutdownFailure.message }),
      }),
    ]);
  });

  it("launches an agent called in a step under that step's span", async () => {
    const recording = recordingTelemetry();
    const { openRuntime, startSession } = await setup({ telemetry: recording.telemetry });
    const run = aRun();
    const at: StepLocation = { phase: 'planning' };
    const scope = unwrap(
      await (await openRuntime()).run.sandbox.openScope(run, new InMemoryRunStore()),
    );
    const { events } = scope.engineDependencies;
    const options = startedOptions(startSession);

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

  it("traces with OpenTelemetry when the environment configures it, launching an agent under its step's span", async () => {
    vi.stubEnv('OTEL_EXPORTER_OTLP_TRACES_ENDPOINT', 'http://127.0.0.1:9/v1/traces');
    const { openRuntime, startSession } = await setup({
      environment: {
        ANTHROPIC_API_KEY: faker.string.alphanumeric(20),
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'http://127.0.0.1:9/v1/traces',
      },
    });
    const runtime = await openRuntime();
    const run = aRun();
    const scope = unwrap(await runtime.run.sandbox.openScope(run, new InMemoryRunStore()));
    const options = startedOptions(startSession);

    scope.engineDependencies.events.publish({
      type: 'runResumed',
      runId: run.runId,
      phase: 'planning',
    });
    scope.engineDependencies.events.publish({
      type: 'stepStarted',
      runId: run.runId,
      at: { phase: 'planning' },
    });
    const launched = options.agents.planner.launch(options.traceContext?.currentTraceparent());
    await scope.dispose();
    await runtime.dispose();

    expect(decodedContext(launched.env)).toEqual({
      traceId: expect.stringMatching(/^[0-9a-f]{32}$/),
      spanId: expect.stringMatching(/^[0-9a-f]{16}$/),
    });
  });

  it('starts the sandbox with no trace context, and agents with no trace parent, when telemetry is off', async () => {
    const { openRuntime, startSession } = await setup({
      environment: {
        ANTHROPIC_API_KEY: faker.string.alphanumeric(20),
        TRACEPARENT: faker.string.uuid(),
      },
    });
    const { sandbox } = (await openRuntime()).run;

    unwrap(await sandbox.openScope(aRun(), new InMemoryRunStore()));
    const options = startedOptions(startSession);

    expect(options.traceContext).toBeUndefined();
    expect(options.credentials).not.toHaveProperty('TRACEPARENT');
    expect(options.agents.implementer.launch(undefined).env).toEqual({});
  });

  async function setup(input: {
    config?: Partial<JigConfig>;
    environment?: NodeJS.ProcessEnv;
    runSettings?: RunRuntimeWiring['runSettings'];
    telemetry?: InvocationTelemetry;
    firstConsoleLogPanics?: Error;
    defaultLogLevel?: boolean;
  }) {
    const order: string[] = [];
    const consoleWritten: string[] = [];
    const startedWith: unknown[] = [];
    const repoRoot = await tempDirectory('jig-run-runtime-');
    const session = () => new FakeAgentSession(repoRoot);
    const startSession = vi.fn<StartSandcastleSession>(async () => Result.ok(session()));
    const openSession = vi.fn<RunRuntimeWiring['openSession']>((context, sessionInput) =>
      openSandcastleSession(context, sessionInput, startSession),
    );
    const images = vi.fn((): SandboxImages => mock<SandboxImages>());
    const consoleLog = vi.fn<RunRuntimeWiring['consoleLog']>((format, level, streams) => {
      order.push('console log');
      const first = order.filter((step) => step === 'console log').length === 1;
      if (input.firstConsoleLogPanics && first) throw input.firstConsoleLogPanics;
      return createConsoleLogger(format, level, {
        ...streams,
        console: { write: (line) => void consoleWritten.push(line) },
      });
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
    const runLog = vi.fn<RunRuntimeWiring['runLog']>((format, logFile, level, streams) =>
      createRunLogger(format, logFile, level, { ...streams, console: { write: () => {} } }),
    );
    const open = runRuntimeFactory(jigVersion, {
      ...(!input.defaultLogLevel && { logLevel: 'debug' }),
      consoleLog,
      runLog,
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
      startSession,
      images,
      consoleLog,
      runLog,
      request,
      repoRoot,
      jigVersion,
      order,
      startedWith,
      consoleLines: () => consoleWritten.map((line): Record<string, unknown> => JSON.parse(line)),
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

function runLogLines(repoRoot: string, id: RunId) {
  return readFileSync(runLogFile(repoRoot, id), 'utf-8')
    .trim()
    .split('\n')
    .map((line): Record<string, unknown> => JSON.parse(line));
}

function aRun() {
  return { runId: runId(), baseBranch: faker.git.branch() };
}

function startedOptions(startSession: Mock<StartSandcastleSession>) {
  const options = startSession.mock.calls[0]?.[0];
  if (!options) panic('The sandbox was not started');
  return options;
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
