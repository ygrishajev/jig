import type { Tracer } from '@opentelemetry/api';

import type { TelemetrySettings } from '../../config/environment.js';
import type { CurrentLogContext, LogDestination } from './log-destination.js';

/** The invocation's running telemetry: what hears its events, and where its log records go. */
export interface Telemetry<Observer> {
  readonly observer: Observer;
  /** Absent when jig's log records are not exported. */
  readonly logDestination?: LogDestination;
  /** Flushes and stops the SDK; called once, when the invocation's runtime is disposed. */
  shutdown(): Promise<void>;
}

/**
 * Starts the OpenTelemetry SDK with an OTLP/HTTP trace exporter, or nothing when telemetry is
 * off. Loaded lazily so an invocation without telemetry never loads OpenTelemetry. The observer
 * is built before the SDK starts, so nothing that can fail runs once there is an SDK to stop.
 */
export async function startTelemetry<Observer extends CurrentLogContext>(
  telemetry: TelemetrySettings | undefined,
  observerOver: (tracer: Tracer) => Promise<Observer>,
): Promise<Telemetry<Observer> | undefined> {
  if (!telemetry) return undefined;
  const [{ NodeSDK }, { OTLPTraceExporter }, api, { logs }, { exportedLogDestination }] =
    await Promise.all([
      import('@opentelemetry/sdk-node'),
      import('@opentelemetry/exporter-trace-otlp-http'),
      import('@opentelemetry/api'),
      import('@opentelemetry/api-logs'),
      import('./log-destination.js'),
    ]);
  const observer = await observerOver(api.trace.getTracer('jig'));
  const sdk = new NodeSDK({
    serviceName: telemetry.serviceName,
    traceExporter: new OTLPTraceExporter(),
    logRecordProcessors: telemetry.exportsLogs ? undefined : [],
    instrumentations: [],
  });
  sdk.start();
  return {
    observer,
    logDestination: telemetry.exportsLogs
      ? exportedLogDestination(logs.getLogger('jig'), observer)
      : undefined,
    shutdown: () => sdk.shutdown(),
  };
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
