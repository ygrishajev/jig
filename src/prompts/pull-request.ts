// Stryker disable StringLiteral: prompt wording is not under test
import { type CompletionEvidence, reusedCompletionReport } from '../domain/completion-reuse.js';
import {
  unmetRequirements,
  wholeRunFulfillment,
  wholeRunVerification,
} from '../domain/final-check.js';
import type { FeaturePlan, FinalCheckResult } from '../domain/run-state.js';
import { type Slice, slicesInOrder } from '../domain/slice.js';

export interface PullRequestPromptInput {
  request: string;
  template: string;
  plan: FeaturePlan;
  slices: Slice[];
  design?: string;
  verifyCommand?: string;
  finalCheck?: FinalCheckResult;
  /** The combined review's evidence the run finished on instead of a final check, if it did. */
  reusedCompletion?: CompletionEvidence;
}

export function pullRequestPrompt(input: PullRequestPromptInput): string {
  const { request, template, plan, slices, design, verifyCommand, finalCheck, reusedCompletion } =
    input;
  return [
    'You are the pull-request-description step of an automated SDLC pipeline.',
    'The work is done and committed in the current directory. Fill in the pull request',
    'template below so a human can review it without reading the agent run.',
    '',
    'The request below is what the operator asked for. It is the only source for the problem',
    'the change solves, why it matters and any larger effort it belongs to.',
    '',
    '--- REQUEST START ---',
    request,
    '--- REQUEST END ---',
    '',
    '--- TEMPLATE START ---',
    template,
    '--- TEMPLATE END ---',
    '',
    '--- PLAN ---',
    `Summary: ${plan.summary}`,
    `Approach: ${plan.approach}`,
    '',
    '--- SLICES ---',
    ...sliceLines(slices),
    '',
    '--- FINAL CHECK ---',
    ...finalCheckLines(finalCheck, reusedCompletion),
    ...(design ? ['', '--- DESIGN ---', design] : []),
    '',
    'Before writing, inspect the work itself: read the commits and the diff of this branch',
    'against the branch it started from (for example with `git log` and `git diff`). Describe',
    'what the diff actually does; where it differs from the plan, the slices or the design,',
    'follow the diff and say what differs.',
    '',
    'Rules:',
    '- Keep every heading of the template, in order, and keep its checkboxes. Replace the',
    '  HTML comments with real content.',
    '- Write the sections that describe the result and the motivation in plain words for',
    '  someone who has not seen the code: no file paths, identifiers or technical terms.',
    '- Open with the problem, before the change. In the result and motivation sections, say in',
    '  this order: the problem the request describes and who meets it, what the change does',
    '  about it, why that matters, and what a maintainer gains, such as fewer manual steps, a',
    '  failure caught earlier or less to read. When the request says the change is one part of',
    '  a larger effort, say what that effort is and what this part contributes, and nothing',
    '  more about it than the request says.',
    '- Keep the two kinds of source apart. Take the problem, its motivation and the larger',
    '  effort from the request only. Take what the change does, and every claim about the code,',
    '  from the diff and commits. Never present a claim from the request as something the diff',
    '  shows, or the reverse.',
    '- When the request does not explain the problem, its significance or the benefit, say',
    '  what is not known instead of inventing it. Keep any uncertainty the request or the record',
    '  below states: do not make it sound more certain.',
    '- Structure the "how" or approach section for a reviewer, in this order:',
    '  1. Where to look, in three groups: the core files that carry the change, each with what',
    '     to read in it; the mechanical ripple (renames, call-site, fixture and import updates),',
    '     summarized in a line with the reason it follows from the core change rather than',
    '     listed file by file; and the docs and rules updates.',
    '  2. One subsection per idea in the change. In each, show concise before/after pseudocode',
    '     of what happened before and what happens now, give a concrete example of the benefit,',
    '     and name the cost: what got more complex, slower or stricter.',
    '  3. Decisions and limits, written for a reviewer who has read neither the design nor the',
    '     code. For each decision, state the problem it settles in plain words first, then the',
    '     choice, the alternatives that were rejected and what the choice costs. Then what is',
    '     deliberately out of scope, work deferred to later, the assumptions the change relies',
    '     on, and an explanation of any inconsistency a reviewer will notice, each with the',
    '     reason it matters to the review. Explain a term where you first use it, unless an',
    '     earlier part of this section already did, and never use a name the design or plan',
    '     coined as if the reviewer knew it. Leave out a kind of entry that has nothing to',
    '     report instead of writing that there is none. The design',
    '     stays collapsed below your text, so lift its alternatives, non-goals, deferred work and',
    '     assumptions into this part, rewritten this way rather than copied.',
    '  4. Deciding sources: the request, design or plan passages and code that settled each',
    '     decision, named so a reviewer can find them. When the change depends on a spec section,',
    '     link it.',
    '  Base every example and claim about the code on the actual diff and commits. When',
    '  something is not known from them or from the material above, say so instead of guessing.',
    ...verificationRule(verifyCommand),
    '- The final-check section records what the whole-run final check decided: state that',
    '  record as fact too. Put everything it reports unmet in the section for deviations.',
    '- Any slice that is not approved, a whole-run verification that failed, and any',
    '  requirement that was changed or not met goes in the section for deviations, with the',
    '  reviewer feedback in one or two lines. Write "None" there when everything landed as',
    '  planned. Do not list approved slices. jig adds its own record of unfinished work after',
    '  your text; your summary does not replace it.',
    '- Never reference an issue or a pull request in any form: no "#" followed by a number,',
    '  with or without a word such as Refs, Closes, Fixes or Resolves before it, and no issue',
    '  link. Do not write a note that an issue number is missing or unknown either. This holds',
    '  even where the template or the request asks for an issue reference: leave that part out',
    '  and keep the rest of the section. Whoever publishes the pull request adds the issue link.',
    '- Do not paste the design or plan, in whole or in long passages. A collapsed section with',
    '  them, marking which plan steps were done, is added after your text.',
    '',
    'Respond with JSON matching: { "body": string } where body is the filled-in markdown.',
  ].join('\n');
}

