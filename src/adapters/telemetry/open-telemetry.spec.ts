import { faker } from '@faker-js/faker';
import type { Tracer } from '@opentelemetry/api';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { FakeLogTransport } from '../../../tests/support/fakes.js';
import type { TelemetrySettings } from '../../config/environment.js';
import type { WarningLog } from '../../ports/observability.js';
import {
  sandboxTelemetryEnvironment,
  startTelemetry,
  type TelemetryParts,
} from './open-telemetry.js';

describe('startTelemetry', () => {
  it('starts neither tracing nor the log export when telemetry is off', async () => {
    const { parts, log } = setup({});

    expect(await startTelemetry(undefined, log, parts)).toBeUndefined();
    expect(parts.startTracing).not.toHaveBeenCalled();
    expect(parts.openLogTransport).not.toHaveBeenCalled();
  });

  it('starts tracing and the log export under the one service name, exporting what the run logs', async () => {
    const { parts, log, settings, transport, tracer } = setup({});
    const record = faker.lorem.sentence();

    const telemetry = await startTelemetry(settings, log, parts);
    telemetry?.logRecords.write(record);

    expect(telemetry?.tracer).toBe(tracer);
    expect(parts.startTracing).toHaveBeenCalledWith(settings.serviceName);
    expect(parts.openLogTransport).toHaveBeenCalledWith(settings.serviceName);
    expect(transport.written).toEqual([record]);
  });

  it('shuts tracing down only once the log export has exported its last record', async () => {
    const { parts, log, settings, transport, released } = setup({});
    const telemetry = await startTelemetry(settings, log, parts);
    transport.becomeReady();

    const shuttingDown = telemetry?.shutdown();
    await nextTurn();
    const releasedBeforeWorkerExit = [...released];
    transport.finishExporting();
    await shuttingDown;

    expect(releasedBeforeWorkerExit).toEqual(['logs ended']);
    expect(released).toEqual(['logs ended', 'tracing']);
  });

  it('still shuts tracing down when the log export failed and its worker exited', async () => {
    const { parts, log, settings, transport, released } = setup({});
    const telemetry = await startTelemetry(settings, log, parts);
    const failure = new Error(faker.lorem.sentence());

    transport.emit('error', failure);
    transport.finishExporting();
    await telemetry?.shutdown();

    expect(released.at(-1)).toBe('tracing');
    expect(log.warn).toHaveBeenCalledWith({ err: failure }, expect.any(String));
  });

  it('shuts tracing down again and runs without telemetry when the log export cannot start', async () => {
    const failure = new Error(faker.lorem.sentence());
    const { parts, log, settings, released } = setup({ transportFailure: failure });

    const telemetry = await startTelemetry(settings, log, parts);

    expect(telemetry).toBeUndefined();
    expect(released).toEqual(['tracing']);
    expect(log.warn).toHaveBeenCalledWith({ err: failure }, expect.any(String));
  });

  it('reports tracing that fails to shut down instead of failing the shutdown', async () => {
    const failure = new Error(faker.lorem.sentence());
    const { parts, log, settings, transport } = setup({ tracingShutdownFailure: failure });
    const telemetry = await startTelemetry(settings, log, parts);
    transport.finishExporting();

    await telemetry?.shutdown();

    expect(log.warn).toHaveBeenCalledWith(
      { err: expect.objectContaining({ cause: failure }) },
      expect.any(String),
    );
  });

  function setup(input: { transportFailure?: Error; tracingShutdownFailure?: Error }) {
    const released: string[] = [];
    const tracer = mock<Tracer>();
    const transport = new FakeLogTransport(() => released.push('logs ended'));
    const parts: TelemetryParts = {
      startTracing: vi.fn(async () => ({
        tracer,
        shutdown: async () => {
          released.push('tracing');
          if (input.tracingShutdownFailure) throw input.tracingShutdownFailure;
        },
      })),
      openLogTransport: vi.fn(() => {
        if (input.transportFailure) throw input.transportFailure;
        return transport;
      }),
    };
    const settings: TelemetrySettings = { serviceName: faker.word.noun(), forwarded: {} };
    return { parts, log: mock<WarningLog>(), settings, transport, tracer, released };
  }
});

describe('sandboxTelemetryEnvironment', () => {
  it('passes the OTEL_ variables into the sandbox and switches on Claude Code telemetry', () => {
    const forwarded = { OTEL_EXPORTER_OTLP_ENDPOINT: faker.internet.url() };

    expect(sandboxTelemetryEnvironment({ serviceName: faker.word.noun(), forwarded })).toEqual({
      ...forwarded,
      CLAUDE_CODE_ENABLE_TELEMETRY: '1',
    });
  });

  it('passes nothing into the sandbox when telemetry is off', () => {
    expect(sandboxTelemetryEnvironment(undefined)).toEqual({});
  });
});

function nextTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
