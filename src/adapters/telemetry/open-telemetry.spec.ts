import { faker } from '@faker-js/faker';
import { ROOT_CONTEXT, trace, type Tracer } from '@opentelemetry/api';
import type { Logger, LogRecord } from '@opentelemetry/api-logs';
import { panic } from 'better-result';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';

import type { TelemetrySettings } from '../../config/environment.js';
import {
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

  it("delivers each of a process's sequential commands' log records through its own live SDK", async () => {
    const collector = await otlpLogCollector();

    const firstMessage = await commandLogging();
    const afterFirst = [...collector.received];
    const secondMessage = await commandLogging();
    await collector.close();

    expect(afterFirst).toEqual([firstMessage]);
    expect(collector.received).toEqual([firstMessage, secondMessage]);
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

/** One command's lifetime on the real SDK: it writes one log line and shuts down. */
async function commandLogging() {
  const telemetry = await startTelemetry(aTelemetrySetting({ exportsLogs: true }), async () => ({
    currentLogContext: () => ROOT_CONTEXT,
  }));
  if (!telemetry?.logDestination) return panic('Telemetry did not start with log export');
  const message = faker.lorem.sentence();
  telemetry.logDestination.write(JSON.stringify({ time: Date.now(), level: 30, msg: message }));
  await telemetry.shutdown();
  return message;
}

/**
 * A local OTLP/HTTP endpoint that records the body of every log record the SDK exports to it;
 * the SDK finds it through the `OTEL_*` variables it reads when logs are exported.
 */
async function otlpLogCollector() {
  const received: string[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      received.push(...exportedLogBodies(body));
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  vi.stubEnv('OTEL_LOGS_EXPORTER', 'otlp');
  vi.stubEnv('OTEL_EXPORTER_OTLP_LOGS_PROTOCOL', 'http/json');
  vi.stubEnv('OTEL_EXPORTER_OTLP_LOGS_ENDPOINT', `http://127.0.0.1:${port}/v1/logs`);
  const close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return { received, close };
}

interface OtlpLogsRequest {
  resourceLogs: { scopeLogs: { logRecords: { body: { stringValue: string } }[] }[] }[];
}

function exportedLogBodies(body: string): string[] {
  const request = JSON.parse(body) as OtlpLogsRequest;
  return request.resourceLogs.flatMap(({ scopeLogs }) =>
    scopeLogs.flatMap(({ logRecords }) => logRecords.map((record) => record.body.stringValue)),
  );
}

function aTelemetrySetting({
  serviceName = faker.word.noun(),
  forwarded = {},
  exportsLogs = faker.datatype.boolean(),
}: Partial<TelemetrySettings> = {}): TelemetrySettings {
  return { serviceName, forwarded, exportsLogs };
}
