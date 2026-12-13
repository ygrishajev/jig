import type { Context } from '@opentelemetry/api';
import { type AnyValueMap, type Logger, SeverityNumber } from '@opentelemetry/api-logs';
import { panic, Result } from 'better-result';
import { z } from 'zod';

/** The context a log record written now joins: a run's step or run span, or none. */
export interface CurrentLogContext {
  currentLogContext(): Context;
}

/** Where a logger writes each record, one JSON line per call, as Pino's destinations take them. */
export interface LogDestination {
  write(line: string): void;
}

/**
 * Emits each JSON log line as an OpenTelemetry log record in the context `context` gives at the
 * moment it is written. The process and host fields are left out: the SDK's resource carries them.
 */
export function exportedLogDestination(logger: Logger, context: CurrentLogContext): LogDestination {
  return {
    write: (line) => {
      const { time, level, msg, pid: _pid, hostname: _hostname, ...attributes } = parsedLine(line);
      logger.emit({
        timestamp: time,
        ...severityOf(level),
        body: msg,
        attributes: attributes as AnyValueMap,
        context: context.currentLogContext(),
      });
    },
  };
}

/** jig's own logger wrote the line, so one that does not parse is a bug, not a failure. */
function parsedLine(line: string): z.infer<typeof logLineSchema> {
  const parsed = Result.try(() => JSON.parse(line) as unknown);
  if (parsed.isErr()) return panic('A log line is not JSON', parsed.error);
  const record = logLineSchema.safeParse(parsed.value);
  if (!record.success) return panic('A log line has no time or level', record.error);
  return record.data;
}

const logLineSchema = z
  .object({ time: z.number(), level: z.number(), msg: z.string().optional() })
  .passthrough();

function severityOf(level: number): { severityNumber: SeverityNumber; severityText?: string } {
  return SEVERITIES[level] ?? { severityNumber: SeverityNumber.UNSPECIFIED };
}

/** Pino's numeric levels, as OpenTelemetry severities. */
const SEVERITIES: Record<number, { severityNumber: SeverityNumber; severityText: string }> = {
  10: { severityNumber: SeverityNumber.TRACE, severityText: 'TRACE' },
  20: { severityNumber: SeverityNumber.DEBUG, severityText: 'DEBUG' },
  30: { severityNumber: SeverityNumber.INFO, severityText: 'INFO' },
  40: { severityNumber: SeverityNumber.WARN, severityText: 'WARN' },
  50: { severityNumber: SeverityNumber.ERROR, severityText: 'ERROR' },
  60: { severityNumber: SeverityNumber.FATAL, severityText: 'FATAL' },
};
