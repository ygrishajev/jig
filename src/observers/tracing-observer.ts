import {
  type Attributes,
  type Context,
  defaultTextMapSetter,
  ROOT_CONTEXT,
  type Span,
  type SpanStatus,
  SpanStatusCode,
  trace,
  type Tracer,
} from '@opentelemetry/api';
import { TRACE_PARENT_HEADER, W3CTraceContextPropagator } from '@opentelemetry/core';

import type { RunEvent, StepLocation } from '../domain/events.js';
import { type RunPhase, type RunStage, runStageOf } from '../domain/run-state.js';
import { sliceAction } from '../domain/slice.js';
import type { RunTracing } from '../ports/observability.js';

/**
 * Turns run events into a trace: one span per invocation of a run, a span per stage of the run
 * inside it, a span per slice inside the implementing stage, and a span per step beneath the
 * stage or slice it ran in, with agent token usage and cost on the step it belongs to, named
 * after OpenTelemetry's GenAI conventions where one exists. A stage or slice span opens with its
 * first step and stays open until a step outside it starts or the run ends. The open spans are
 * held here rather than made active, so every parent is passed explicitly and the agent's context
 * is read from the open step's span alone. A log record joins the span its event opened or ended,
 * otherwise the innermost open span: the step's, the slice's, the stage's or the run's.
 */
export class TracingObserver implements RunTracing {
  private runSpan?: Span;

  private stage?: { name: RunStage; span: Span };

  private slice?: { id: string; span: Span };

  private stepSpan?: Span;

  /** The span the event being handled ended, kept until the next event so the record of its end joins it. */
  private endedSpan?: Span;

  constructor(private readonly tracer: Tracer) {}

  handle(event: RunEvent): void {
    this.endedSpan = undefined;
    switch (event.type) {
      case 'stepStarted':
        return this.startStep(event.at);
      case 'agentUsage':
        return this.recordAgentUsage(event);
      case 'stepFailed':
        return this.endStep({ code: SpanStatusCode.ERROR, message: event.reason });
      case 'stepRetried':
        this.runSpan?.addEvent('retry', {
          'jig.retry.attempt': event.attempt,
          'jig.retry.reason': event.reason,
        });
        return;
      case 'stepFinished':
        this.stepSpan?.setAttribute('jig.outcome', event.outcome.type);
        return this.endStep();
      default:
        return this.handleRunLifecycle(event);
    }
  }

  private startStep(at: StepLocation): void {
    this.stepSpan = this.startChild(stepName(at), stepAttributes(at), this.enclosingSpanOf(at));
  }

  private startChild(name: string, attributes: Attributes, parent: Span | undefined): Span {
    return this.tracer.startSpan(name, { attributes }, childContextOf(parent));
  }

  /** The span a step at `at` belongs under, ending the stage or slice it leaves and opening the ones it enters. */
  private enclosingSpanOf(at: StepLocation): Span | undefined {
    this.enterStage(runStageOf(at.phase));
    this.enterSlice(at.sliceId);
    return this.slice?.span ?? this.stage?.span ?? this.runSpan;
  }

  private enterStage(stage: RunStage | undefined): void {
    if (this.stage?.name === stage) return;
    this.endStage();
    if (stage === undefined) return;
    const span = this.startChild(`jig.stage ${stage}`, { 'jig.stage': stage }, this.runSpan);
    this.stage = { name: stage, span };
  }

  private endStage(status?: SpanStatus): void {
    this.endSlice(status);
    endSpan(this.stage?.span, status);
    this.stage = undefined;
  }

  private endSlice(status?: SpanStatus): void {
    endSpan(this.slice?.span, status);
    this.slice = undefined;
  }

  private enterSlice(sliceId: string | undefined): void {
    if (this.slice?.id === sliceId) return;
    this.endSlice();
    if (sliceId === undefined) return;
    const span = this.startChild(
      `jig.slice ${sliceId}`,
      { 'jig.slice.id': sliceId },
      this.stage?.span ?? this.runSpan,
    );
    this.slice = { id: sliceId, span };
  }

  private recordAgentUsage({
    role,
    tokens,
    costUsd,
  }: Extract<RunEvent, { type: 'agentUsage' }>): void {
    this.stepSpan?.addEvent('agent call', {
      'gen_ai.agent.name': role,
      ...reportedAttributes({
        'gen_ai.usage.input_tokens': tokens.input,
        'gen_ai.usage.output_tokens': tokens.output,
        'jig.usage.cache_read_tokens': tokens.cacheRead,
        'jig.usage.cache_write_tokens': tokens.cacheWrite,
        'jig.usage.reasoning_tokens': tokens.reasoning,
        'jig.usage.cost_usd': costUsd,
      }),
    });
  }

  private endStep(status?: SpanStatus): void {
    endSpan(this.stepSpan, status);
    this.endedSpan = this.stepSpan;
    this.stepSpan = undefined;
  }

  private handleRunLifecycle(event: RunEvent): void {
    switch (event.type) {
      case 'runResumed':
        this.runSpan = this.startChild(
          'jig.run',
          { 'jig.run_id': event.runId, 'jig.phase.start': event.phase },
          undefined,
        );
        return;
      case 'runBlocked':
      case 'runFailed':
        return this.endRun(event.phase, { code: SpanStatusCode.ERROR, message: event.reason });
      case 'runHalted':
      case 'runFinished':
        return this.endRun(event.phase);
    }
  }

  /** Ends the open step, slice, stage and run, innermost first, giving each still open `status`. */
  private endRun(phase: RunPhase, status?: SpanStatus): void {
    this.endStep(status);
    this.endStage(status);
    this.runSpan?.setAttribute('jig.phase.end', phase);
    endSpan(this.runSpan, status);
    this.endedSpan = this.runSpan;
    this.runSpan = undefined;
  }

  currentLogContext(): Context {
    return childContextOf(
      this.endedSpan ?? this.stepSpan ?? this.slice?.span ?? this.stage?.span ?? this.runSpan,
    );
  }

  forgetRun(): void {
    this.endedSpan = undefined;
    this.stepSpan = undefined;
    this.slice = undefined;
    this.stage = undefined;
    this.runSpan = undefined;
  }

  currentTraceparent(): string | undefined {
    if (!this.stepSpan) return undefined;
    const carrier: Record<string, string> = {};
    propagator.inject(childContextOf(this.stepSpan), carrier, defaultTextMapSetter);
    return carrier[TRACE_PARENT_HEADER];
  }
}

function stepName(at: StepLocation): string {
  const action = at.sliceId === undefined ? undefined : sliceAction(at.sliceStatus);
  return `jig.step ${action ?? at.phase}`;
}

function stepAttributes(at: StepLocation): Attributes {
  return {
    'jig.phase': at.phase,
    ...(at.sliceId !== undefined
      ? {
          'jig.slice.id': at.sliceId,
          'jig.slice.status': at.sliceStatus,
          'jig.slice.attempt': at.sliceAttempt,
        }
      : {}),
  };
}

/** A context whose only span is `parent`; a span with no parent starts a trace of its own. */
function childContextOf(parent: Span | undefined): Context {
  return parent ? trace.setSpan(ROOT_CONTEXT, parent) : ROOT_CONTEXT;
}

function endSpan(span: Span | undefined, status: SpanStatus | undefined): void {
  if (status) span?.setStatus(status);
  span?.end();
}

/** Only what the agent reported: a count it left out is not an observed zero. */
function reportedAttributes(values: Record<string, number | undefined>): Attributes {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
}

/** Writes a step's context as the W3C `traceparent` an agent call joins. */
const propagator = new W3CTraceContextPropagator();
