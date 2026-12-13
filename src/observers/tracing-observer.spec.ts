import { faker } from '@faker-js/faker';
import {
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
import { isPanic, panic } from 'better-result';
import { describe, expect, it } from 'vitest';

import { aFeaturePlan, anImplementation, runId, sliceId } from '../../tests/support/builders.js';
import type { RunEvent, StepLocation } from '../domain/events.js';
import type { RunId } from '../domain/run-id.js';
import type { SliceStatus } from '../domain/slice.js';
import type { SpanIdentity } from '../ports/observability.js';
import { TracingObserver } from './tracing-observer.js';

describe('TracingObserver', () => {
  it('ends a halted run without marking it as an error', () => {
    const { observe, spans } = setup();
    const id = runId();
    observe({ type: 'runResumed', runId: id, phase: 'planning' });
    observe({ type: 'runHalted', runId: id, phase: 'designing' });
    expect(spans()).toEqual([
      expect.objectContaining({
        attributes: expect.objectContaining({ 'jig.phase.end': 'designing' }),
        status: { code: SpanStatusCode.UNSET },
      }),
    ]);
  });

  it('nests each step under the run, with its outcome', () => {
    const { observe, spans } = setup();
    const id = runId();

    observe({ type: 'runResumed', runId: id, phase: 'planning' });
    observe({ type: 'stepStarted', runId: id, at: { phase: 'planning' } });
    observe({
      type: 'stepFinished',
      runId: id,
      at: { phase: 'planning' },
      outcome: { type: 'featurePlanned', plan: aFeaturePlan() },
      durationMs: 1,
    });
    observe({ type: 'runFinished', runId: id, phase: 'done' });

    const [step, run] = spans();
    expect(run).toMatchObject({
      name: 'jig.run',
      attributes: { 'jig.run_id': id, 'jig.phase.end': 'done' },
    });
    expect(step).toMatchObject({
      name: 'jig.step planning',
      attributes: { 'jig.outcome': 'featurePlanned' },
    });
    expect(step.parentSpanContext?.spanId).toBe(run.spanContext().spanId);
  });

  it("puts an agent call's tokens and cost on the step it ran in", () => {
    const { observe, spans } = setup();
    const id = runId();
    const at: StepLocation = { phase: 'slices', sliceId: sliceId(), sliceStatus: 'pending' };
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

    expect(spans()[0].events[0]).toMatchObject({
      name: 'agent call',
      attributes: {
        'gen_ai.agent.name': 'implementer',
        'gen_ai.usage.input_tokens': input,
        'jig.usage.cost_usd': costUsd,
      },
    });
  });

  it('puts only the usage an agent reported on its call, a reported zero included', () => {
    const { observe, spans } = setup();
    const id = runId();
    const at = { phase: 'planning', sliceId: undefined, sliceStatus: undefined } as const;
    const output = faker.number.int({ min: 1, max: 5000 });

    observe({ type: 'stepStarted', runId: id, at });
    observe({ type: 'agentUsage', runId: id, role: 'planner', tokens: { input: 0, output } });
    observe({ type: 'stepFinished', runId: id, at, outcome: anImplementation(), durationMs: 1 });

    expect(spans()[0].events[0].attributes).toStrictEqual({
      'gen_ai.agent.name': 'planner',
      'gen_ai.usage.input_tokens': 0,
      'gen_ai.usage.output_tokens': output,
    });
  });

  it('ends every attempt of a retried step, marking the failed ones as errors', () => {
    const { observe, spans } = setup();
    const id = runId();
    const at: StepLocation = { phase: 'planning' };
    const reason = faker.lorem.sentence();

    observe({ type: 'runResumed', runId: id, phase: 'planning' });
    observe({ type: 'stepStarted', runId: id, at });
    observe({ type: 'stepFailed', runId: id, at, reason, durationMs: 1 });
    observe({ type: 'stepRetried', runId: id, at, attempt: 1, reason });
    observe({ type: 'stepStarted', runId: id, at });
    observe({
      type: 'stepFinished',
      runId: id,
      at,
      outcome: { type: 'featurePlanned', plan: aFeaturePlan() },
      durationMs: 1,
    });

    const [failed, succeeded] = spans();
    expect(failed.status).toEqual({ code: SpanStatusCode.ERROR, message: reason });
    expect(succeeded.attributes).toMatchObject({ 'jig.outcome': 'featurePlanned' });
  });

  it('ends the failed step of a blocked run before the run itself', () => {
    const { observe, spans } = setup();
    const id = runId();
    const reason = faker.lorem.sentence();

    observe({ type: 'runResumed', runId: id, phase: 'merging' });
    observe({ type: 'stepStarted', runId: id, at: { phase: 'merging' } });
    observe({ type: 'stepFailed', runId: id, at: { phase: 'merging' }, reason, durationMs: 1 });
    observe({ type: 'runBlocked', runId: id, phase: 'merging', reason });

    expect(spans().map((span) => span.name)).toEqual(['jig.step merging', 'jig.run']);
  });

  it('marks a blocked run as an error with the reason', () => {
    const { observe, spans } = setup();
    const reason = faker.lorem.sentence();
    const id = runId();

    observe({ type: 'runResumed', runId: id, phase: 'merging' });
    observe({ type: 'runBlocked', runId: id, phase: 'merging', reason });

    expect(spans()[0].status).toEqual({ code: SpanStatusCode.ERROR, message: reason });
  });

  it('ends a run that failed fatally as an error with the reason', () => {
    const { observe, spans } = setup();
    const reason = faker.lorem.sentence();
    const id = runId();

    observe({ type: 'runResumed', runId: id, phase: 'slices' });
    observe({ type: 'runFailed', runId: id, phase: 'slices', reason });

    expect(spans()[0]).toMatchObject({
      name: 'jig.run',
      status: { code: SpanStatusCode.ERROR, message: reason },
      attributes: { 'jig.phase.end': 'slices' },
    });
  });

  it('gives each step its own span as the context of the calls made in it, the same slice state again included', () => {
    const { observe, observer, spans } = setup();
    const id = runId();
    const slice = sliceId();
    const steps: StepLocation[] = [
      { phase: 'planning' },
      ...(['pending', 'in_review', 'pending'] satisfies SliceStatus[]).map(
        (sliceStatus): StepLocation => ({ phase: 'slices', sliceId: slice, sliceStatus }),
      ),
    ];

    observe({ type: 'runResumed', runId: id, phase: 'planning' });
    const contexts = steps.map((at) => {
      observe({ type: 'stepStarted', runId: id, at });
      const current = decoded(observer.currentTraceparent());
      observe(stepFinished(id, at));
      return current;
    });
    observe({ type: 'runFinished', runId: id, phase: 'done' });

    const exported = spans();
    expect(contexts).toEqual(exported.slice(0, steps.length).map(identityOf));
    expect(new Set(contexts.map((context) => context?.spanId)).size).toBe(steps.length);
    expect(new Set(contexts.map((context) => context?.traceId))).toEqual(
      new Set([exported[steps.length].spanContext().traceId]),
    );
  });

  it('gives a retried step a fresh span for its next attempt', () => {
    const { observe, observer, spans } = setup();
    const id = runId();
    const at: StepLocation = { phase: 'designing' };
    const reason = faker.lorem.sentence();

    observe({ type: 'runResumed', runId: id, phase: 'designing' });
    observe({ type: 'stepStarted', runId: id, at });
    const failedAttempt = decoded(observer.currentTraceparent());
    observe({ type: 'stepFailed', runId: id, at, reason, durationMs: 1 });
    observe({ type: 'stepRetried', runId: id, at, attempt: 1, reason });
    observe({ type: 'stepStarted', runId: id, at });
    const retriedAttempt = decoded(observer.currentTraceparent());
    observe(stepFinished(id, at));

    expect([failedAttempt, retriedAttempt]).toEqual(spans().map(identityOf));
    expect(retriedAttempt?.spanId).not.toBe(failedAttempt?.spanId);
  });

  it('offers no context before a step opens or once it has finished or failed', () => {
    const { observe, observer } = setup();
    const id = runId();
    const at: StepLocation = { phase: 'planning' };
    const outsideSteps: (string | undefined)[] = [];

    observe({ type: 'runResumed', runId: id, phase: 'planning' });
    outsideSteps.push(observer.currentTraceparent());
    observe({ type: 'stepStarted', runId: id, at });
    observe(stepFinished(id, at));
    outsideSteps.push(observer.currentTraceparent());
    observe({ type: 'stepStarted', runId: id, at });
    observe({ type: 'stepFailed', runId: id, at, reason: faker.lorem.sentence(), durationMs: 1 });
    outsideSteps.push(observer.currentTraceparent());

    expect(outsideSteps).toEqual([undefined, undefined, undefined]);
  });

  it('puts what the other observers record in the span its event belongs to, across resumed invocations and a retry', () => {
    const { observe, observer, spans } = setup();
    const id = runId();
    const slice = sliceId();
    const recorded: (SpanIdentity | undefined)[] = [];
    const betweenSteps: (SpanIdentity | undefined)[] = [];
    const record = () => void recorded.push(observer.currentLogSpan());
    const runStep = (at: StepLocation, ending: RunEvent) => {
      observe({ type: 'stepStarted', runId: id, at }, record);
      observe(ending, record);
      betweenSteps.push(observer.currentLogSpan());
    };
    const planning: StepLocation = { phase: 'planning' };
    const reason = faker.lorem.sentence();
    const sliceAt = (sliceStatus: SliceStatus): StepLocation => ({
      phase: 'slices',
      sliceId: slice,
      sliceStatus,
    });

    observe({ type: 'runResumed', runId: id, phase: 'planning' }, record);
    runStep(planning, { type: 'stepFailed', runId: id, at: planning, reason, durationMs: 1 });
    observe({ type: 'stepRetried', runId: id, at: planning, attempt: 1, reason }, record);
    runStep(planning, stepFinished(id, planning));
    observe({ type: 'runHalted', runId: id, phase: 'slices' }, record);
    observe({ type: 'runResumed', runId: id, phase: 'slices' }, record);
    runStep(sliceAt('pending'), stepFinished(id, sliceAt('pending')));
    runStep(sliceAt('in_review'), {
      type: 'stepFailed',
      runId: id,
      at: sliceAt('in_review'),
      reason,
      durationMs: 1,
    });
    runStep(sliceAt('pending'), stepFinished(id, sliceAt('pending')));
    observe({ type: 'runFinished', runId: id, phase: 'done' }, record);

    const [failedPlanning, retriedPlanning, firstRun, pending, inReview, pendingAgain, secondRun] =
      spans().map(logIdentityOf);
    expect(recorded).toEqual([
      firstRun,
      failedPlanning,
      failedPlanning,
      firstRun,
      retriedPlanning,
      retriedPlanning,
      firstRun,
      secondRun,
      pending,
      pending,
      inReview,
      inReview,
      pendingAgain,
      pendingAgain,
      secondRun,
    ]);
    expect(betweenSteps).toEqual([firstRun, firstRun, secondRun, secondRun, secondRun]);
    expect(new Set(spans().map((span) => span.spanContext().spanId)).size).toBe(7);
  });

  it('ends the span an event closes, and stops offering it, even when another observer panics hearing it', () => {
    const { observe, observer, spans } = setup();
    const id = runId();
    const at: StepLocation = { phase: 'designing' };
    const panicking = () => panic(faker.lorem.sentence());
    observe({ type: 'runResumed', runId: id, phase: 'designing' });
    observe({ type: 'stepStarted', runId: id, at });

    const stepPanic = captured(() =>
      observe(
        { type: 'stepFinished', runId: id, at, outcome: anImplementation(), durationMs: 1 },
        panicking,
      ),
    );
    const afterStep = {
      traceparent: observer.currentTraceparent(),
      logSpan: observer.currentLogSpan(),
    };
    const runPanic = captured(() =>
      observe({ type: 'runFinished', runId: id, phase: 'done' }, panicking),
    );

    const [step, run] = spans();
    expect([isPanic(stepPanic), isPanic(runPanic)]).toEqual([true, true]);
    expect([step.name, run.name]).toEqual(['jig.step designing', 'jig.run']);
    expect(afterStep).toEqual({ traceparent: undefined, logSpan: logIdentityOf(run) });
    expect(observer.currentLogSpan()).toBeUndefined();
  });

  function setup() {
    const exporter = new InMemorySpanExporter();
    const provider = new BasicTracerProvider({
      spanProcessors: [new SimpleSpanProcessor(exporter)],
    });
    const observer = new TracingObserver(provider.getTracer('test'));
    return {
      observer,
      observe: (event: RunEvent, deliver: () => void = () => {}) =>
        observer.dispatch(event, deliver),
      spans: () => exporter.getFinishedSpans(),
    };
  }
});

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

function logIdentityOf(span: ReadableSpan): SpanIdentity {
  const { traceId, spanId, traceFlags } = span.spanContext();
  return { traceId, spanId, traceFlags };
}

function captured(act: () => void): unknown {
  try {
    act();
  } catch (error) {
    return error;
  }
  return undefined;
}

function identityOf(span: ReadableSpan): Pick<SpanContext, 'traceId' | 'spanId'> {
  const { traceId, spanId } = span.spanContext();
  return { traceId, spanId };
}
