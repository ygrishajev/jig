import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { type DestinationStream, type Logger, pino } from 'pino';
import { prettyFactory } from 'pino-pretty';

import type { LogFormat } from '../../ports/observability.js';

/** Where a logger writes: the terminal its console format goes to, and any exported destination. */
export interface LogStreams {
  /** Standard output unless given. */
  console?: DestinationStream;
  exported?: DestinationStream;
}

/** Pretty for a person at a terminal, JSON lines everywhere else (CI, pipes, files). */
export function defaultLogFormat(stream: { isTTY?: boolean } = process.stdout): LogFormat {
  return stream.isTTY ? 'pretty' : 'json';
}

export function createConsoleLogger(
  format: LogFormat,
  level = 'info',
  streams: LogStreams = {},
): Logger {
  return loggerOver(level, [consoleIn(format, streams)], streams.exported);
}

function loggerOver(
  level: string,
  streams: DestinationStream[],
  exported: DestinationStream | undefined,
): Logger {
  const every = exported ? [...streams, exported] : streams;
  return pino(
    { level },
    pino.multistream(every.map((stream) => ({ level: level as pino.Level, stream }))),
  );
}

/** JSON lines as they are, or each line prettified for a person, without the fields they repeat. */
function consoleIn(
  format: LogFormat,
  { console = standardOutput() }: LogStreams,
): DestinationStream {
  if (format === 'json') return console;
  const prettified = prettyFactory({
    ignore: 'pid,hostname,event,runId,at',
    translateTime: 'HH:MM:ss',
  });
  return { write: (line) => console.write(prettified(line)) };
}

/** Synchronous, so a line logged just before the process exits still reaches the terminal. */
function standardOutput(): DestinationStream {
  return pino.destination({ dest: 1, sync: true });
}

/**
 * The console logger plus a JSON log file for the run, so a run can be inspected afterwards
 * whatever the console showed.
 */
export function createRunLogger(
  format: LogFormat,
  logFile: string,
  level: string,
  streams: LogStreams = {},
): Logger {
  mkdirSync(path.dirname(logFile), { recursive: true });
  const file = pino.destination({ dest: logFile, sync: true });
  return loggerOver(level, [consoleIn(format, streams), file], streams.exported);
}
