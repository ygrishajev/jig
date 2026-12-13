import { faker } from '@faker-js/faker';
import { defaultTextMapGetter, ROOT_CONTEXT, trace } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  type ReadableSpan,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { panic, Result } from 'better-result';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import {
  aFeaturePlan,
  aJigConfig,
  aRunState,
  everyStepOn,
  runId,
  runSettings,
} from '../../tests/support/builders.js';
import {
  FakeAgentSession,
  FakeLogTransport,
  InMemoryConfigSource,
  InMemoryPresetSource,
  InMemoryRunStore,
} from '../../tests/support/fakes.js';
import { tempDirectory } from '../../tests/support/temp-directory.js';
import { unwrap } from '../../tests/support/unwrap.js';
import { sandcastleSessionOptions } from '../adapters/sandcastle/open-session.js';
import { logExport } from '../adapters/telemetry/log-export.js';
import { parseEnvironment } from '../config/environment.js';
import type { JigConfig } from '../config/load-config.js';
import type { RunEvent, StepLocation } from '../domain/events.js';
import type { RunId } from '../domain/run-id.js';
import { TracingObserver } from '../observers/tracing-observer.js';
import type { EventSink, LogRecordSink, RunTelemetry, WarningLog } from '../ports/observability.js';
import type { SandboxImages } from '../ports/sandbox-images.js';
import { runRuntimeFactory, type RunRuntimeWiring } from './run-runtime.js';

