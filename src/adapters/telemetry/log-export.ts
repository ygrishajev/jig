import { Result } from 'better-result';
import { createRequire } from 'node:module';
import { pino } from 'pino';

import { messageOf } from '../../failures/messages.js';
import type { LogRecordSink, SpanIdentity, WarningLog } from '../../ports/observability.js';
import { TelemetryFailed } from './telemetry-failed.js';

/** The worker stream `pino.transport` returns, as far as the export drives it. */
export interface TransportStream {
  write(line: string): unknown;
  end(): void;
  once(event: 'ready' | 'close', listener: () => void): unknown;
  on(event: 'error', listener: (error: unknown) => void): unknown;
}

/** A run's log records on their way to the collector, until the export is closed. */
export interface LogExport {
  readonly records: LogRecordSink;
  /**
   * Waits for the worker to be ready, then for it to export every record written so far and
   * shut its logger provider down. A record written once closing has begun is dropped.
   */
  close(): Promise<Result<void, TelemetryFailed>>;
}

/**
 * Exports what is written to `transport`. A failure of the export is reported to `log`, which
 * must not write to the export itself.
 */
export function logExport(transport: TransportStream, log: WarningLog): LogExport {
  let accepting = true;
  const ready = new Promise<void>((resolve) => transport.once('ready', resolve));
  const closed = new Promise<void>((resolve) => transport.once('close', resolve));
  transport.on('error', (error) => log.warn({ err: error }, 'the log export failed'));
  return {
    records: {
      write: (line) => {
        if (accepting) transport.write(line);
      },
    },
    close: async () => {
      accepting = false;
      const keepingProcessAlive = setInterval(() => {}, KEEP_ALIVE_INTERVAL_MS);
      try {
        await Promise.race([ready, closed]);
        const ended = Result.try({
          try: () => transport.end(),
          catch: (cause) =>
            new TelemetryFailed({ message: `The log export did not end: ${messageOf(cause)}` }),
        });
        if (ended.isOk()) await closed;
        return ended;
      } finally {
        clearInterval(keepingProcessAlive);
      }
    },
  };
}

/**
 * pino stops the worker holding the process open once it is ready, so while the worker exports
 * the last records and shuts down, this interval holds it open instead.
 */
const KEEP_ALIVE_INTERVAL_MS = 60_000;

/**
 * Starts pino-opentelemetry-transport in a worker, its exporter configured by the `OTEL_*`
 * variables. The transport waits for the record format pino announces to a stream it is built
 * over before it is ready, and a run's logger is built later, over a plain sink; the logger built
 * here announces pino's default format, which every jig logger writes.
 */
export function openOpenTelemetryTransport(
  serviceName: string,
): Result<TransportStream, TelemetryFailed> {
  return Result.try({
    try: () => {
      const transport = pino.transport({
        target: createRequire(import.meta.url).resolve(TRANSPORT_PACKAGE),
        options: { loggerName: 'jig', resourceAttributes: { 'service.name': serviceName } },
      });
      pino(transport);
      return transport;
    },
    catch: (cause) =>
      new TelemetryFailed({ message: `The log export did not start: ${messageOf(cause)}` }),
  });
}

const TRANSPORT_PACKAGE = 'pino-opentelemetry-transport';

/** The fields pino-opentelemetry-transport reads a record's span from; it needs all three. */
export const CORRELATION_FIELDS = ['trace_id', 'span_id', 'trace_flags'] as const;

export function correlationFields(
  span: SpanIdentity | undefined,
): Partial<Record<(typeof CORRELATION_FIELDS)[number], string | number>> {
  if (!span) return {};
  return { trace_id: span.traceId, span_id: span.spanId, trace_flags: span.traceFlags };
}
