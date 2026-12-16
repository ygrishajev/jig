import type { Tracer } from '@opentelemetry/api';
import type { Logger } from '@opentelemetry/api-logs';
import type { NodeSDKConfiguration } from '@opentelemetry/sdk-node';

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

export type LoadTelemetrySdk = (options: TelemetrySdkOptions) => Promise<TelemetrySdk>;

/** How one command's OpenTelemetry SDK is configured. */
export interface TelemetrySdkOptions {
  readonly serviceName: string;
  /** Empty turns log export off; absent leaves the SDK to build processors from `OTEL_LOGS_*`. */
  readonly logRecordProcessors?: NodeSDKConfiguration['logRecordProcessors'];
}

/** The part of the OpenTelemetry SDK one command drives, from start to shutdown. */
export interface TelemetrySdk {
  readonly tracer: Tracer;
  start(): void;
  /** jig's logger, backed by this SDK's own provider; asked for only once the SDK has started. */
  logger(): Logger;
  shutdown(): Promise<void>;
}

/**
 * Starts the OpenTelemetry SDK, or nothing when telemetry is off. The SDK is loaded lazily so an
 * invocation without telemetry never loads OpenTelemetry. The observer is built before the SDK
 * starts, so nothing that can fail runs once there is an SDK to stop.
 */
export async function startTelemetry<Observer extends CurrentLogContext>(
  telemetry: TelemetrySettings | undefined,
  observerOver: (tracer: Tracer) => Promise<Observer>,
  loadSdk: LoadTelemetrySdk = nodeTelemetrySdk,
): Promise<Telemetry<Observer> | undefined> {
  if (!telemetry) return undefined;
  const [sdk, { exportedLogDestination }] = await Promise.all([
    loadSdk({
      serviceName: telemetry.serviceName,
      ...(!telemetry.exportsLogs && { logRecordProcessors: [] }),
    }),
    import('./log-destination.js'),
  ]);
  const observer = await observerOver(sdk.tracer);
  sdk.start();
  return {
    observer,
    logDestination: telemetry.exportsLogs
      ? exportedLogDestination(sdk.logger(), observer)
      : undefined,
    shutdown: () => sdk.shutdown(),
  };
}

/**
 * The Node SDK with an OTLP/HTTP trace exporter. It registers its providers globally, and the
 * API keeps the first registration, so shutdown also removes them: the next command's SDK then
 * registers its own, and its tracer and logger reach a live provider. The tracer comes from the
 * API the SDK itself registers with: a second copy of the API, loaded as the other module format,
 * hands out a tracer that never reaches the SDK's provider.
 */
async function nodeTelemetrySdk(options: TelemetrySdkOptions): Promise<TelemetrySdk> {
  const [{ NodeSDK, api }, { OTLPTraceExporter }, { logs }] = await Promise.all([
    import('@opentelemetry/sdk-node'),
    import('@opentelemetry/exporter-trace-otlp-http'),
    import('@opentelemetry/api-logs'),
  ]);
  const sdk = new NodeSDK({
    serviceName: options.serviceName,
    traceExporter: new OTLPTraceExporter(),
    logRecordProcessors: options.logRecordProcessors,
    instrumentations: [],
  });
  const removeGlobalRegistrations = (): void => {
    api.trace.disable();
    logs.disable();
    api.context.disable();
    api.propagation.disable();
  };
  return {
    tracer: api.trace.getTracer('jig'),
    start: () => sdk.start(),
    logger: () => logs.getLogger('jig'),
    shutdown: () => sdk.shutdown().finally(removeGlobalRegistrations),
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
  return { ...telemetry.forwarded, [CLAUDE_TELEMETRY_SWITCH]: '1' };
}

const CLAUDE_TELEMETRY_SWITCH = 'CLAUDE_CODE_ENABLE_TELEMETRY';

/**
 * A sandbox telemetry variable that only picks an exporter, a protocol or turns export on, so its
 * value (`otlp`, `none`, `1`) carries no secret; hiding it would garble ordinary output.
 */
export function isTelemetrySwitch(name: string): boolean {
  return name === CLAUDE_TELEMETRY_SWITCH || /^OTEL_\w*_(EXPORTER|PROTOCOL)$/.test(name);
}