describe('runRuntimeFactory', () => {
  it('opens no sandbox, image or run log until the run asks for one', async () => {
    const { openRuntime, openSession, images, repoRoot } = await setup({});

    openRuntime();

    expect(openSession).not.toHaveBeenCalled();
    expect(images).not.toHaveBeenCalled();
    expect(existsSync(path.join(repoRoot, '.jig'))).toBe(false);
  });

  it('logs the run and opens its sandbox over one console log', async () => {
    const { openRuntime, openSession, consoleLog } = await setup({});
    const { run } = openRuntime();

    unwrap(await run.sandbox.openScope(aRun(), new InMemoryRunStore(), undefined));

    expect(consoleLog).toHaveBeenCalledTimes(1);
    expect(openSession.mock.calls[0]?.[0].logger).toBe(run.log);
  });

  it('opens the sandbox with the config and environment the runtime was opened with', async () => {
    const sandboxImage = faker.word.noun();
    const { openRuntime, openSession, request } = await setup({ config: { sandboxImage } });

    unwrap(await openRuntime().run.sandbox.openScope(aRun(), new InMemoryRunStore(), undefined));

    expect(openSession.mock.calls[0]?.[0]).toMatchObject({
      config: request.config,
      environment: request.environment,
      imageName: sandboxImage,
    });
  });

  it('refuses a step whose agent has no credential in the environment it was opened with', async () => {
    const { openRuntime } = await setup({ environment: {} });

    expect(openRuntime().run.sandbox.checkCredentials().isErr()).toBe(true);
  });

  it('runs the engine under the settings resolved from the config it was opened with', async () => {
    const settings = runSettings({ maxStepRetries: faker.number.int({ min: 0, max: 5 }) });
    const resolve = vi.fn(() => settings);
    const { openRuntime, request } = await setup({ runSettings: resolve });

    const scope = unwrap(
      await openRuntime().run.sandbox.openScope(aRun(), new InMemoryRunStore(), undefined),
    );

    expect(resolve).toHaveBeenCalledWith(request.config);
    expect(scope.engineDependencies.settings).toBe(settings);
  });

  it('gives every run its own events, metrics and workspace over the shared console log', async () => {
    const { openRuntime, openSession } = await setup({});
    const { sandbox, records, log } = openRuntime().run;
    const firstRun = aRun();
    const secondRun = aRun();
    const firstRetries = faker.number.int({ min: 1, max: 3 });
    const secondRetries = firstRetries + faker.number.int({ min: 1, max: 3 });

    const first = unwrap(await sandbox.openScope(firstRun, new InMemoryRunStore(), undefined));
    const second = unwrap(await sandbox.openScope(secondRun, new InMemoryRunStore(), undefined));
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
    const { run } = openRuntime();

    const scope = unwrap(await run.sandbox.openScope(aRun(), new InMemoryRunStore(), undefined));

    expect(openSession.mock.calls[0]?.[1].agentCalls?.calls).toBe(scope.engineDependencies.calls);
    expect(run.jigVersion).toBe(jigVersion);
  });

  it("lets the run's telemetry hear the run's events until the scope is disposed", async () => {
    const { openRuntime } = await setup({});
    const heard: RunEvent[] = [];
    const telemetry = mock<RunTelemetry>({
      observer: {
        dispatch: (event: RunEvent, deliver: () => void) => {
          heard.push(event);
          deliver();
        },
      },
    });
    const run = aRun();
    const scope = unwrap(
      await openRuntime().run.sandbox.openScope(run, new InMemoryRunStore(), telemetry),
    );
    const event: RunEvent = { type: 'runResumed', runId: run.runId, phase: 'context' };

    scope.engineDependencies.events.publish(event);
    await scope.dispose();
    scope.engineDependencies.events.publish(event);

    expect(heard).toEqual([event]);
  });

  it.each([
    { type: 'runFinished', phase: 'done' },
    { type: 'runHalted', phase: 'designing' },
    { type: 'runFailed', phase: 'planning', reason: faker.lorem.sentence() },
    { type: 'runBlocked', phase: 'merging', reason: faker.lorem.sentence() },
  ] as const)(
    "exports the run's records, the last included, each in the span of the event it reports, through a run ending in $type",
    async (ending) => {
      const { openRuntime } = await setup({ logLevel: 'info' });
      const { observer, spans } = inMemoryTracing();
      const transport = new FakeLogTransport();
      const logs = logExport(transport, mock<WarningLog>());
      const run = aRun();
      const at: StepLocation = { phase: 'planning' };
      const scope = unwrap(
        await openRuntime().run.sandbox.openScope(run, new InMemoryRunStore(), {
          observer,
          logRecords: logs.records,
          shutdown: async () => {},
        }),
      );
      const { events } = scope.engineDependencies;

      events.publish({ type: 'runResumed', runId: run.runId, phase: 'planning' });
      events.publish({ type: 'stepStarted', runId: run.runId, at });
      events.publish({
        type: 'agentToolCall',
        runId: run.runId,
        role: 'planner',
        tool: faker.word.verb(),
        args: faker.lorem.word(),
      });
      events.publish({
        type: 'stepFinished',
        runId: run.runId,
        at,
        outcome: { type: 'featurePlanned', plan: aFeaturePlan() },
        durationMs: 1,
      });
      events.publish({ ...ending, runId: run.runId });
      await scope.dispose();
      transport.becomeReady();
      const closing = logs.close();
      transport.finishExporting();
      unwrap(await closing);

      const [step, runSpan] = spans().map(spanIdsOf);
      expect(transport.written.map(correlationOf)).toEqual([
        { event: 'runResumed', runId: run.runId, ...runSpan },
        { event: 'stepStarted', runId: run.runId, ...step },
        { event: 'agentToolCall', runId: run.runId, ...step },
        { event: 'stepFinished', runId: run.runId, ...step },
        { event: ending.type, runId: run.runId, ...runSpan },
      ]);
    },
  );

  it("launches an agent called in a step under that step's span", async () => {
    const { openRuntime, openSession } = await setup({});
    const { observer, spans } = inMemoryTracing();
    const run = aRun();
    const at: StepLocation = { phase: 'planning' };
    const scope = unwrap(
      await openRuntime().run.sandbox.openScope(run, new InMemoryRunStore(), {
        observer,
        logRecords: mock<LogRecordSink>(),
        shutdown: async () => {},
      }),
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

    expect(decodedContext(launched.env)).toEqual(identityOf(spans()[0]));
  });

  it('starts the sandbox with no trace context, and agents with no trace parent, when telemetry is off', async () => {
    const { openRuntime, openSession } = await setup({
      environment: {
        ANTHROPIC_API_KEY: faker.string.alphanumeric(20),
        TRACEPARENT: faker.string.uuid(),
      },
    });
    const { sandbox } = openRuntime().run;

    unwrap(await sandbox.openScope(aRun(), new InMemoryRunStore(), await sandbox.startTelemetry()));
    const options = sessionOptionsOf(openSession.mock.calls[0]);

    expect(options.traceContext).toBeUndefined();
    expect(options.credentials).not.toHaveProperty('TRACEPARENT');
    expect(options.agents.implementer.launch(undefined).env).toEqual({});
  });

  async function setup(input: {
    config?: Partial<JigConfig>;
    environment?: NodeJS.ProcessEnv;
    runSettings?: RunRuntimeWiring['runSettings'];
    logLevel?: string;
  }) {
    const repoRoot = await tempDirectory('jig-run-runtime-');
    const session = () => new FakeAgentSession(repoRoot);
    const openSession = vi.fn<RunRuntimeWiring['openSession']>(async () => Result.ok(session()));
    const images = vi.fn((): SandboxImages => mock<SandboxImages>());
    const consoleLog = vi.fn((): Logger => mock<Logger>());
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
      logLevel: input.logLevel ?? 'silent',
      consoleLog,
      images,
      openSession,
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

function aRun() {
  return { runId: runId(), baseBranch: faker.git.branch() };
}

function inMemoryTracing() {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  return {
    observer: new TracingObserver(provider.getTracer('test')),
    spans: () => exporter.getFinishedSpans(),
  };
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

function spanIdsOf(span: ReadableSpan) {
  const { traceId, spanId, traceFlags } = span.spanContext();
  return { trace_id: traceId, span_id: spanId, trace_flags: traceFlags };
}

function correlationOf(line: string) {
  const { event, runId, trace_id, span_id, trace_flags }: Record<string, unknown> =
    JSON.parse(line);
  return { event, runId, trace_id, span_id, trace_flags };
}

function identityOf(span: ReadableSpan) {
  const { traceId, spanId } = span.spanContext();
  return { traceId, spanId };
}
