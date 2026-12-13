import type { AgentCallTotals } from '../domain/agent-call.js';
import type { MetricsSummary, OperationalTotals } from '../domain/metrics.js';

/**
 * One line for a PR footer or a status line, e.g. "whole run: 9 agent calls · 412k tokens ·
 * $1.84 · this machine: 2 slices · 1 review round · 18m 3s". Cost and tokens are what the agents
 * reported; a total that some calls did not report says how many calls it covers, and one that
 * holds calls whose accounting fell short says how many.
 */
export function formatSummary({ wholeRun, thisMachine }: MetricsSummary): string {
  return [
    `whole run: ${agentCallParts(wholeRun).join(' · ')}`,
    `this machine: ${operationalParts(thisMachine).join(' · ')}`,
  ].join(' · ');
}

function agentCallParts(totals: AgentCallTotals): string[] {
  const calls = plural(totals.calls, 'agent call');
  if (totals.calls === 0) return [calls];
  const tokens = reportedTotal(
    totals.tokens,
    totals.tokensReported,
    totals.calls,
    (count) => `${compact(count)} tokens`,
  );
  const cost = reportedTotal(
    totals.costUsd,
    totals.costReported,
    totals.calls,
    (usd) => `$${usd.toFixed(2)}`,
  );
  return [
    calls,
    tokens ? `${tokens}${incompleteNote(totals.tokensIncomplete)}` : 'tokens unknown',
    cost ?? 'cost unknown',
  ];
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

/** `undefined` when no call reported the value, so nothing unknown reads as zero. */
function reportedTotal(
  total: number | undefined,
  reported: number,
  calls: number,
  format: (total: number) => string,
): string | undefined {
  if (total === undefined) return undefined;
  return reported === calls ? format(total) : `${format(total)} from ${reported} of ${calls} calls`;
}

function compact(count: number): string {
  return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
    .format(count)
    .toLowerCase();
}

/** Calls whose accounting fell short make their tokens a lower bound, so the line says how many. */
function incompleteNote(calls: number): string {
  return calls > 0 ? ` (${plural(calls, 'call')} incomplete)` : '';
}

function operationalParts(totals: OperationalTotals): string[] {
  return [
    plural(totals.slicesCommitted, 'slice'),
    plural(totals.reviewRounds, 'review round'),
    duration(totals.durationMs),
    ...(totals.retries > 0 ? [plural(totals.retries, 'retry', 'retries')] : []),
  ];
}

function duration(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}
