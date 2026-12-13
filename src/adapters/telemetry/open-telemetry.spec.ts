import { faker } from '@faker-js/faker';
import { ROOT_CONTEXT, type Tracer } from '@opentelemetry/api';
import { describe, expect, it } from 'vitest';

import type { TelemetrySettings } from '../../config/environment.js';
import { sandboxTelemetryEnvironment, startTelemetry } from './open-telemetry.js';

describe('telemetry', () => {
  it('starts nothing when telemetry is off', async () => {
    let observerBuilt = false;

    const telemetry = await startTelemetry(undefined, async () => {
      observerBuilt = true;
      return { currentLogContext: () => ROOT_CONTEXT };
    });

    expect(telemetry).toBeUndefined();
    expect(observerBuilt).toBe(false);
  });

  it.each([
    ['exports logs when they are eligible', true],
    ['exports no logs when they are not', false],
  ])('starts tracing over the observer it built, and %s', async (_case, exportsLogs) => {
    const tracers: Tracer[] = [];
    const observer = { currentLogContext: () => ROOT_CONTEXT };

    const telemetry = await startTelemetry(aTelemetrySetting({ exportsLogs }), async (tracer) => {
      tracers.push(tracer);
      return observer;
    });
    await telemetry?.shutdown();

    expect(telemetry?.observer).toBe(observer);
    expect(tracers).toHaveLength(1);
    expect(telemetry?.logDestination !== undefined).toBe(exportsLogs);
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
});

function aTelemetrySetting({
  serviceName = faker.word.noun(),
  forwarded = {},
  exportsLogs = faker.datatype.boolean(),
}: Partial<TelemetrySettings> = {}): TelemetrySettings {
  return { serviceName, forwarded, exportsLogs };
}
