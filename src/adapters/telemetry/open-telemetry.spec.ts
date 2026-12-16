import { faker } from '@faker-js/faker';
import { context, propagation, ROOT_CONTEXT, trace, type Tracer } from '@opentelemetry/api';
import type { Logger, LogRecord } from '@opentelemetry/api-logs';
import { panic } from 'better-result';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';

import type { TelemetrySettings } from '../../config/environment.js';
import {
  isTelemetrySwitch,
  sandboxTelemetryEnvironment,
  startTelemetry,
  type TelemetrySdk,
  type TelemetrySdkOptions,
} from './open-telemetry.js';

describe('telemetry', () => {
  it('starts nothing when telemetry is off', async () => {
    const { start, loaded, calls } = setup({});

    const telemetry = await start(undefined);

    expect(telemetry).toBeUndefined();
    expect(loaded).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('starts the SDK with no log processors, and exports no logs, when they are not eligible', async () => {
    const settings = aTelemetrySetting({ exportsLogs: false });
    const { start, loaded, calls, tracer } = setup({});

    const telemetry = await start(settings);

    expect(loaded).toEqual([{ serviceName: settings.serviceName, logRecordProcessors: [] }]);
    expect(calls).toEqual([{ observerOver: tracer }, 'start']);
    expect(telemetry?.logDestination).toBeUndefined();
  });

  it('leaves the log processors to the SDK and exports to its logger once it has started, when logs are eligible', async () => {
    const settings = aTelemetrySetting({ exportsLogs: true });
    const { start, loaded, calls, tracer, emitted } = setup({});
    const message = faker.lorem.sentence();

    const telemetry = await start(settings);
    telemetry?.logDestination?.write(JSON.stringify({ time: Date.now(), level: 30, msg: message }));

    expect(loaded).toStrictEqual([{ serviceName: settings.serviceName }]);
    expect(calls).toEqual([{ observerOver: tracer }, 'start', 'logger']);
    expect(emitted.map((record) => record.body)).toEqual([message]);
  });

  it('waits for the SDK to shut down', async () => {
    let finishShutdown = (): void => panic('The SDK was never asked to shut down');
    const { start } = setup({
      shutdown: () =>
        new Promise((resolve) => {
          finishShutdown = resolve;
        }),
    });
    const telemetry = await start(aTelemetrySetting());
    let shutDown = false;

    const shutdown = telemetry?.shutdown().then(() => {
      shutDown = true;
    });
    await Promise.resolve();
    const shutDownBeforeTheSdk = shutDown;
    finishShutdown();
    await shutdown;

    expect(shutDownBeforeTheSdk).toBe(false);
    expect(shutDown).toBe(true);
  });

  it("exports each of a process's sequential commands' spans and log records through its own live SDK, and leaves no global registration behind", async () => {
    const collector = await otlpCollector();
    const serviceName = faker.word.noun();

    const first = await command(serviceName);
    const afterFirst = structuredClone(collector.received);
    const second = await command(serviceName);
    await collector.close();

    expect(afterFirst).toEqual({ logs: [first.message], spans: [first.span] });
    expect(collector.received).toEqual({
      logs: [first.message, second.message],
      spans: [first.span, second.span],
    });
    expect(collector.sources).toEqual(new Set([`${serviceName} jig`]));
    expect([first.registeredOnceShutDown, second.registeredOnceShutDown]).toEqual([
      { propagation: [], context: ROOT_CONTEXT },
      { propagation: [], context: ROOT_CONTEXT },
    ]);
  });

  it('passes the OTEL_ variables into the sandbox and switches on Claude Code telemetry', () => {
    const forwarded = { OTEL_EXPORTER_OTLP_ENDPOINT: faker.internet.url() };
    expect(sandboxTelemetryEnvironment(aTelemetrySetting({ forwarded }))).toEqual({
      ...forwarded,
      CLAUDE_CODE_ENABLE_TELEMETRY: '1',
    });
  });

  it('passes nothing into the sandbox when telemetry is off', () => {
    expect(sandboxTelemetryEnvironment(undefined)).toEqual({});
  });

  it('counts the exporter, protocol and Claude Code switches as switches, and nothing that may carry a secret', () => {
    const names = [
      'CLAUDE_CODE_ENABLE_TELEMETRY',
      'OTEL_LOGS_EXPORTER',
      'OTEL_EXPORTER_OTLP_PROTOCOL',
      'OTEL_EXPORTER_OTLP_HEADERS',
      'OTEL_EXPORTER_OTLP_ENDPOINT',
      'OTEL_RESOURCE_ATTRIBUTES',
    ];

    expect(names.filter(isTelemetrySwitch)).toEqual(names.slice(0, 3));
  });

  function setup(input: { shutdown?: () => Promise<void> }) {
    const tracer = trace.getTracer(faker.word.noun());
    const loaded: TelemetrySdkOptions[] = [];
    const calls: unknown[] = [];
    const emitted: LogRecord[] = [];
    const logger: Logger = { emit: (record) => void emitted.push(record), enabled: () => true };
    const sdk: TelemetrySdk = {
      tracer,
      start: () => void calls.push('start'),
      logger: () => {
        calls.push('logger');
        return logger;
      },
      shutdown: input.shutdown ?? (async () => {}),
    };
    const start = (settings: TelemetrySettings | undefined) =>
      startTelemetry(
        settings,
        async (observedTracer: Tracer) => {
          calls.push({ observerOver: observedTracer });
          return { currentLogContext: () => ROOT_CONTEXT };
        },
        async (options) => {
          loaded.push(options);
          return sdk;
        },
      );
    return { start, loaded, calls, tracer, emitted };
  }
});

/**
 * One command's lifetime on the real SDK: it ends one span, writes one log line and shuts down,
 * then reads what is still registered globally.
 */
async function command(serviceName: string) {
  const span = faker.word.noun();
  const telemetry = await startTelemetry(
    aTelemetrySetting({ serviceName, exportsLogs: true }),
    async (tracer) => ({ tracer, currentLogContext: () => ROOT_CONTEXT }),
  );
  if (!telemetry?.logDestination) return panic('Telemetry did not start with log export');
  telemetry.observer.tracer.startSpan(span).end();
  const message = faker.lorem.sentence();
  telemetry.logDestination.write(JSON.stringify({ time: Date.now(), level: 30, msg: message }));
  await telemetry.shutdown();
  return { span, message, registeredOnceShutDown: globalRegistrations() };
}

/** What the API's globals answer: a no-op propagator has no fields, a no-op context manager no context. */
function globalRegistrations() {
  const spanContext = trace.setSpanContext(ROOT_CONTEXT, {
    traceId: faker.string.hexadecimal({ length: 32, casing: 'lower', prefix: '' }),
    spanId: faker.string.hexadecimal({ length: 16, casing: 'lower', prefix: '' }),
    traceFlags: 1,
  });
  return {
    propagation: propagation.fields(),
    context: context.with(spanContext, () => context.active()),
  };
}

/**
 * A local OTLP/HTTP endpoint that records the span names and log bodies the SDK exports to it,
 * and each source as its service and instrumentation scope; the SDK finds it through the
 * `OTEL_*` variables it reads.
 */
async function otlpCollector() {
  const received = { logs: [] as string[], spans: [] as string[] };
  const sources = new Set<string>();
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      const exported: OtlpRequest = JSON.parse(body);
      for (const resource of [
        ...(exported.resourceLogs ?? []),
        ...(exported.resourceSpans ?? []),
      ]) {
        const service = resource.resource.attributes.find(({ key }) => key === 'service.name');
        for (const scoped of [...(resource.scopeLogs ?? []), ...(resource.scopeSpans ?? [])]) {
          sources.add(`${service?.value.stringValue} ${scoped.scope.name}`);
          received.logs.push(...(scoped.logRecords ?? []).map((record) => record.body.stringValue));
          received.spans.push(...(scoped.spans ?? []).map((span) => span.name));
        }
      }
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  vi.stubEnv('OTEL_LOGS_EXPORTER', 'otlp');
  vi.stubEnv('OTEL_EXPORTER_OTLP_LOGS_PROTOCOL', 'http/json');
  vi.stubEnv('OTEL_EXPORTER_OTLP_LOGS_ENDPOINT', `http://127.0.0.1:${port}/v1/logs`);
  vi.stubEnv('OTEL_EXPORTER_OTLP_TRACES_ENDPOINT', `http://127.0.0.1:${port}/v1/traces`);
  const close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return { received, sources, close };
}

interface OtlpRequest {
  resourceLogs?: OtlpResource[];
  resourceSpans?: OtlpResource[];
}

interface OtlpResource {
  resource: { attributes: { key: string; value: { stringValue?: string } }[] };
  scopeLogs?: OtlpScope[];
  scopeSpans?: OtlpScope[];
}

interface OtlpScope {
  scope: { name: string };
  logRecords?: { body: { stringValue: string } }[];
  spans?: { name: string }[];
}

function aTelemetrySetting({
  serviceName = faker.word.noun(),
  forwarded = {},
  exportsLogs = faker.datatype.boolean(),
}: Partial<TelemetrySettings> = {}): TelemetrySettings {
  return { serviceName, forwarded, exportsLogs };
}
