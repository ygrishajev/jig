import { z } from 'zod';

import type { RunEvent } from '../domain/events.js';

export interface EventSink {
  publish(event: RunEvent): void;
}

export interface Clock {
  now(): number;
}

/**
 * Tracing for one invocation of a run: its observer hears the run's events until it is shut down,
 * tells an agent call which step it runs in and a log record which span it belongs to.
 */
export interface RunTelemetry {
  readonly observer: RunEventScope & CurrentTraceContext & CurrentLogContext;
  /** Exports the run's log records, each written as one JSON line. */
  readonly logRecords: LogRecordSink;
  /** Flushes what was recorded; called once the run's sandbox and scope are released. */
  shutdown(): Promise<void>;
}

/** An observer that hears each event around the others, so what they record joins its span. */
export interface RunEventScope {
  /** Handles `event`, and runs `deliver` once the span it belongs to is open and before it ends. */
  dispatch(event: RunEvent, deliver: () => void): void;
}

/** The trace an agent call joins: the step running when the call starts. */
export interface CurrentTraceContext {
  /** The open step's W3C `traceparent`, or `undefined` when no step is open. */
  currentTraceparent(): string | undefined;
}

/** The span a log record written now belongs to. */
export interface CurrentLogContext {
  /** The open step's span, else the run's, or `undefined` outside both. */
  currentLogSpan(): SpanIdentity | undefined;
}

export interface SpanIdentity {
  traceId: string;
  spanId: string;
  traceFlags: number;
}

export interface LogRecordSink {
  write(line: string): void;
}

export interface RunEventObserver {
  handle(event: RunEvent): void;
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
