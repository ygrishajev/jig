import type { Tracer } from '@opentelemetry/api';
import type { Result } from 'better-result';

import { logExport } from '../adapters/telemetry/log-export.js';
import { openTelemetryParts, type TelemetryParts } from '../adapters/telemetry/open-telemetry.js';
import type { TelemetryFailed } from '../adapters/telemetry/telemetry-failed.js';
import { type Release, releaseInOrder, releasingOnPanic } from '../app/lifecycle.js';
import type { TelemetrySettings } from '../config/environment.js';
import type { LogRecordSink, WarningLog } from '../ports/observability.js';

export interface Telemetry {
  tracer: Tracer;
  logRecords: LogRecordSink;
  /** Closes the log export, then shuts tracing down, reporting a failure of either to the log. */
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
  const shutDownTracing: Release<TelemetryFailed> = () => tracing.shutdown();
  const transport = await releasingOnPanic(
    async () => parts.openLogTransport(telemetry.serviceName),
    [shutDownTracing],
    log,
  );
  if (transport.isErr()) {
    log.warn(
      { err: transport.error },
      'the log export did not start, so the run goes without telemetry',
    );
    await reportShutdown(releaseInOrder([shutDownTracing], log), log);
    return undefined;
  }
  const logs = logExport(transport.value, log);
  return {
    tracer: tracing.tracer,
    logRecords: logs.records,
    shutdown: () => reportShutdown(releaseInOrder([() => logs.close(), shutDownTracing], log), log),
  };
}

async function reportShutdown(
  shutDown: Promise<Result<void, TelemetryFailed>>,
  log: WarningLog,
): Promise<void> {
  const result = await shutDown;
  if (result.isErr()) log.warn({ err: result.error }, 'telemetry did not shut down');
}
