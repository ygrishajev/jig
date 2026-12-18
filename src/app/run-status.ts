import { Result } from 'better-result';

import type { OutputFileName } from '../domain/diagnostics.js';
import type { MetricsSummary } from '../domain/metrics.js';
import { runDiagnostics } from '../domain/run-diagnostics.js';
import type { RunId } from '../domain/run-id.js';
import type { RunState } from '../domain/run-state.js';
import type { RunDocumentFile, RunOutputFile, RunRecords } from '../ports/run-records.js';
import type { MetricsLogCorrupt } from '../ports/run-state-failures.js';
import type { RunStoreCatalog, RunStoreFailure, RunStoreSetupInvalid } from '../ports/run-store.js';
import { RunRequestInvalid } from './errors.js';
import {
  type OperationContext,
  prepareRepository,
  type RepositoryPreparationFailure,
  type RepositorySources,
} from './repository-preparation.js';
import { openRunStore } from './run-stores.js';
import { formatSummary } from './run-summary.js';

export interface StatusInput {
  runId: RunId;
  /** A config file other than the repository's own, relative to its root. */
  configPath?: string;
}

export interface RunStatus {
  state: RunState;
  documents: RunDocumentFile[];
  /** The whole output of the run's failed commands this machine holds. */
  outputs: RunOutputFile[];
  /** The saved output of the failure the run is still stopped on; `path` is absent when this machine lacks it. */
  currentFailureOutput?: { name: OutputFileName; path: string | undefined };
  metrics: MetricsSummary;
  /** The run's totals as one line, as a PR footer shows them. */
  metricsLine: string;
}

/** Why `readRunStatus` has no status to show. */
export type RunStatusFailure =
  | RepositoryPreparationFailure
  | RunStoreSetupInvalid
  | RunStoreFailure
  | RunRequestInvalid
  | MetricsLogCorrupt;

export interface StatusCapabilities extends RepositorySources {
  context(): OperationContext;
  runRecordsAt(repoRoot: string): RunRecords;
  runStoresAt(repoRoot: string): RunStoreCatalog;
}

/**
 * Where a run is, read from the same stores a run saves to without changing any of them or this
 * machine's refs; metrics and documents are this machine's. It asks for no credential and starts
 * no sandbox, but still refuses an environment or saved credentials it cannot read.
 */
export function readRunStatus(
  capabilities: StatusCapabilities,
  { runId, configPath }: StatusInput,
): Promise<Result<RunStatus, RunStatusFailure>> {
  return Result.gen(async function* () {
    const { repoRoot, config } = yield* Result.await(
      prepareRepository(capabilities.context(), capabilities, configPath),
    );
    const store = yield* Result.await(openRunStore(capabilities.runStoresAt(repoRoot), config));
    const state = yield* Result.await(store.peek(runId));
    if (!state) {
      return Result.err(new RunRequestInvalid({ message: `No run found with id "${runId}".` }));
    }
    const records = capabilities.runRecordsAt(repoRoot);
    const metrics = yield* records.metricsSummary(state);
    return Result.ok({
      state,
      documents: records.documents(runId),
      outputs: records.outputFiles(runId),
      currentFailureOutput: currentFailureOutput(state, records),
      metrics,
      metricsLine: formatSummary(metrics),
    });
  });
}

function currentFailureOutput(
  state: RunState,
  records: RunRecords,
): RunStatus['currentFailureOutput'] {
  const failure = runDiagnostics(state).lastVerificationFailure;
  if (!failure?.current || !failure.output.captured || !failure.output.file) return undefined;
  const name = failure.output.file;
  return { name, path: records.outputFile(state.runId, name) };
}
