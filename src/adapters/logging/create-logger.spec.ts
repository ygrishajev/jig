import { faker } from '@faker-js/faker';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { DestinationStream } from 'pino';
import { describe, expect, it } from 'vitest';

import { tempDirectory } from '../../../tests/support/temp-directory.js';
import { ConfigInvalid } from '../../config/errors.js';
import { SandboxUnavailable } from '../../ports/agent-session.js';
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
  it('logs at info unless given a level', () => {
    const { lines, streams } = capturingStreams();
    const kept = faker.lorem.sentence();
    const logger = createConsoleLogger('json', undefined, streams);

    logger.debug(faker.lorem.sentence());
    logger.info(kept);

    expect(lines(streams.console).map((line) => line.msg)).toEqual([kept]);
  });

  it('shows a person each record as a timed line without the fields the console repeats, and still exports it as JSON', () => {
    const { lines, written, streams } = capturingStreams();
    const message = faker.lorem.sentence();
    const shown = faker.string.alpha(12);
    const repeated = {
      event: faker.string.alpha(12),
      runId: faker.string.alpha(12),
      at: faker.string.alpha(12),
    };
    const logger = createConsoleLogger('pretty', 'info', streams);

    logger.info({ ...repeated, shown }, message);

    const [line] = written(streams.console);
    expect(line).toMatch(/^\[\d{2}:\d{2}:\d{2}\]/);
    expect(line).toContain(message);
    expect(line).toContain(shown);
    for (const value of Object.values(repeated)) {
      expect(line).not.toContain(value);
    }
    expect(lines(streams.exported)).toEqual([expect.objectContaining({ ...repeated, shown })]);
  });
});

describe('createRunLogger', () => {
  it("writes JSON lines at or above its level into the run's log file, the console and the exported destination, creating its directory", async () => {
    const { lines, written, streams } = capturingStreams();
    const logFile = path.join(await tempDirectory('jig-logger-'), faker.word.noun(), 'run.log');
    const kept = faker.lorem.sentence();
    const logger = createRunLogger('pretty', logFile, 'debug', streams);

    logger.trace(faker.lorem.sentence());
    logger.debug({ runId: faker.string.alphanumeric(8) }, kept);
    logger.flush();

    const fileLines = readFileSync(logFile, 'utf-8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(fileLines).toEqual([expect.objectContaining({ level: 20, msg: kept })]);
    expect(lines(streams.exported)).toEqual(fileLines);
    expect(written(streams.console)).toEqual([expect.stringContaining(kept)]);
  });
});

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
    const runLogger = createRunLogger('json', logFile, 'info', { console: consoleDestination });
    if ('failure' in input) {
      createConsoleLogger('json', 'info', { console: consoleDestination }).error(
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

/** Destinations that keep what a logger writes, so a spec reads it back as lines. */
function capturingStreams() {
  const captured = new Map<DestinationStream, string[]>();
  const capturing = (): DestinationStream => {
    const lines: string[] = [];
    const stream: DestinationStream = { write: (line) => void lines.push(line) };
    captured.set(stream, lines);
    return stream;
  };
  const written = (stream: DestinationStream) => captured.get(stream) ?? [];
  return {
    streams: { console: capturing(), exported: capturing() },
    written,
    lines: (stream: DestinationStream) =>
      written(stream).map((line): Record<string, unknown> => JSON.parse(line)),
  };
}
