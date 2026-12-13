import { type Context, ROOT_CONTEXT, trace } from '@opentelemetry/api';
import type { LogRecord } from '@opentelemetry/api-logs';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';

import { exportedLogDestination } from '../../src/adapters/telemetry/log-destination.js';
import type { InvocationTelemetry } from '../../src/composition/runtime-wiring.js';
import { TracingObserver } from '../../src/observers/tracing-observer.js';

/** One exported log record as a spec reads it: its message, and the span it joined, if any. */
export interface ExportedRecord {
  message: unknown;
  attributes: LogRecord['attributes'];
  spanId: string | undefined;
}

/**
 * An invocation's telemetry over an in-memory tracer and a logger that records what it is given.
 * A held shutdown waits until `finishShutdown` is called, so a spec can see what waits for it;
 * `commandAcrossShutdown` runs a command up to its shutdown, notes whether it had completed, and
 * then lets the shutdown finish.
 */
export function recordingTelemetry({ holdShutdown = true }: { holdShutdown?: boolean } = {}) {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  const observer = new TracingObserver(provider.getTracer('test'));
  const records: ExportedRecord[] = [];
  const timeline: string[] = [];
  let finishShutdown = (): void => {};
  let shutdownStarted = (): void => {};
  const shutdownBegun = new Promise<void>((resolve) => {
    shutdownStarted = resolve;
  });
  const shutdownFinished = new Promise<void>((resolve) => {
    finishShutdown = resolve;
  });
  if (!holdShutdown) finishShutdown();
  const logDestination = exportedLogDestination(
    {
      emit: (record) => {
        timeline.push('record');
        records.push({
          message: record.body,
          attributes: record.attributes,
          spanId: spanIdOf(record.context ?? ROOT_CONTEXT),
        });
      },
      enabled: () => true,
    },
    observer,
  );
  const telemetry: InvocationTelemetry = {
    observer,
    logDestination,
    shutdown: async () => {
      timeline.push('shutdown');
      shutdownStarted();
      await shutdownFinished;
      timeline.push('shut down');
    },
  };
  return {
    telemetry,
    observer,
    records,
    timeline,
    finishShutdown: () => finishShutdown(),
    commandAcrossShutdown: async <T>(command: () => Promise<T>) => {
      let completed = false;
      const running = command().then((outcome) => {
        completed = true;
        return outcome;
      });
      await Promise.race([shutdownBegun, running]);
      const completedBeforeShutdownFinished = completed;
      finishShutdown();
      return { outcome: await running, completedBeforeShutdownFinished };
    },
    recordsPrecedeShutdown: () =>
      timeline.includes('shutdown') &&
      timeline.indexOf('shutdown') === timeline.lastIndexOf('record') + 1,
    spanIds: () => exporter.getFinishedSpans().map((span) => span.spanContext().spanId),
    spanIdentities: () =>
      exporter.getFinishedSpans().map((span) => {
        const { traceId, spanId } = span.spanContext();
        return { traceId, spanId };
      }),
    spanNamed: (name: string) =>
      exporter
        .getFinishedSpans()
        .find((span) => span.name === name)
        ?.spanContext().spanId,
  };
}

function spanIdOf(context: Context): string | undefined {
  return trace.getSpanContext(context)?.spanId;
}
