import { z } from 'zod';

import type { RunEvent } from '../domain/events.js';

export interface EventSink {
  publish(event: RunEvent): void;
}

export interface Clock {
  now(): number;
}

/**
 * The invocation's tracing: it hears a run's events and tells an agent call which step it runs in.
 * It outlives the run; the telemetry it records to is shut down with the invocation's runtime.
 */
export interface RunTracing extends RunEventObserver, CurrentTraceContext {
  /** Called once the run's reporting ends, so a later log record joins none of its spans. */
  forgetRun(): void;
}

export interface RunEventObserver {
  handle(event: RunEvent): void;
}

/** The trace an agent call joins: the step running when the call starts. */
export interface CurrentTraceContext {
  /** The open step's W3C `traceparent`, or `undefined` when no step is open. */
  currentTraceparent(): string | undefined;
}

/** What an operation tells the operator while it works, besides the warnings `WarningLog` takes. */
export interface OperationLog extends WarningLog {
  warn(details: { err: unknown }, message: string): void;
  warn(message: string): void;
  info(details: object, message: string): void;
  info(message: string): void;
}

/** Where a failure that does not change an outcome, such as a failed cleanup, is reported. */
export interface WarningLog {
  warn(details: { err: unknown }, message: string): void;
}

/** How operation logs render: pretty for a person at a terminal, JSON lines for anything else. */
export const logFormatSchema = z.enum(['pretty', 'json']);

export type LogFormat = z.infer<typeof logFormatSchema>;
