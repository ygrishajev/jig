import { faker } from '@faker-js/faker';
import type { Tracer } from '@opentelemetry/api';
import { Panic, Result } from 'better-result';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { FakeLogTransport } from '../../tests/support/fakes.js';
import type { TelemetryParts } from '../adapters/telemetry/open-telemetry.js';
import { TelemetryFailed } from '../adapters/telemetry/telemetry-failed.js';
import type { TelemetrySettings } from '../config/environment.js';
import type { WarningLog } from '../ports/observability.js';
import { startTelemetry } from './telemetry.js';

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

    expect(releasedBeforeWorkerExit).toEqual(['logs flushed']);
    expect(released).toEqual(['logs flushed', 'tracing']);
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

  it('still shuts tracing down, and reports the failure, when the log export cannot be closed', async () => {
    const { parts, log, settings, transport, released } = setup({});
    const telemetry = await startTelemetry(settings, log, parts);
    transport.failFlushing(new Error(faker.lorem.sentence()));
    transport.becomeReady();

    await telemetry?.shutdown();

    expect(released).toEqual(['tracing']);
    expect(log.warn).toHaveBeenCalledWith({ err: expect.any(TelemetryFailed) }, expect.any(String));
  });

  it('shuts tracing down again and runs without telemetry when the log export cannot start', async () => {
    const { parts, log, settings, released } = setup({ transport: 'fails' });

    const telemetry = await startTelemetry(settings, log, parts);

    expect(telemetry).toBeUndefined();
    expect(released).toEqual(['tracing']);
    expect(log.warn).toHaveBeenCalledWith({ err: expect.any(TelemetryFailed) }, expect.any(String));
  });

  it('shuts tracing down and lets the panic through when opening the log export panics', async () => {
    const { parts, log, settings, released, bug } = setup({ transport: 'panics' });

    await expect(startTelemetry(settings, log, parts)).rejects.toBe(bug);
    expect(released).toEqual(['tracing']);
  });

  it('reports tracing that fails to shut down instead of failing the shutdown', async () => {
    const { parts, log, settings, transport } = setup({ tracingShutdown: 'fails' });
    const telemetry = await startTelemetry(settings, log, parts);
    transport.finishExporting();

    await telemetry?.shutdown();

    expect(log.warn).toHaveBeenCalledWith({ err: expect.any(TelemetryFailed) }, expect.any(String));
  });

  it('lets a panic shutting tracing down through, after closing the log export', async () => {
    const { parts, log, settings, transport, released, bug } = setup({
      tracingShutdown: 'panics',
    });
    const telemetry = await startTelemetry(settings, log, parts);
    transport.becomeReady();
    transport.finishExporting();

    await expect(telemetry?.shutdown()).rejects.toBe(bug);
    expect(released).toEqual(['logs flushed', 'tracing']);
  });

  function setup(input: { transport?: 'fails' | 'panics'; tracingShutdown?: 'fails' | 'panics' }) {
    const released: string[] = [];
    const bug = new Panic({ message: faker.lorem.sentence() });
    const tracer = mock<Tracer>();
    const transport = new FakeLogTransport(() => released.push('logs flushed'));
    const parts: TelemetryParts = {
      startTracing: vi.fn(async () => ({
        tracer,
        shutdown: async () => {
          released.push('tracing');
          if (input.tracingShutdown === 'panics') throw bug;
          if (input.tracingShutdown === 'fails') {
            return Result.err(new TelemetryFailed({ message: faker.lorem.sentence() }));
          }
          return Result.ok();
        },
      })),
      openLogTransport: vi.fn(() => {
        if (input.transport === 'panics') throw bug;
        if (input.transport === 'fails') {
          return Result.err(new TelemetryFailed({ message: faker.lorem.sentence() }));
        }
        return Result.ok(transport);
      }),
    };
    const settings: TelemetrySettings = { serviceName: faker.word.noun(), forwarded: {} };
    return { parts, log: mock<WarningLog>(), settings, transport, tracer, released, bug };
  }
});

function nextTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
