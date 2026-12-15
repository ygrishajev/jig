import { faker } from '@faker-js/faker';
import {
  type Context,
  defaultTextMapGetter,
  ROOT_CONTEXT,
  type SpanContext,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  type ReadableSpan,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { panic } from 'better-result';
import { describe, expect, it } from 'vitest';

import {
  aFeaturePlan,
  anImplementation,
  aSliceStepLocation,
  runId,
  sliceId,
} from '../../tests/support/builders.js';
import type { RunEvent, StepLocation } from '../domain/events.js';
import type { RunId } from '../domain/run-id.js';
import type { SliceStatus } from '../domain/slice.js';
import { TracingObserver } from './tracing-observer.js';

describe('TracingObserver', () => {
  it('ends a run in which no step ran as its only span, without marking a halt as an error', () => {
    const { observe, spans } = setup();
    const id = runId();
    observe({ type: 'runResumed', runId: id, phase: 'planning' });
    observe({ type: 'runHalted', runId: id, phase: 'designing' });
    expect(spans()).toEqual([
      expect.objectContaining({
        name: 'jig.run',
        attributes: {
          'jig.run_id': id,
          'jig.phase.start': 'planning',
          'jig.phase.end': 'designing',
        },
        status: { code: SpanStatusCode.UNSET },
      }),
    ]);
  });

  it('keeps consecutive steps of one stage in the stage span the first of them opened', () => {
    const { observe, spans, spanNamed } = setup();
    const id = runId();

    observe({ type: 'runResumed', runId: id, phase: 'context' });
    runStep(observe, id, { phase: 'context' });
    runStep(observe, id, { phase: 'planning' });
    observe({ type: 'runFinished', runId: id, phase: 'done' });

    const stage = spanNamed('jig.stage planning');
    expect(spans().map((span) => span.name)).toEqual([
      'jig.step context',
      'jig.step planning',
      'jig.stage planning',
      'jig.run',
    ]);
    expect([
      parentOf(spanNamed('jig.step context')),
      parentOf(spanNamed('jig.step planning')),
    ]).toEqual([stage.spanContext().spanId, stage.spanContext().spanId]);
  });

  it('nests each stage under the run, each slice under implementing and each step under its stage or slice', () => {
    const { observe, spans, spanNamed } = setup();
    const id = runId();
    const at = aSliceStepLocation();

    observe({ type: 'runResumed', runId: id, phase: 'planning' });
    runStep(observe, id, { phase: 'planning' });
    runStep(observe, id, at);
    runStep(observe, id, { phase: 'describing' });
    observe({ type: 'runFinished', runId: id, phase: 'done' });

    const run = spanNamed('jig.run');
    const planning = spanNamed('jig.stage planning');
    const implementing = spanNamed('jig.stage implementing');
    const delivering = spanNamed('jig.stage delivering');
    const slice = spanNamed(`jig.slice ${at.sliceId}`);
    expect(spans().map((span) => span.name)).toEqual([
      'jig.step planning',
      'jig.stage planning',
      'jig.step implement',
      `jig.slice ${at.sliceId}`,
      'jig.stage implementing',
      'jig.step describing',
      'jig.stage delivering',
      'jig.run',
    ]);
    expect([planning, implementing, delivering].map((stage) => stage.attributes)).toEqual([
      { 'jig.stage': 'planning' },
      { 'jig.stage': 'implementing' },
      { 'jig.stage': 'delivering' },
    ]);
    expect([planning, implementing, delivering].map(parentOf)).toEqual(
      Array(3).fill(run.spanContext().spanId),
    );
    expect(parentOf(slice)).toBe(implementing.spanContext().spanId);
    expect(slice.attributes).toEqual({ 'jig.slice.id': at.sliceId });
    expect(parentOf(spanNamed('jig.step planning'))).toBe(planning.spanContext().spanId);
    expect(parentOf(spanNamed('jig.step implement'))).toBe(slice.spanContext().spanId);
    expect(parentOf(spanNamed('jig.step describing'))).toBe(delivering.spanContext().spanId);
    expect(spanNamed('jig.step planning').attributes).toStrictEqual({
      'jig.phase': 'planning',
      'jig.outcome': 'featurePlanned',
    });
    expect(spanNamed('jig.step implement').attributes).toStrictEqual({
      'jig.phase': at.phase,
      'jig.slice.id': at.sliceId,
      'jig.slice.status': at.sliceStatus,
      'jig.slice.attempt': at.sliceAttempt,
      'jig.outcome': 'featurePlanned',
    });
  });

  it('puts a step outside every stage directly under the run, ending the stage it left', () => {
    const { observe, spans, spanNamed } = setup();
    const id = runId();

    observe({ type: 'runResumed', runId: id, phase: 'planning' });
    runStep(observe, id, { phase: 'planning' });
    runStep(observe, id, { phase: 'paused' });
    observe({ type: 'runHalted', runId: id, phase: 'paused' });

    expect(spans().map((span) => span.name)).toEqual([
      'jig.step planning',
      'jig.stage planning',
      'jig.step paused',
      'jig.run',
    ]);
    expect(parentOf(spanNamed('jig.step paused'))).toBe(spanNamed('jig.run').spanContext().spanId);
  });

  it('gives each slice its own span under implementing, ending one before the next opens or a step outside any slice starts', () => {
    const { observe, spans, spanNamed } = setup();
    const id = runId();
    const [first, second] = [aSliceStepLocation(), aSliceStepLocation()];

    observe({ type: 'runResumed', runId: id, phase: 'slices' });
    runStep(observe, id, first);
    runStep(observe, id, second);
    runStep(observe, id, { phase: 'slices' });
    observe({ type: 'runFinished', runId: id, phase: 'done' });

    const implementing = spanNamed('jig.stage implementing').spanContext().spanId;
    const [firstSlice, secondSlice] = [first, second].map(({ sliceId: slice }) =>
      spanNamed(`jig.slice ${slice}`),
    );
    expect([firstSlice, secondSlice].map(parentOf)).toEqual([implementing, implementing]);
    expect(parentOf(spanNamed('jig.step slices'))).toBe(implementing);
    expect(spans().map((span) => span.name)).toEqual([
      'jig.step implement',
      `jig.slice ${first.sliceId}`,
      'jig.step implement',
      `jig.slice ${second.sliceId}`,
      'jig.step slices',
      'jig.stage implementing',
      'jig.run',
    ]);
  });

  it("keeps a slice sent back in its one slice span, marking each step with the slice's attempt", () => {
    const { observe, spans, stepSpans } = setup();
    const id = runId();
    const slice = sliceId();
    const attempt = faker.number.int({ min: 1, max: 9 });

    observe({ type: 'runResumed', runId: id, phase: 'slices' });
    runStep(observe, id, aSliceStepLocation({ sliceId: slice, sliceAttempt: attempt }));
    runStep(
      observe,
      id,
      aSliceStepLocation({ sliceId: slice, sliceStatus: 'verifying', sliceAttempt: attempt }),
    );
    runStep(observe, id, aSliceStepLocation({ sliceId: slice, sliceAttempt: attempt + 1 }));
    observe({ type: 'runFinished', runId: id, phase: 'done' });

    const sliceSpans = spans().filter((span) => span.name === `jig.slice ${slice}`);
    expect(sliceSpans).toHaveLength(1);
    expect(stepSpans()).toMatchObject([
      { name: 'jig.step implement', attributes: { 'jig.slice.attempt': attempt } },
      { name: 'jig.step verify', attributes: { 'jig.slice.attempt': attempt } },
      { name: 'jig.step implement', attributes: { 'jig.slice.attempt': attempt + 1 } },
    ]);
    expect(stepSpans().map(parentOf)).toEqual(Array(3).fill(sliceSpans[0].spanContext().spanId));
  });

  it.each([
    [
      'finishes',
      (id: RunId): RunEvent => ({
        type: 'runFinished',
        runId: id,
        phase: 'slices',
      }),
      false,
    ],
    ['halts', (id: RunId): RunEvent => ({ type: 'runHalted', runId: id, phase: 'slices' }), false],
    [
      'blocks',
      (id: RunId, reason: string): RunEvent => ({
        type: 'runBlocked',
        runId: id,
        phase: 'slices',
        reason,
      }),
      true,
    ],
    [
      'fails',
      (id: RunId, reason: string): RunEvent => ({
        type: 'runFailed',
        runId: id,
        phase: 'slices',
        reason,
      }),
      true,
    ],
  ])(
    'ends the open slice, stage and run innermost first when the run %s, marking only them when it went wrong',
    (_ending, ending, wentWrong) => {
      const { observe, spans } = setup();
      const id = runId();
      const reason = faker.lorem.sentence();
      const stepFailure = faker.lorem.sentence();
      const [completed, open] = [aSliceStepLocation(), aSliceStepLocation()];

      observe({ type: 'runResumed', runId: id, phase: 'planning' });
      runStep(observe, id, { phase: 'planning' });
      runStep(observe, id, completed);
      observe({ type: 'stepStarted', runId: id, at: open });
      observe({ type: 'stepFailed', runId: id, at: open, reason: stepFailure, durationMs: 1 });
      observe(ending(id, reason));

      const failed = { code: SpanStatusCode.ERROR, message: reason };
      const unset = { code: SpanStatusCode.UNSET };
      expect(spans().map(({ name, status }) => ({ name, status }))).toEqual([
        { name: 'jig.step planning', status: unset },
        { name: 'jig.stage planning', status: unset },
        { name: 'jig.step implement', status: unset },
        { name: `jig.slice ${completed.sliceId}`, status: unset },
        {
          name: 'jig.step implement',
          status: { code: SpanStatusCode.ERROR, message: stepFailure },
        },
        { name: `jig.slice ${open.sliceId}`, status: wentWrong ? failed : unset },
        { name: 'jig.stage implementing', status: wentWrong ? failed : unset },
        { name: 'jig.run', status: wentWrong ? failed : unset },
      ]);
      expect(spans().at(-1)?.attributes).toMatchObject({ 'jig.phase.end': 'slices' });
    },
  );

  it('ends and marks a step still open when the run fails, before its slice', () => {
    const { observe, observer, spans } = setup();
    const id = runId();
    const at = aSliceStepLocation();
    const reason = faker.lorem.sentence();

    observe({ type: 'runResumed', runId: id, phase: 'slices' });
    observe({ type: 'stepStarted', runId: id, at });
    observe({ type: 'runFailed', runId: id, phase: 'slices', reason });

    expect(spans().map(({ name, status }) => ({ name, status }))).toEqual(
      ['jig.step implement', `jig.slice ${at.sliceId}`, 'jig.stage implementing', 'jig.run'].map(
        (name) => ({ name, status: { code: SpanStatusCode.ERROR, message: reason } }),
      ),
    );
    expect(observer.currentTraceparent()).toBeUndefined();
  });

  it("puts an agent call's tokens and cost on the step it ran in", () => {
    const { observe, stepSpans } = setup();
    const id = runId();
    const at = aSliceStepLocation();
    const input = faker.number.int({ min: 1, max: 9999 });
    const costUsd = faker.number.float({ min: 0.01, max: 1, fractionDigits: 4 });

    observe({ type: 'runResumed', runId: id, phase: 'slices' });
    observe({ type: 'stepStarted', runId: id, at });
    observe({
      type: 'agentUsage',
      runId: id,
      role: 'implementer',
      costUsd,
      tokens: { input, output: 1, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
    });
    observe({
      type: 'stepFinished',
      runId: id,
      at,
      outcome: anImplementation(),
      durationMs: 1,
    });

    expect(stepSpans()[0].events).toMatchObject([
      {
        name: 'agent call',
        attributes: {
          'gen_ai.agent.name': 'implementer',
          'gen_ai.usage.input_tokens': input,
          'jig.usage.cost_usd': costUsd,
        },
      },
    ]);
  });

  it('puts only the usage an agent reported on its call, a reported zero included', () => {
    const { observe, stepSpans } = setup();
    const id = runId();
    const at = { phase: 'planning', sliceId: undefined, sliceStatus: undefined } as const;
    const output = faker.number.int({ min: 1, max: 5000 });

    observe({ type: 'stepStarted', runId: id, at });
    observe({ type: 'agentUsage', runId: id, role: 'planner', tokens: { input: 0, output } });
    observe({ type: 'stepFinished', runId: id, at, outcome: anImplementation(), durationMs: 1 });

    expect(stepSpans()[0].events[0].attributes).toStrictEqual({
      'gen_ai.agent.name': 'planner',
      'gen_ai.usage.input_tokens': 0,
      'gen_ai.usage.output_tokens': output,
    });
  });

  it('ends every attempt of a retried step, marking the failed ones as errors and the retry on the run', () => {
    const { observe, stepSpans, spanNamed } = setup();
    const id = runId();
    const at: StepLocation = { phase: 'planning' };
    const [failure, retryReason] = [faker.lorem.sentence(), faker.lorem.sentence()];
    const attempt = faker.number.int({ min: 1, max: 5 });

    observe({ type: 'runResumed', runId: id, phase: 'planning' });
    observe({ type: 'stepStarted', runId: id, at });
    observe({ type: 'stepFailed', runId: id, at, reason: failure, durationMs: 1 });
    observe({ type: 'stepRetried', runId: id, at, attempt, reason: retryReason });
    observe(stepStarted(id, at));
    observe(stepFinished(id, at));
    observe({ type: 'runFinished', runId: id, phase: 'done' });

    const [failed, succeeded] = stepSpans();
    expect(failed.status).toEqual({ code: SpanStatusCode.ERROR, message: failure });
    expect(succeeded.attributes).toMatchObject({ 'jig.outcome': 'featurePlanned' });
    expect(spanNamed('jig.run').events).toMatchObject([
      {
        name: 'retry',
        attributes: { 'jig.retry.attempt': attempt, 'jig.retry.reason': retryReason },
      },
    ]);
  });

  it('gives each step its own span as the context of the calls made in it, the same slice state again included', () => {
    const { observe, observer, stepSpans, spanNamed } = setup();
    const id = runId();
    const slice = sliceId();
    const steps: StepLocation[] = [
      { phase: 'planning' },
      ...(['pending', 'in_review', 'pending'] satisfies SliceStatus[]).map((sliceStatus, index) =>
        aSliceStepLocation({ sliceId: slice, sliceStatus, sliceAttempt: index + 1 }),
      ),
    ];

    observe({ type: 'runResumed', runId: id, phase: 'planning' });
    const contexts = steps.map((at) => {
      observe(stepStarted(id, at));
      const current = decoded(observer.currentTraceparent());
      observe(stepFinished(id, at));
      return current;
    });
    observe({ type: 'runFinished', runId: id, phase: 'done' });

    expect(contexts).toEqual(stepSpans().map(identityOf));
    expect(new Set(contexts.map((context) => context?.spanId)).size).toBe(steps.length);
    expect(new Set(contexts.map((context) => context?.traceId))).toEqual(
      new Set([spanNamed('jig.run').spanContext().traceId]),
    );
  });

  it('gives a retried step a fresh span for its next attempt', () => {
    const { observe, observer, stepSpans } = setup();
    const id = runId();
    const at: StepLocation = { phase: 'designing' };
    const reason = faker.lorem.sentence();

    observe({ type: 'runResumed', runId: id, phase: 'designing' });
    observe(stepStarted(id, at));
    const failedAttempt = decoded(observer.currentTraceparent());
    observe({ type: 'stepFailed', runId: id, at, reason, durationMs: 1 });
    observe({ type: 'stepRetried', runId: id, at, attempt: 1, reason });
    observe(stepStarted(id, at));
    const retriedAttempt = decoded(observer.currentTraceparent());
    observe(stepFinished(id, at));

    expect([failedAttempt, retriedAttempt]).toEqual(stepSpans().map(identityOf));
    expect(retriedAttempt?.spanId).not.toBe(failedAttempt?.spanId);
  });

  it('offers no context before a step opens or once it has finished or failed, and records no usage or retry outside one', () => {
    const { observe, observer, spans } = setup();
    const id = runId();
    const at = aSliceStepLocation();
    const outsideSteps: (string | undefined)[] = [];

    observe({ type: 'stepRetried', runId: id, at, attempt: 1, reason: faker.lorem.sentence() });
    observe({ type: 'runResumed', runId: id, phase: 'slices' });
    observe({
      type: 'agentUsage',
      runId: id,
      role: 'implementer',
      tokens: { input: 1, output: 1 },
    });
    outsideSteps.push(observer.currentTraceparent());
    observe(stepStarted(id, at));
    observe(stepFinished(id, at));
    outsideSteps.push(observer.currentTraceparent());
    observe(stepStarted(id, at));
    observe({ type: 'stepFailed', runId: id, at, reason: faker.lorem.sentence(), durationMs: 1 });
    outsideSteps.push(observer.currentTraceparent());
    observe({ type: 'runFinished', runId: id, phase: 'slices' });
    outsideSteps.push(observer.currentTraceparent());

    expect(outsideSteps).toEqual([undefined, undefined, undefined, undefined]);
    expect(spans().flatMap((span) => span.events)).toEqual([]);
  });

  it('joins each log record to the span its event opened or ended, else the innermost open span', () => {
    const { observe, observer, spans } = setup();
    const id = runId();
    const slice = sliceId();
    const at: StepLocation = {
      phase: 'slices',
      sliceId: slice,
      sliceStatus: 'pending',
      sliceAttempt: 1,
    };
    const events: RunEvent[] = [
      { type: 'runResumed', runId: id, phase: 'slices' },
      { type: 'stepStarted', runId: id, at },
      { type: 'agentMessage', runId: id, role: 'implementer', text: faker.lorem.sentence() },
      stepFinished(id, at),
      { type: 'sliceStatusChanged', runId: id, sliceId: slice, from: 'pending', to: 'in_review' },
      { type: 'runFailed', runId: id, phase: 'slices', reason: faker.lorem.sentence() },
    ];

    const beforeRun = observer.currentLogContext();
    const joined = events.map((event) => {
      observe(event);
      return spanIdOf(observer.currentLogContext());
    });
    observer.forgetRun();

    const spanNamed = (name: string) =>
      spans()
        .find((span) => span.name.startsWith(name))
        ?.spanContext().spanId;
    const [run, step, sliceSpan] = [
      spanNamed('jig.run'),
      spanNamed('jig.step '),
      spanNamed(`jig.slice ${slice}`),
    ];
    expect(beforeRun).toBe(ROOT_CONTEXT);
    expect(joined).toEqual([run, step, step, step, sliceSpan, run]);
    expect(spanIdOf(observer.currentLogContext())).toBeUndefined();
  });

  function setup() {
    const exporter = new InMemorySpanExporter();
    const provider = new BasicTracerProvider({
      spanProcessors: [new SimpleSpanProcessor(exporter)],
    });
    const observer = new TracingObserver(provider.getTracer('test'));
    const spans = () => exporter.getFinishedSpans();
    return {
      observer,
      observe: (event: RunEvent) => observer.handle(event),
      spans,
      stepSpans: () => spans().filter((span) => span.name.startsWith('jig.step ')),
      spanNamed: (name: string) => {
        const found = spans().find((span) => span.name === name);
        if (!found) panic(`No span named ${name} was exported`);
        return found;
      },
    };
  }
});

function runStep(observe: (event: RunEvent) => void, id: RunId, at: StepLocation): void {
  observe(stepStarted(id, at));
  observe(stepFinished(id, at));
}

function stepStarted(id: RunId, at: StepLocation): RunEvent {
  return { type: 'stepStarted', runId: id, at };
}

function parentOf(span: ReadableSpan): string | undefined {
  return span.parentSpanContext?.spanId;
}

function stepFinished(id: RunId, at: StepLocation): RunEvent {
  return {
    type: 'stepFinished',
    runId: id,
    at,
    outcome: { type: 'featurePlanned', plan: aFeaturePlan() },
    durationMs: 1,
  };
}

function decoded(
  traceparent: string | undefined,
): Pick<SpanContext, 'traceId' | 'spanId'> | undefined {
  if (traceparent === undefined) return undefined;
  const extracted = new W3CTraceContextPropagator().extract(
    ROOT_CONTEXT,
    { traceparent },
    defaultTextMapGetter,
  );
  const context = trace.getSpanContext(extracted);
  return context && { traceId: context.traceId, spanId: context.spanId };
}

function spanIdOf(context: Context): string | undefined {
  return trace.getSpanContext(context)?.spanId;
}

function identityOf(span: ReadableSpan): Pick<SpanContext, 'traceId' | 'spanId'> {
  const { traceId, spanId } = span.spanContext();
  return { traceId, spanId };
}
