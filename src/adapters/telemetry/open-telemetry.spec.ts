import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import { sandboxTelemetryEnvironment } from './open-telemetry.js';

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
