import type { Tracer } from '@opentelemetry/api';
import { isPanic, panic, Result } from 'better-result';

import type { TelemetrySettings } from '../../config/environment.js';
import { messageOf } from '../../failures/messages.js';
import type { LogRecordSink, WarningLog } from '../../ports/observability.js';
import { logExport, openOpenTelemetryTransport, type TransportStream } from './log-export.js';

export interface Telemetry {
  tracer: Tracer;
  logRecords: LogRecordSink;
  /** Closes the log export, then shuts tracing down, reporting a failure of either to the log. */
  shutdown(): Promise<void>;
}

/** What telemetry is started from: the trace SDK and the worker that exports log records. */
export interface TelemetryParts {
  startTracing(serviceName: string): Promise<Tracing>;
  openLogTransport(serviceName: string): TransportStream;
}

export interface Tracing {
  readonly tracer: Tracer;
  shutdown(): Promise<void>;
}

/**
 * Starts tracing and the export of the run's log records, both named `serviceName`, or nothing
 * when telemetry is off. When the log export cannot start, tracing is shut down again and the
 * run goes without telemetry. Failures are reported to `log`, which must be one the export does
 * not write to.
 */
export async function startTelemetry(
  telemetry: TelemetrySettings | undefined,
  log: WarningLog,
  parts: TelemetryParts = openTelemetryParts,
): Promise<Telemetry | undefined> {
  if (!telemetry) return undefined;
  const tracing = await parts.startTracing(telemetry.serviceName);
  const transport = openedTransport(parts, telemetry.serviceName, log);
  if (!transport) {
    await shutDownTracing(tracing, log);
    return undefined;
  }
  const logs = logExport(transport, log);
  return {
    tracer: tracing.tracer,
    logRecords: logs.records,
    shutdown: async () => {
      await logs.close();
      await shutDownTracing(tracing, log);
    },
  };
}

/**
 * The OpenTelemetry SDK with an OTLP/HTTP trace exporter, and pino-opentelemetry-transport.
 * The SDK is loaded lazily and the transport only in its worker, so a run without telemetry
 * never pays for either.
 */
const openTelemetryParts: TelemetryParts = {
  startTracing: async (serviceName) => {
    const [{ NodeSDK }, { OTLPTraceExporter }, api] = await Promise.all([
      import('@opentelemetry/sdk-node'),
      import('@opentelemetry/exporter-trace-otlp-http'),
      import('@opentelemetry/api'),
    ]);
    const sdk = new NodeSDK({
      serviceName,
      traceExporter: new OTLPTraceExporter(),
      instrumentations: [],
    });
    sdk.start();
    return { tracer: api.trace.getTracer('jig'), shutdown: () => sdk.shutdown() };
  },
  openLogTransport: openOpenTelemetryTransport,
};

function openedTransport(
  parts: TelemetryParts,
  serviceName: string,
  log: WarningLog,
): TransportStream | undefined {
  try {
    return parts.openLogTransport(serviceName);
  } catch (error) {
    if (isPanic(error)) panic(messageOf(error), error);
    log.warn({ err: error }, 'the log export did not start, so the run goes without telemetry');
    return undefined;
  }
}

async function shutDownTracing(tracing: Tracing, log: WarningLog): Promise<void> {
  const shutDown = await Result.tryPromise(() => tracing.shutdown());
  if (shutDown.isErr()) log.warn({ err: shutDown.error }, 'tracing did not shut down');
}

/**
 * The `OTEL_*` variables passed into the sandbox, plus the switch that makes Claude Code export
 * its own telemetry to the same collector.
 */
export function sandboxTelemetryEnvironment(
  telemetry: TelemetrySettings | undefined,
): Record<string, string> {
  if (!telemetry) return {};
  return { ...telemetry.forwarded, CLAUDE_CODE_ENABLE_TELEMETRY: '1' };
}
