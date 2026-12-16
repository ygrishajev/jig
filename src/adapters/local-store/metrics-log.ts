import { Result } from 'better-result';
import { appendFileSync, existsSync, mkdirSync, readFileSync, truncateSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

import type { AgentCall } from '../../domain/agent-call.js';
import { stepLocationSchema } from '../../domain/events.js';
import { type MetricRecord, type MetricsSummary, summarizeMetrics } from '../../domain/metrics.js';
import { outcomeTypeSchema } from '../../domain/outcome.js';
import { type RunId, runIdSchema } from '../../domain/run-id.js';
import { messageOf } from '../../failures/messages.js';
import { MetricsLogCorrupt } from '../../ports/run-state-failures.js';
import { stateDirectory } from './run-paths.js';

/**
 * Appends step and retry records to `.jig/<runId>/state/metrics.jsonl`, one JSON object per line,
 * across every invocation of the run on this machine. Appends are synchronous so records keep event order.
 * A record counts once its line is complete: a process killed mid-append can only leave the
 * last line without its newline, so that tail is ignored on read and cut off before the next
 * append. A complete line that is not a record cannot come from a crash, so it is reported as `MetricsLogCorrupt`.
 */
export class MetricsLog {
  private readonly file: string;

  private tornTailRemoved = false;

  constructor(repoRoot: string, runId: RunId) {
    this.file = path.join(stateDirectory(repoRoot, runId), 'metrics.jsonl');
  }

  append(record: MetricRecord): void {
    mkdirSync(path.dirname(this.file), { recursive: true });
    if (!this.tornTailRemoved) {
      this.removeTornTail();
      this.tornTailRemoved = true;
    }
    appendFileSync(this.file, `${JSON.stringify(record)}\n`);
  }

  private removeTornTail(): void {
    if (!existsSync(this.file)) return;
    const contents = readFileSync(this.file);
    const completeLength = contents.lastIndexOf('\n') + 1;
    if (completeLength < contents.length) truncateSync(this.file, completeLength);
  }

  /** The run's totals: its agent calls from wherever they ran, its steps from this machine's log. */
  summary(agentCalls: readonly AgentCall[]): Result<MetricsSummary, MetricsLogCorrupt> {
    return this.readAll().map((records) => summarizeMetrics(agentCalls, records));
  }

  readAll(): Result<MetricRecord[], MetricsLogCorrupt> {
    if (!existsSync(this.file)) return Result.ok([]);
    const records: MetricRecord[] = [];
    for (const [index, line] of completeLines(readFileSync(this.file, 'utf-8')).entries()) {
      const record = this.parseLine(line, index + 1);
      if (record.isErr()) return Result.err(record.error);
      records.push(record.value);
    }
    return Result.ok(records);
  }

  private parseLine(line: string, lineNumber: number): Result<MetricRecord, MetricsLogCorrupt> {
    return Result.try({
      try: (): unknown => JSON.parse(line),
      catch: (cause) => this.notARecord(lineNumber, messageOf(cause)),
    }).andThen((json) => {
      const parsed = metricRecordSchema.safeParse(json);
      return parsed.success
        ? Result.ok(parsed.data)
        : Result.err(this.notARecord(lineNumber, parsed.error.message));
    });
  }

  private notARecord(lineNumber: number, detail: string): MetricsLogCorrupt {
    return new MetricsLogCorrupt({
      message: `Line ${lineNumber} of ${this.file} is not a metric record: ${detail}`,
    });
  }
}

function completeLines(contents: string): string[] {
  return contents
    .slice(0, contents.lastIndexOf('\n') + 1)
    .split('\n')
    .filter(Boolean);
}

const metricRecordSchema: z.ZodType<MetricRecord, z.ZodTypeDef, unknown> = z.discriminatedUnion(
  'kind',
  [
    z.object({
      kind: z.literal('step'),
      at: z.string(),
      runId: runIdSchema,
      location: stepLocationSchema,
      outcome: outcomeTypeSchema,
      durationMs: z.number(),
      commit: z
        .object({
          sha: z.string(),
          filesChanged: z.number(),
          insertions: z.number(),
          deletions: z.number(),
        })
        .optional(),
    }),
    z.object({
      kind: z.literal('retry'),
      at: z.string(),
      runId: runIdSchema,
      location: stepLocationSchema,
      reason: z.string(),
    }),
  ],
);
