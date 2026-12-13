import type { Result } from 'better-result';

import { type MetricsSummary, summarizeMetrics } from '../../domain/metrics.js';
import type { RunId } from '../../domain/run-id.js';
import type { RunState } from '../../domain/run-state.js';
import type { LocalStateUnwritable } from '../../ports/local-state.js';
import type {
  InvocationRecord,
  InvocationRecords,
  RunDocumentFile,
} from '../../ports/run-records.js';
import type { MetricsLogCorrupt } from '../../ports/run-state-failures.js';
import { MetricsLog } from './metrics-log.js';
import { RunArtefacts } from './run-artefacts.js';

/**
 * What `.jig/<id>/state/` holds for a run on this machine: its metrics log and its documents.
 * The run's agent calls come from its state, so its totals hold wherever the calls ran.
 */
export class LocalRunRecords implements InvocationRecords {
  private readonly artefacts: RunArtefacts;

  constructor(private readonly repoRoot: string) {
    this.artefacts = new RunArtefacts(repoRoot);
  }

  metricsSummary(state: RunState): Result<MetricsSummary, MetricsLogCorrupt> {
    return new MetricsLog(this.repoRoot, state.runId)
      .readAll()
      .map((records) => summarizeMetrics(state.agentCalls, records));
  }

  documents(runId: RunId): RunDocumentFile[] {
    return this.artefacts.documents(runId);
  }

  recordInvocation(invocation: InvocationRecord): Promise<Result<void, LocalStateUnwritable>> {
    return this.artefacts.write(invocation);
  }
}
