import { type AgentCall, type AgentCallTotals, totalAgentCalls } from './agent-call.js';
import type { StepLocation } from './events.js';
import type { OutcomeType } from './outcome.js';
import type { RunId } from './run-id.js';
import type { CommitSummary } from './usage.js';

/** What this machine logs about the steps it ran; the run's agent calls are saved in its state. */
export type MetricRecord =
  | {
      kind: 'step';
      at: string;
      runId: RunId;
      location: StepLocation;
      outcome: OutcomeType;
      durationMs: number;
      commit?: CommitSummary;
    }
  | { kind: 'retry'; at: string; runId: RunId; location: StepLocation; reason: string };

/** A run's totals: its agent calls wherever they ran, and the steps this machine ran. */
export interface MetricsSummary {
  wholeRun: AgentCallTotals;
  thisMachine: OperationalTotals;
}

/** The steps this machine ran for a run, across every invocation it ran. */
export interface OperationalTotals {
  durationMs: number;
  steps: number;
  retries: number;
  reviewRounds: number;
  slicesCommitted: number;
  linesChanged: number;
}

export function summarizeMetrics(
  calls: readonly AgentCall[],
  records: readonly MetricRecord[],
): MetricsSummary {
  return { wholeRun: totalAgentCalls(calls), thisMachine: operationalTotals(records) };
}

function operationalTotals(records: readonly MetricRecord[]): OperationalTotals {
  const steps = records.filter((record) => record.kind === 'step');
  const commits = steps.flatMap((step) => (step.commit ? [step.commit] : []));
  return {
    durationMs: sum(steps.map((step) => step.durationMs)),
    steps: steps.length,
    retries: records.filter((record) => record.kind === 'retry').length,
    reviewRounds: steps.filter((step) => REVIEW_REJECTIONS.has(step.outcome)).length,
    slicesCommitted: new Set(
      steps.flatMap((step) =>
        step.commit && step.location.sliceId !== undefined ? [step.location.sliceId] : [],
      ),
    ).size,
    linesChanged: sum(commits.map((commit) => commit.insertions + commit.deletions)),
  };
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

/** Outcomes that send a slice back to its implementer with feedback. */
const REVIEW_REJECTIONS: ReadonlySet<OutcomeType> = new Set([
  'changesRequested',
  'rulesFixRequested',
]);
