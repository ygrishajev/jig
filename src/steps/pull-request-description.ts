import {
  type CompletionEvidence,
  reusedCompletion,
  reusedCompletionReport,
} from '../domain/completion-reuse.js';
import {
  unresolvedFindings,
  wholeRunFulfillment,
  wholeRunVerification,
} from '../domain/final-check.js';
import { type PlanStepOutcome, planStepOutcomes } from '../domain/plan-coverage.js';
import type { FinalCheckResult, RunStateIn } from '../domain/run-state.js';
import { sliceStopReason } from '../domain/settings.js';
import { type Slice, slicesInOrder } from '../domain/slice.js';

export const DEFAULT_PR_TEMPLATE = [
  '## What',
  '',
  '<!-- In plain words, with no code, paths or jargon. Problem first: the problem and who meets it. Then the result for the people the change affects: what a user or operator can do or see now, or, for an internal change, what a maintainer, reviewer or contributor can do or see now. -->',
  '',
  '## Why',
  '',
  '<!-- In plain words. Problem first, in this order: the problem the change solves, then why solving it matters, then what a maintainer gains from it. When the change is one part of a larger effort, say what that effort is and what this part adds. -->',
  '',
  '## How',
  '',
  '<!-- For reviewers, from the actual diff and commits. Where to look: the core files that carry the change, each with what to read in it; then the mechanical ripple, summarized in a line with the reason it follows; then the docs and rules updates. Then one subsection per idea: concise before/after pseudocode, a concrete example of the benefit, and the cost. Then decisions and limits, for a reviewer who has read neither the design nor the code and lifted from the design because it stays collapsed: for each decision the problem it settles in plain words, the choice, the alternatives rejected and its cost; then non-goals, deferred work, assumptions, and any inconsistency a reviewer will notice, explained. Explain each term where it first appears, and leave out a kind of entry that has nothing to report. Then the deciding sources: the request, design, plan or code that settled each decision, with a link to the spec section the change depends on. -->',
  '',
  '## Verification',
  '',
  '<!-- The commands that were run and what they reported. Say what could not be run. -->',
  '',
  '## Deletions and deviations',
  '',
  '<!-- Requirements not met or changed, work left unfinished and why. Write "None" if none. -->',
].join('\n');

/**
 * The describer's filled-in template, or — when it failed — the repo's own template, or a plain
 * summary; jig's own verification report, from the recorded run state rather than the describer's
 * claims; what the whole-run final check decided; every unfinished slice and unresolved finding
 * under a heading jig owns; then the design and the plan, collapsed, with each plan step marked
 * done or not done from the recorded slices.
 */
export function renderPullRequest(
  state: RunStateIn<'describing'>,
  input: { filled?: string; template?: string; verifyCommand?: string },
): string {
  const lead = input.filled ?? input.template ?? plainSummary(state);
  return [
    lead,
    verificationBlock(state.slices, input.verifyCommand),
    wholeRunBlock(state),
    ...deviationsBlock(state),
    ...planningDocs(state),
  ]
    .join('\n\n')
    .trimEnd();
}
function plainSummary({ plan }: RunStateIn<'describing'>): string {
  return ['## Summary', '', plan.summary, '', '## Approach', '', plan.approach].join('\n');
}

function verificationBlock(slices: Slice[], verifyCommand?: string): string {
  return ['### Verification by jig', '', verificationReport(slices, verifyCommand)].join('\n');
}

/** What jig itself verified, per slice from the recorded run state — never the describer's claims. */
function verificationReport(slices: Slice[], verifyCommand?: string): string {
  if (!verifyCommand) return 'No verify command is configured, so jig ran no checks.';
  const ordered = slicesInOrder(slices);
  const command = ordered[0]?.verification?.command;
  if (
    command !== undefined &&
    ordered.every((slice) => slice.status === 'approved' && slice.verification?.command === command)
  ) {
    return `\`${command}\` passed in the sandbox on every slice (${ordered.length}/${ordered.length}).`;
  }
  return ordered
    .map((slice) =>
      slice.verification
        ? `- \`${slice.id}\`: \`${slice.verification.command}\` passed`
        : `- \`${slice.id}\`: not verified (${slice.status})`,
    )
    .join('\n');
}

/**
 * What the whole-run final check decided, from the recorded result; a run that finished on its
 * combined review's evidence reports that evidence instead, and a run with neither — one
 * whose slice got stuck before the check — reports the check as not run.
 */