function sliceLines(slices: Slice[]): string[] {
  if (slices.length === 0) return ['(none)'];
  return slicesInOrder(slices).map((slice) => {
    const verification = slice.verification ? `, verify passed: ${slice.verification.command}` : '';
    const line = `- [${slice.status}${verification}] ${slice.id}: ${slice.description.split('\n')[0]}`;
    return slice.lastFeedback ? `${line}\n  reviewer feedback: ${slice.lastFeedback}` : line;
  });
}

/** The whole-run check's recorded facts, for the describer to state as fact rather than judge. */
function finalCheckLines(
  finalCheck?: FinalCheckResult,
  reusedCompletion?: CompletionEvidence,
): string[] {
  if (reusedCompletion !== undefined) {
    return reusedCompletionReport(reusedCompletion);
  }
  if (finalCheck === undefined) return ['The whole-run final check did not run.'];
  return [
    `Round completed: ${finalCheck.round}`,
    wholeRunVerification(finalCheck),
    wholeRunFulfillment(finalCheck),
    ...(finalCheck.fulfilled ? [] : unmetRequirements(finalCheck.gaps)),
  ];
}

/** The describer states jig's own verification record; it runs nothing and invents nothing. */
function verificationRule(verifyCommand?: string): string[] {
  return [
    '- Each slice line shows what jig verified: where it says "verify passed: <cmd>", jig ran',
    '  that command in the sandbox and it passed. State that record as fact. Do not run checks',
    '  yourself, and do not claim any check passed beyond what jig recorded.',
    verifyCommand
      ? `  The configured verify command is \`${verifyCommand}\`.`
      : '  No verify command is configured, so say jig ran no checks.',
  ];
}
