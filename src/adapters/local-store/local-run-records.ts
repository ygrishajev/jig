import type { Result } from 'better-result';

import type { OutputFileName } from '../../domain/diagnostics.js';
import type { MetricsSummary } from '../../domain/metrics.js';
import type { RunId } from '../../domain/run-id.js';
import type { RunState } from '../../domain/run-state.js';
import type { LocalStateUnwritable } from '../../ports/local-state.js';
import type {
  InvocationRecord,
  InvocationRecords,
  RunDocumentFile,
  RunOutputFile,
} from '../../ports/run-records.js';
import type { MetricsLogCorrupt } from '../../ports/run-state-failures.js';
import { FailedOutputFiles } from './failed-output-files.js';
import { MetricsLog } from './metrics-log.js';
import { RunArtefacts } from './run-artefacts.js';

/**
 * What `.jig/<id>/` holds for a run on this machine: its metrics log and documents under
 * `state/`, and the whole output of its failed commands under `output/`.
 * The run's agent calls come from its state, so its totals hold wherever the calls ran.
 */
export class LocalRunRecords implements InvocationRecords {
  private readonly artefacts: RunArtefacts;
  private readonly outputs: FailedOutputFiles;

  constructor(private readonly repoRoot: string) {
    this.artefacts = new RunArtefacts(repoRoot);
    this.outputs = new FailedOutputFiles(repoRoot);
  }

  metricsSummary(state: RunState): Result<MetricsSummary, MetricsLogCorrupt> {
    return new MetricsLog(this.repoRoot, state.runId).summary(state.agentCalls);
  }

  documents(runId: RunId): RunDocumentFile[] {
    return this.artefacts.documents(runId);
  }

  outputFiles(runId: RunId): RunOutputFile[] {
    return this.outputs.list(runId);
  }

  outputFile(runId: RunId, name: OutputFileName): string | undefined {
    return this.outputs.locate(runId, name);
  }

  recordInvocation(invocation: InvocationRecord): Promise<Result<void, LocalStateUnwritable>> {
    return this.artefacts.write(invocation);
  }
}
