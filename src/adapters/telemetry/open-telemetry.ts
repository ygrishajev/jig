import type { Tracer } from '@opentelemetry/api';
import { Result } from 'better-result';

import type { TelemetrySettings } from '../../config/environment.js';
import { messageOf } from '../../failures/messages.js';
import { openOpenTelemetryTransport, type TransportStream } from './log-export.js';
import { TelemetryFailed } from './telemetry-failed.js';

/** What telemetry is started from: the trace SDK and the worker that exports log records. */
export interface TelemetryParts {
  startTracing(serviceName: string): Promise<Tracing>;
  openLogTransport(serviceName: string): Result<TransportStream, TelemetryFailed>;
}

export interface Tracing {
  readonly tracer: Tracer;
  shutdown(): Promise<Result<void, TelemetryFailed>>;
}

/**
 * The OpenTelemetry SDK with an OTLP/HTTP trace exporter, and pino-opentelemetry-transport.
 * The SDK is loaded lazily and the transport only in its worker, so a run without telemetry
 * never pays for either.
 */
export const openTelemetryParts: TelemetryParts = {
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
    return {
      tracer: api.trace.getTracer('jig'),
      shutdown: () =>
        Result.tryPromise({
          try: () => sdk.shutdown(),
          catch: (cause) =>
            new TelemetryFailed({ message: `Tracing did not shut down: ${messageOf(cause)}` }),
        }),
    };
  },
  openLogTransport: openOpenTelemetryTransport,
};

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
