import {
  type Attributes,
  context,
  defaultTextMapSetter,
  ROOT_CONTEXT,
  type Span,
  SpanStatusCode,
  trace,
  type Tracer,
} from '@opentelemetry/api';
import { TRACE_PARENT_HEADER, W3CTraceContextPropagator } from '@opentelemetry/core';

import type { RunEvent, StepLocation } from '../domain/events.js';
import type {
  CurrentLogContext,
  CurrentTraceContext,
  RunEventScope,
  SpanIdentity,
} from '../ports/observability.js';

/**
 * Turns run events into a trace: one span per invocation of a run, one child span per step, with
 * agent token usage and cost on the step it belongs to, named after OpenTelemetry's GenAI
 * conventions where one exists. A span opens before the other observers hear the event that
 * starts it and ends after they hear the one that ends it, however they fail, so their records
 * fall inside it. The open spans are held here rather than made active, so a context is read from
 * them alone.
 */
export class TracingObserver implements RunEventScope, CurrentTraceContext, CurrentLogContext {
  private runSpan?: Span;

  private stepSpan?: Span;

  constructor(private readonly tracer: Tracer) {}

  dispatch(event: RunEvent, deliver: () => void): void {
    this.open(event);
    try {
      deliver();
    } finally {
      this.close(event);
    }
  }

  private open(event: RunEvent): void {
    switch (event.type) {
      case 'runResumed':
        this.runSpan = this.tracer.startSpan('jig.run', {
          attributes: { 'jig.run_id': event.runId, 'jig.phase.start': event.phase },
        });
        return;
      case 'stepStarted':
        return this.startStep(event.at);
      case 'agentUsage':
        return this.recordAgentUsage(event);
      case 'stepRetried':
        this.runSpan?.addEvent('retry', {
          'jig.retry.attempt': event.attempt,
          'jig.retry.reason': event.reason,
        });
        return;
      default:
        return;
    }
  }

  private startStep(at: StepLocation): void {
    this.stepSpan = this.tracer.startSpan(
      stepName(at),
      { attributes: locationAttributes(at) },
      this.runSpan ? trace.setSpan(context.active(), this.runSpan) : undefined,
    );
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

  private close(event: RunEvent): void {
    switch (event.type) {
      case 'stepFailed':
        this.stepSpan?.setStatus({ code: SpanStatusCode.ERROR, message: event.reason });
        return this.endStep();
      case 'stepFinished':
        this.stepSpan?.setAttribute('jig.outcome', event.outcome.type);
        return this.endStep();
      case 'runBlocked':
      case 'runFailed':
        this.runSpan?.setStatus({ code: SpanStatusCode.ERROR, message: event.reason });
        return this.endRun(event.phase);
      case 'runHalted':
      case 'runFinished':
        return this.endRun(event.phase);
      default:
        return;
    }
  }

  private endStep(): void {
    this.stepSpan?.end();
    this.stepSpan = undefined;
  }

  private endRun(phase: string): void {
    this.runSpan?.setAttribute('jig.phase.end', phase);
    this.runSpan?.end();
    this.runSpan = undefined;
  }

  currentTraceparent(): string | undefined {
    if (!this.stepSpan) return undefined;
    const carrier: Record<string, string> = {};
    propagator.inject(trace.setSpan(ROOT_CONTEXT, this.stepSpan), carrier, defaultTextMapSetter);
    return carrier[TRACE_PARENT_HEADER];
  }

  currentLogSpan(): SpanIdentity | undefined {
    const span = this.stepSpan ?? this.runSpan;
    if (!span) return undefined;
    const { traceId, spanId, traceFlags } = span.spanContext();
    return { traceId, spanId, traceFlags };
  }
}

function stepName(at: StepLocation): string {
  return at.sliceId !== undefined ? `jig.step ${at.sliceStatus}` : `jig.step ${at.phase}`;
}

function locationAttributes(at: StepLocation): Attributes {
  return {
    'jig.phase': at.phase,
    ...(at.sliceId !== undefined
      ? { 'jig.slice.id': at.sliceId, 'jig.slice.status': at.sliceStatus }
      : {}),
  };
}

/** Only what the agent reported: a count it left out is not an observed zero. */
function reportedAttributes(values: Record<string, number | undefined>): Attributes {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
}

/** Writes a step's context as the W3C `traceparent` an agent call joins. */
const propagator = new W3CTraceContextPropagator();
