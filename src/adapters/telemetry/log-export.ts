import { Result } from 'better-result';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pino } from 'pino';

import { messageOf } from '../../failures/messages.js';
import type { LogRecordSink, SpanIdentity, WarningLog } from '../../ports/observability.js';
import { TelemetryFailed } from './telemetry-failed.js';

/** The worker stream `pino.transport` returns, as far as the export drives it. */
export interface TransportStream {
  write(line: string): unknown;
  flush(callback: (error?: Error) => void): void;
  once(event: 'ready' | 'close', listener: () => void): unknown;
  on(event: 'error', listener: (error: unknown) => void): unknown;
}

/** A run's log records on their way to the collector, until the export is closed. */
export interface LogExport {
  readonly records: LogRecordSink;
  /**
   * Waits for the worker to be ready, then for it to export every record written so far and
   * shut its logger provider down, however long the exporter's own timeout lets that take. A
   * record written once closing has begun is dropped.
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
        const closing = Result.try({
          try: () => transport.flush(ignoreFlushOutcome),
          catch: (cause) =>
            new TelemetryFailed({ message: `The log export did not close: ${messageOf(cause)}` }),
        });
        if (closing.isOk()) await closed;
        return closing;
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
 * The flush closes the worker, so its outcome is the `close` event; a failure along the way is
 * already reported as an `error` event.
 */
const ignoreFlushOutcome = (): void => undefined;

/**
 * Starts pino-opentelemetry-transport in a worker, behind `log-export-worker.ts` so that a flush
 * closes it, its exporter configured by the `OTEL_*` variables. The transport waits for the
 * record format pino announces to a stream it is built over before it is ready, and a run's
 * logger is built later, over a plain sink; the logger built here announces pino's default
 * format, which every jig logger writes.
 */
export function openOpenTelemetryTransport(
  serviceName: string,
): Result<TransportStream, TelemetryFailed> {
  return Result.try({
    try: () => {
      const transport = pino.transport({
        target: fileURLToPath(
          new URL(`${WORKER_MODULE}${extname(import.meta.url)}`, import.meta.url),
        ),
        options: { loggerName: 'jig', resourceAttributes: { 'service.name': serviceName } },
      });
      pino(transport);
      return transport;
    },
    catch: (cause) =>
      new TelemetryFailed({ message: `The log export did not start: ${messageOf(cause)}` }),
  });
}

/** Beside this module, with its extension: `.js` as built, `.ts` when jig runs from source. */
const WORKER_MODULE = './log-export-worker';

/** The fields pino-opentelemetry-transport reads a record's span from; it needs all three. */
export const CORRELATION_FIELDS = ['trace_id', 'span_id', 'trace_flags'] as const;

export function correlationFields(
  span: SpanIdentity | undefined,
): Partial<Record<(typeof CORRELATION_FIELDS)[number], string | number>> {
  if (!span) return {};
  return { trace_id: span.traceId, span_id: span.spanId, trace_flags: span.traceFlags };
}
