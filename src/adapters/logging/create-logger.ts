import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { type DestinationStream, type Logger, pino } from 'pino';
import pretty from 'pino-pretty';

import type { CurrentLogContext, LogFormat, LogRecordSink } from '../../ports/observability.js';
import { CORRELATION_FIELDS, correlationFields } from '../telemetry/log-export.js';

/** Where a run's records are exported, and the span a record written now belongs to. */
export interface RunLogExport {
  records: LogRecordSink;
  context: CurrentLogContext;
}

/** Pretty for a person at a terminal, JSON lines everywhere else (CI, pipes, files). */
export function defaultLogFormat(stream: { isTTY?: boolean } = process.stdout): LogFormat {
  return stream.isTTY ? 'pretty' : 'json';
}

export function createConsoleLogger(
  format: LogFormat,
  level = 'info',
  consoleDestination: DestinationStream = consoleStream(format),
): Logger {
  return pino({ level }, consoleDestination);
}

function consoleStream(format: LogFormat): DestinationStream {
  if (format === 'json') return pino.destination({ dest: 1, sync: true });
  return pretty({
    sync: true,
    ignore: ['pid', 'hostname', 'event', 'runId', 'at', ...CORRELATION_FIELDS].join(','),
    translateTime: 'HH:MM:ss',
  });
}

/**
 * The console logger plus a JSON log file for the run, so a run can be inspected afterwards
 * whatever the console showed. With an export, every record, a child logger's included, also goes
 * there and carries the span it was written in.
 */
export function createRunLogger(
  format: LogFormat,
  logFile: string,
  {
    level = 'info',
    consoleDestination = consoleStream(format),
    exported,
  }: { level?: string; consoleDestination?: DestinationStream; exported?: RunLogExport } = {},
): Logger {
  mkdirSync(path.dirname(logFile), { recursive: true });
  return pino(
    {
      level,
      ...(exported && { mixin: () => correlationFields(exported.context.currentLogSpan()) }),
    },
    pino.multistream([
      { level, stream: consoleDestination },
      { level, stream: pino.destination({ dest: logFile, sync: true }) },
      ...(exported ? [{ level, stream: exported.records }] : []),
    ]),
  );
}