function wholeRunBlock(state: RunStateIn<'describing'>): string {
  const reused = reusedCompletion(state);
  if (reused !== undefined) return reusedCompletionBlock(reused);
  return finalCheckBlock(state.finalCheck);
}

/**
 * A reused completion with its source evidence. Commits and ranges are written bare, so the forge
 * links each to the commit or comparison it names.
 */
function reusedCompletionBlock(evidence: CompletionEvidence): string {
  return [
    '### Whole-run final check (reused from the slice review)',
    '',
    ...reusedCompletionReport(evidence),
    '',
    'Source evidence:',
    `- Reviewed range: ${evidence.scope.range.start}...${evidence.scope.range.end}`,
    `- Reviewed work: commit ${evidence.checked.commit}, tree \`${evidence.checked.tree}\``,
    ...verificationSource(evidence.verification),
  ].join('\n');
}

function verificationSource(verification: CompletionEvidence['verification']): string[] {
  if (verification === undefined) return [];
  const at = verification.observed.after.host.commit;
  return [`- Verification: \`${verification.command}\` passed at commit ${at}`];
}

function finalCheckBlock(finalCheck?: FinalCheckResult): string {
  const heading =
    finalCheck === undefined
      ? '### Whole-run final check'
      : `### Whole-run final check (round ${finalCheck.round})`;
  const report =
    finalCheck === undefined
      ? 'The whole-run final check did not run.'
      : [wholeRunVerification(finalCheck), wholeRunFulfillment(finalCheck)].join('\n');
  return [heading, '', report].join('\n');
}

/**
 * Every slice that was not approved, with its evidence, and the whole-run findings, under a
 * heading jig owns, shown whatever the describer or template did.
 */
function deviationsBlock(state: RunStateIn<'describing'>): string[] {
  const unfinished = slicesInOrder(state.slices).filter((slice) => slice.status !== 'approved');
  const findings = state.finalCheck === undefined ? [] : unresolvedFindings(state.finalCheck);
  const sections = [unfinished.flatMap(sliceEvidence), findings]
    .filter((lines) => lines.length > 0)
    .map((lines) => lines.join('\n'));
  if (sections.length === 0) return [];
  return [['### Deviations by jig', ...sections].join('\n\n')];
}

/**
 * What jig recorded about a slice that did not land: its status, why it stopped when it got
 * stuck, and the reviewer's last feedback in full. A slice that is not stuck has no recorded stop
 * reason, and the description says so rather than guessing one.
 */
function sliceEvidence(slice: Slice): string[] {
  return [
    `- \`${slice.id}\` (${slice.status}) — ${slice.title}`,
    slice.status === 'stuck'
      ? `  Stopped: ${sliceStopReason(slice)}.`
      : `  No stop reason is recorded: jig records one only for a stuck slice, and this one is ${slice.status}.`,
    ...feedbackEvidence(slice.lastFeedback),
  ];
}

function feedbackEvidence(feedback?: string): string[] {
  if (!feedback) return ['  No reviewer feedback is recorded.'];
  return ['  Reviewer feedback:', ...feedback.split('\n').map((line) => `  > ${line}`)];
}

function planningDocs({ docs, slices }: RunStateIn<'describing'>): string[] {
  return [
    collapsed('Design', docs.design.trim()),
    collapsed('Plan', planWithOutcomes(docs.plan, slices).trim()),
  ];
}

function collapsed(title: string, body: string): string {
  return ['<details>', `<summary>${title}</summary>`, '', body, '', '</details>'].join('\n');
}

/** The plan document with each step heading marked from the recorded slices, the rest untouched. */
function planWithOutcomes(plan: string, slices: Slice[]): string {
  const outcomes = new Map(
    planStepOutcomes(plan, slicesInOrder(slices)).map((outcome) => [outcome.line, outcome]),
  );
  return plan
    .split('\n')
    .flatMap((line, index) => {
      const outcome = outcomes.get(index);
      return outcome ? annotatedHeading(line, outcome) : [line];
    })
    .join('\n');
}

function annotatedHeading(heading: string, outcome: PlanStepOutcome): string[] {
  if (outcome.completed) return [`${heading.trimEnd()} ${STEP_DONE}`];
  return [`${heading.trimEnd()} ${STEP_NOT_DONE}`, '', ...unfinishedStepEvidence(outcome), ''];
}

const STEP_DONE = '— ✅ done';

const STEP_NOT_DONE = '— ❌ not done';

function unfinishedStepEvidence({ claimants, unfinished }: PlanStepOutcome): string[] {
  if (claimants.length === 0) return ['No slice claims this step.'];
  return unfinished.flatMap(sliceEvidence);
}
