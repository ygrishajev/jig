import { faker } from '@faker-js/faker';
import { ROOT_CONTEXT, trace, type Tracer } from '@opentelemetry/api';
import type { Logger, LogRecord } from '@opentelemetry/api-logs';
import { logs } from '@opentelemetry/sdk-node';
import { panic } from 'better-result';
import { describe, expect, it } from 'vitest';

import type { TelemetrySettings } from '../../config/environment.js';
import {
  nodeTelemetrySdk,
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

  it("gives each of a process's sequential commands a logger backed by its own live SDK", async () => {
    const firstCommand = await commandLogging();
    const secondCommand = await commandLogging();

    expect(firstCommand.exported).toEqual([firstCommand.message]);
    expect(secondCommand.exported).toEqual([secondCommand.message]);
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

/** One command's lifetime on the real SDK, recording its log records instead of exporting them. */
async function commandLogging() {
  const exported: unknown[] = [];
  const recording: logs.LogRecordProcessor = {
    onEmit: (record) => void exported.push(record.body),
    forceFlush: async () => {},
    shutdown: async () => {},
  };
  const sdk = await nodeTelemetrySdk({
    serviceName: faker.word.noun(),
    logRecordProcessors: [recording],
  });
  const message = faker.lorem.sentence();
  sdk.start();
  sdk.logger().emit({ body: message });
  await sdk.shutdown();
  return { message, exported };
}

function aTelemetrySetting({
  serviceName = faker.word.noun(),
  forwarded = {},
  exportsLogs = faker.datatype.boolean(),
}: Partial<TelemetrySettings> = {}): TelemetrySettings {
  return { serviceName, forwarded, exportsLogs };
}
