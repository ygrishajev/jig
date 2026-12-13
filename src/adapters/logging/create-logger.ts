import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { type DestinationStream, type Logger, pino } from 'pino';
import pretty from 'pino-pretty';

import type { LogFormat } from '../../ports/observability.js';

/** Where a logger writes: the console, and any destination its records are exported through. */
export interface LogStreams {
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
  { console = consoleStream(format), exported }: LogStreams = {},
): Logger {
  if (!exported) return pino({ level }, console);
  return pino({ level }, pino.multistream(streamsAt(level, [console, exported])));
}

function consoleStream(format: LogFormat): DestinationStream {
  if (format === 'json') return pino.destination({ dest: 1, sync: true });
  return pretty({ sync: true, ignore: 'pid,hostname,event,runId,at', translateTime: 'HH:MM:ss' });
}

function streamsAt(level: string, streams: DestinationStream[]): pino.StreamEntry[] {
  return streams.map((stream) => ({ level: level as pino.Level, stream }));
}

/**
 * The console logger plus a JSON log file for the run, so a run can be inspected afterwards
 * whatever the console showed.
 */
export function createRunLogger(
  format: LogFormat,
  logFile: string,
  level = 'info',
  { console = consoleStream(format), exported }: LogStreams = {},
): Logger {
  mkdirSync(path.dirname(logFile), { recursive: true });
  const file = pino.destination({ dest: logFile, sync: true });
  return pino(
    { level },
    pino.multistream(streamsAt(level, [console, file, ...(exported ? [exported] : [])])),
  );
}
