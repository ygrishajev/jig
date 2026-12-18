import type { Result } from 'better-result';

import type { OutputFileName } from '../domain/diagnostics.js';
import type { InvocationStatus } from '../domain/invocation-status.js';
import type { MetricsSummary } from '../domain/metrics.js';
import type { RunId } from '../domain/run-id.js';
import type { RunPhase, RunState } from '../domain/run-state.js';
import type { LocalStateUnwritable } from './local-state.js';
import type { MetricsLogCorrupt } from './run-state-failures.js';

/** The records a run keeps on this machine, and where an invocation leaves how it ended. */
export interface InvocationRecords extends RunRecords {
  /** Replaces the result and documents of the invocation that stopped with `status`. */
  recordInvocation(invocation: InvocationRecord): Promise<Result<void, LocalStateUnwritable>>;
}

/** This machine's record of the invocations it ran for a run, read without changing it. */
export interface RunRecords {
  /** The agent calls `state` saved, and the steps every invocation on this machine ran. */
  metricsSummary(state: RunState): Result<MetricsSummary, MetricsLogCorrupt>;
  /** The documents this machine holds for the run; a run that has not produced one has no file. */
  documents(runId: RunId): RunDocumentFile[];
  /** The whole output of the run's failed commands this machine holds, oldest first. */
  outputFiles(runId: RunId): RunOutputFile[];
  /** Where this machine holds one saved output, or undefined when it does not hold it. */
  outputFile(runId: RunId, name: OutputFileName): string | undefined;
}

export interface RunDocumentFile {
  name: RunDocument;
  path: string;
}

export interface RunOutputFile {
  name: OutputFileName;
  path: string;
}

/** How an invocation ended, and the text of each document; a document without text is removed. */
export interface InvocationRecord {
  runId: RunId;
  result: InvocationResult;
  documents: RunDocumentContents;
}

/** How an invocation ended, as CI reads it instead of output that also carries what an agent printed. */
export interface InvocationResult {
  status: InvocationStatus;
  phase: RunPhase;
  complete: boolean;
  blockedReason: string | undefined;
  metrics: MetricsSummary;
}

export type RunDocumentContents = Record<RunDocument, string | undefined>;

/** The markdown a run leaves for a person to read, in the order `jig status` lists them. */
export const RUN_DOCUMENTS = [
  'design.md',
  'plan.md',
  'design-review.md',
  'PR_DESCRIPTION.md',
] as const;

export type RunDocument = (typeof RUN_DOCUMENTS)[number];
