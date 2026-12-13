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
import type { CurrentTraceContext, RunEventObserver } from '../ports/observability.js';

/**
 * Turns run events into a trace: one span per invocation of a run, one child span per step, with
 * agent token usage and cost on the step it belongs to, named after OpenTelemetry's GenAI
 * conventions where one exists. The open step's span is held here rather than made active, so its
 * context is read from that span alone.
 */
export class TracingObserver implements RunEventObserver, CurrentTraceContext {
  private runSpan?: Span;

  private stepSpan?: Span;

  constructor(private readonly tracer: Tracer) {}

  handle(event: RunEvent): void {
    switch (event.type) {
      case 'stepStarted':
        return this.startStep(event.at);
      case 'agentUsage':
        return this.recordAgentUsage(event);
      case 'stepFailed':
        this.stepSpan?.setStatus({ code: SpanStatusCode.ERROR, message: event.reason });
        return this.endStep();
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

  private endStep(): void {
    this.stepSpan?.end();
    this.stepSpan = undefined;
  }

  private handleRunLifecycle(event: RunEvent): void {
    switch (event.type) {
      case 'runResumed':
        this.runSpan = this.tracer.startSpan('jig.run', {
          attributes: { 'jig.run_id': event.runId, 'jig.phase.start': event.phase },
        });
        return;
      case 'runBlocked':
      case 'runFailed':
        this.runSpan?.setStatus({ code: SpanStatusCode.ERROR, message: event.reason });
        return this.endRun(event.phase);
      case 'runHalted':
      case 'runFinished':
        return this.endRun(event.phase);
    }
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
