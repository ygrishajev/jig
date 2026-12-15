import { faker } from '@faker-js/faker';
import { type Context, ROOT_CONTEXT, trace } from '@opentelemetry/api';
import { type Logger, type LogRecord, SeverityNumber } from '@opentelemetry/api-logs';
import { Panic } from 'better-result';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';

import { exportedLogDestination } from './log-destination.js';

describe('exportedLogDestination', () => {
  it('emits a record with its time, severity, message and nested fields, leaving out the host and process', () => {
    const { logger, emitted } = setup({ context: ROOT_CONTEXT });
    const fields = { slice: { id: faker.string.uuid(), attempts: [faker.number.int()] } };
    const message = faker.lorem.sentence();
    const before = Date.now();

    logger.warn(fields, message);

    const [record] = emitted;
    expect(record).toMatchObject({
      severityNumber: SeverityNumber.WARN,
      severityText: 'WARN',
      body: message,
      attributes: fields,
    });
    expect(record.timestamp).toBeGreaterThanOrEqual(before);
    expect(record.timestamp).toBeLessThanOrEqual(Date.now());
    expect(record.attributes).not.toHaveProperty('pid');
    expect(record.attributes).not.toHaveProperty('hostname');
  });

  it('maps every Pino level to its severity, and a level of its own to an unspecified one', () => {
    const { logger, emitted, destination } = setup({ context: ROOT_CONTEXT });

    for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const) {
      logger[level](faker.lorem.sentence());
    }
    destination.write(JSON.stringify({ time: Date.now(), level: 35, msg: faker.lorem.word() }));

    expect(
      emitted.map(({ severityNumber, severityText }) => ({ severityNumber, severityText })),
    ).toStrictEqual([
      { severityNumber: SeverityNumber.TRACE, severityText: 'TRACE' },
      { severityNumber: SeverityNumber.DEBUG, severityText: 'DEBUG' },
      { severityNumber: SeverityNumber.INFO, severityText: 'INFO' },
      { severityNumber: SeverityNumber.WARN, severityText: 'WARN' },
      { severityNumber: SeverityNumber.ERROR, severityText: 'ERROR' },
      { severityNumber: SeverityNumber.FATAL, severityText: 'FATAL' },
      { severityNumber: SeverityNumber.UNSPECIFIED, severityText: undefined },
    ]);
  });

  it('emits a line holding only its time and level with no body, and treats a line without either, or not JSON, as a bug in its own logger', () => {
    const { destination, emitted } = setup({ context: ROOT_CONTEXT });
    const time = Date.now();

    destination.write(JSON.stringify({ time, level: 30 }));
    const broken = [
      faker.lorem.sentence(),
      JSON.stringify({ level: 30, msg: faker.lorem.sentence() }),
      JSON.stringify({ time, msg: faker.lorem.sentence() }),
    ].map((line) => () => destination.write(line));

    for (const write of broken) expect(write).toThrow(Panic);
    expect(emitted).toEqual([
      expect.objectContaining({ timestamp: time, body: undefined, attributes: {} }),
    ]);
  });

  it('joins each record to the context current when it is written, an explicitly empty one included', () => {
    const correlated = trace.setSpanContext(ROOT_CONTEXT, {
      traceId: faker.string.hexadecimal({ length: 32, casing: 'lower', prefix: '' }),
      spanId: faker.string.hexadecimal({ length: 16, casing: 'lower', prefix: '' }),
      traceFlags: 1,
    });
    const { logger, emitted, contextNow } = setup({ context: correlated });

    logger.info(faker.lorem.sentence());
    contextNow(ROOT_CONTEXT);
    logger.info(faker.lorem.sentence());

    expect(emitted.map((record) => record.context)).toEqual([correlated, ROOT_CONTEXT]);
  });

  function setup(input: { context: Context }) {
    const emitted: LogRecord[] = [];
    const recording: Logger = { emit: (record) => void emitted.push(record), enabled: () => true };
    let current = input.context;
    const destination = exportedLogDestination(recording, { currentLogContext: () => current });
    return {
      destination,
      logger: pino({ level: 'trace' }, destination),
      emitted,
      contextNow: (context: Context) => {
        current = context;
      },
    };
  }
});
