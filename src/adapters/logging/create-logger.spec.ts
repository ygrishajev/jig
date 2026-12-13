import { faker } from '@faker-js/faker';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { DestinationStream } from 'pino';
import { describe, expect, it } from 'vitest';

import { aSpanIdentity, runId } from '../../../tests/support/builders.js';
import { tempDirectory } from '../../../tests/support/temp-directory.js';
import { ConfigInvalid } from '../../config/errors.js';
import { SandboxUnavailable } from '../../ports/agent-session.js';
import type { SpanIdentity } from '../../ports/observability.js';
import { RunStateInvalid } from '../../ports/run-state-failures.js';
import { createConsoleLogger, createRunLogger, defaultLogFormat } from './create-logger.js';

describe('defaultLogFormat', () => {
  it('logs pretty to a terminal and JSON lines anywhere else', () => {
    expect(defaultLogFormat({ isTTY: true })).toBe('pretty');
    expect(defaultLogFormat({ isTTY: false })).toBe('json');
    expect(defaultLogFormat({})).toBe('json');
  });
});

describe('createConsoleLogger', () => {
  it('logs at the level it is given, info by default', () => {
    expect(createConsoleLogger('json').level).toBe('info');
    expect(createConsoleLogger('pretty', 'warn').level).toBe('warn');
  });
});

describe('createRunLogger', () => {
  it("writes JSON lines at or above its level into the run's log file, creating its directory", async () => {
    const { logFile } = await setup({});
    const kept = faker.lorem.sentence();
    const logger = createRunLogger('pretty', logFile, { level: 'error' });

    logger.warn(faker.lorem.sentence());
    logger.error({ runId: faker.string.alphanumeric(8) }, kept);
    logger.flush();

    expect(linesOf(readFileSync(logFile, 'utf-8'))).toEqual([
      expect.objectContaining({ level: 50, msg: kept }),
    ]);
  });

  it('exports the records at or above its level, each with the span open when it was written', async () => {
    const { logger, exportedLines, spans } = await setup({ exporting: true, level: 'info' });
    const stepRecord = faker.lorem.sentence();
    const runRecord = faker.lorem.sentence();
    const stepSpan = aSpanIdentity();

    spans.open(stepSpan);
    logger.debug(faker.lorem.sentence());
    logger.child({ runId: runId() }).info(stepRecord);
    spans.open(undefined);
    logger.warn(runRecord);

    const [inStep, outsideSpans, ...others] = exportedLines();
    expect(inStep).toMatchObject({
      msg: stepRecord,
      trace_id: stepSpan.traceId,
      span_id: stepSpan.spanId,
      trace_flags: stepSpan.traceFlags,
    });
    expect(outsideSpans).toMatchObject({ msg: runRecord });
    expect(outsideSpans).not.toHaveProperty('trace_id');
    expect(others).toEqual([]);
  });

  it('writes the same correlated records to the console and the log file as it exports', async () => {
    const { logger, logFile, consoleLines, exportedLines, spans } = await setup({
      exporting: true,
    });
    spans.open(aSpanIdentity());

    logger.info(faker.lorem.sentence());
    logger.flush();

    expect(consoleLines()).toEqual(exportedLines());
    expect(linesOf(readFileSync(logFile, 'utf-8'))).toEqual(exportedLines());
  });

  it('adds no span fields when nothing is exported', async () => {
    const { logger, logFile, consoleLines } = await setup({});

    logger.info(faker.lorem.sentence());
    logger.flush();

    const written = [...consoleLines(), ...linesOf(readFileSync(logFile, 'utf-8'))];
    expect(written).toHaveLength(2);
    for (const line of written) expect(line).not.toHaveProperty('trace_id');
  });

  async function setup(input: { exporting?: boolean; level?: string }) {
    const directory = await tempDirectory('jig-logger-');
    const logFile = path.join(directory, faker.word.noun(), 'run.log');
    const consoleWritten: string[] = [];
    const exportedWritten: string[] = [];
    let openSpan: SpanIdentity | undefined;
    const logger = createRunLogger('json', logFile, {
      level: input.level,
      consoleDestination: { write: (line) => void consoleWritten.push(line) },
      exported: input.exporting
        ? {
            records: { write: (line) => void exportedWritten.push(line) },
            context: { currentLogSpan: () => openSpan },
          }
        : undefined,
    });
    return {
      logFile,
      logger,
      spans: {
        open: (span: SpanIdentity | undefined) => {
          openSpan = span;
        },
      },
      consoleLines: () => consoleWritten.flatMap(linesOf),
      exportedLines: () => exportedWritten.flatMap(linesOf),
    };
  }
});

function linesOf(written: string): Record<string, unknown>[] {
  return written
    .trim()
    .split('\n')
    .map((line): Record<string, unknown> => JSON.parse(line));
}

describe('logged failures', () => {
  it.each([
    ['a configuration failure', () => new ConfigInvalid({ message: faker.lorem.sentence() })],
    [
      'a failure split out of ConfigInvalid',
      () => new RunStateInvalid({ message: faker.lorem.sentence() }),
    ],
    [
      'a sandbox that did not start',
      () => new SandboxUnavailable({ message: faker.lorem.sentence() }),
    ],
    ['a plain error', () => new Error(faker.lorem.sentence())],
  ])('logs %s under its own identity on the console and in the run log', async (_case, create) => {
    const failure = create();
    const { logged } = await setup({ failure });

    for (const line of logged()) {
      expect(line.err).toMatchObject({ message: failure.message, stack: failure.stack });
      expect(line.err.type).toBe(failure.constructor.name);
      if ('_tag' in failure) expect(line.err._tag).toBe(failure._tag);
    }
    expect(logged()).toHaveLength(3);
  });

  it.each([
    ['null', () => null],
    ['a string', () => faker.lorem.sentence()],
    ['a number', () => faker.number.int()],
    ['an object without a message', () => ({ code: faker.string.alphanumeric(8) })],
  ])('logs %s thrown in place of an error as it is', async (_case, create) => {
    const failure = create();
    const { logged } = await setup({ failure });

    for (const line of logged()) {
      expect(line.err).toEqual(failure);
    }
    expect(logged()).toHaveLength(3);
  });

  async function setup(input: { failure?: unknown }) {
    const directory = await tempDirectory('jig-logger-failure-');
    const logFile = path.join(directory, 'run.log');
    const consoleLines: string[] = [];
    const consoleDestination: DestinationStream = {
      write: (line) => void consoleLines.push(line),
    };
    const message = faker.lorem.sentence();
    const runLogger = createRunLogger('json', logFile, { consoleDestination });
    if ('failure' in input) {
      createConsoleLogger('json', 'info', consoleDestination).error(
        { err: input.failure },
        message,
      );
      runLogger.error({ err: input.failure }, message);
      runLogger.flush();
    }
    const parse = (line: string): { err: Record<string, unknown> } => JSON.parse(line);
    return {
      runLogger,
      logged: () => [
        ...consoleLines.map(parse),
        ...readFileSync(logFile, 'utf-8').trim().split('\n').map(parse),
      ],
    };
  }
});
