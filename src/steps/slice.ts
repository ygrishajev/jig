import { Result } from 'better-result';
import { z } from 'zod';

import {
  completionEvidenceOf,
  type WholeRequest,
  wholeRequestOf,
} from '../domain/completion-reuse.js';
import { type CapturedOutput, captureOutput, excerptOf } from '../domain/diagnostics.js';
import { fulfillmentVerdictSchema } from '../domain/final-check.js';
import type { Outcome } from '../domain/outcome.js';
import { type ReviewEvidence, reviewEvidenceOf } from '../domain/review-evidence.js';
import type { RunState } from '../domain/run-state.js';
import {
  type Slice,
  sliceAttempt,
  slicesInOrder,
  unresolvedTruncatedFailure,
} from '../domain/slice.js';
import type { SliceStep, SliceStepContext, StepPorts } from '../flow/define-flow.js';
import {
  AgentOutputInvalid,
  type AgentRunFailed,
  type SandboxUnavailable,
} from '../ports/agent-session.js';
import type { GitCommandFailed } from '../ports/git-failures.js';
import { CommitRejected } from '../ports/workspace.js';
import {
  combinedReviewPrompt,
  commitRejectedFeedback,
  type FailedOutputAccess,
  implementPrompt,
  nothingChangedFeedback,
  reviewPrompt,
  verifyFailedFeedback,
} from '../prompts/slice.js';

interface ReviewedRange {
  start: string;
  end: string;
  evidence: ReviewEvidence;
}

type ReviewOutcome = Extract<
  Outcome,
  { type: 'approved' | 'changesRequested' | 'rulesFixRequested' }
>;

export const implementSlice: SliceStep = ({ state, slice, settings, ports }) =>
  Result.gen(async function* () {
    const { workspace } = ports;
    const attemptStart = yield* Result.await(workspace.headCommit());
    const failedOutput = await stageFailedOutput(slice, ports);
    const reply = await ports.agent.runForOutput({
      role: 'implementer',
      prompt: implementPrompt(slice, settings.verifyCommand, failedOutput),
      schema: implementerReplySchema,
    });
    const message = yield* commitMessageOf(reply, slice);
    const approved = yield* Result.await(sliceStart(state, slice, ports));
    const saved = await workspace.saveWork(message, { approved });
    if (saved.isErr() && CommitRejected.is(saved.error)) {
      return Result.ok<Outcome>({
        type: 'hookRejected',
        feedback: commitRejectedFeedback(saved.error.output),
      });
    }
    yield* saved;
    const head = yield* Result.await(workspace.headCommit());
    if (head === approved) {
      return Result.ok<Outcome>({
        type: 'nothingChanged',
        feedback: nothingChangedFeedback(slice),
      });
    }
    const commit = yield* Result.await(workspace.summariseCommitsSince(attemptStart));
    return Result.ok<Outcome>({ type: 'implemented', commit });
  });

/**
 * Copies the whole output of the slice's unresolved verification failure into the sandbox. Each
 * attempt stages it again, so an attempt in a sandbox opened on resume finds it too. A failure
 * whose excerpt left output out and whose whole output was never saved is unavailable.
 */
async function stageFailedOutput(
  slice: Slice,
  ports: StepPorts,
): Promise<FailedOutputAccess | undefined> {
  const failure = unresolvedTruncatedFailure(slice);
  if (!failure) return undefined;
  const hostPath = failure.file ? ports.failedOutputs.locate(failure.file) : undefined;
  if (!hostPath) return { staged: false };
  const staged = await ports.agent.stageFile(hostPath);
  return staged.isOk() ? { staged: true, path: staged.value } : { staged: false };
}

const implementerReplySchema = z.object({ commitMessage: z.string().trim().min(1) });

/**
 * The message for what the implementer left uncommitted. A reply jig cannot read must not cost
 * the work it describes, so the slice title stands in and the repository's hooks judge it.
 */
function commitMessageOf(
  reply: Result<z.infer<typeof implementerReplySchema>, AgentRunFailed | AgentOutputInvalid>,
  slice: Slice,
): Result<string, AgentRunFailed> {
  if (reply.isOk()) return Result.ok(reply.value.commitMessage);
  return AgentOutputInvalid.is(reply.error) ? Result.ok(slice.title) : Result.err(reply.error);
}

/**
 * Where a slice's commits begin: where the slice before it ended, or the run branch's fork point
 * for the first. Derived from approved work rather than read from HEAD, so an attempt resumed
 * after a crash still counts the commits the interrupted attempt left behind.
 */
async function sliceStart(
  state: RunState,
  slice: Slice,
  ports: StepPorts,
): Promise<Result<string, GitCommandFailed>> {
  const previousEnd = slicesInOrder(state.slices)
    .filter((candidate) => candidate.order < slice.order && candidate.commit)
    .at(-1)?.commit;
  return previousEnd ? Result.ok(previousEnd) : ports.workspace.forkPoint();
}

export const reviewSlice: SliceStep = (context) =>
  Result.gen(async function* () {
    const { slice, ports, state } = context;
    const start = yield* Result.await(sliceStart(state, slice, ports));
    const changes = yield* Result.await(ports.workspace.reviewChangesSince(start));
    const reviewed = { start, end: changes.end, evidence: reviewEvidenceOf(changes) };
    const whole = wholeRequestOf(state);
    const outcome = whole
      ? yield* Result.await(reviewTheWholeRequest(context, whole, reviewed))
      : yield* Result.await(reviewTheSlice(context, reviewed));
    return Result.ok<Outcome>(outcome);
  });

/**
 * The combined review of an eligible run: the slice's code and, in the same pass, the whole
 * request against its plan. The whole-request verdict is recorded whatever the code verdict
 * says, bound to the exact work the review saw before and after it ran.
 */
async function reviewTheWholeRequest(
  { slice, ports, settings }: SliceStepContext,
  whole: WholeRequest,
  { start, end, evidence }: ReviewedRange,
): Promise<
  Result<Outcome, AgentRunFailed | AgentOutputInvalid | GitCommandFailed | SandboxUnavailable>
> {
  return Result.gen(async function* () {
    const before = yield* Result.await(ports.workspace.collectFacts());
    const verdict = yield* Result.await(
      ports.agent.runForOutput({
        role: 'reviewer',
        prompt: combinedReviewPrompt({
          slice,
          range: `${start}..${end}`,
          evidence,
          request: whole.request,
          plan: whole.plan,
        }),
        schema: wholeRequestVerdictSchema,
      }),
    );
    const after = yield* Result.await(ports.workspace.collectFacts());
    const fulfillment = fulfillmentVerdictSchema.safeParse(verdict);
    const completion = fulfillment.success
      ? completionEvidenceOf({
          reviewed: whole,
          settings,
          verification: slice.verification,
          verdict: fulfillment.data,
          observed: { before, after },
          range: { start, end: after.host.commit },
        })
      : undefined;
    return Result.ok<Outcome>({ ...outcomeOfReview(verdict), completion });
  });
}

const reviewVerdictSchema = z.object({
  approved: z.boolean(),
  feedback: z.string(),
  onlyRuleFindings: z.boolean().optional(),
});

/** One reply answering both questions: the code verdict, and the request verdict beside it. */
const wholeRequestVerdictSchema = reviewVerdictSchema.extend({
  fulfilled: z.unknown().optional(),
  gaps: z.unknown().optional(),
});

function outcomeOfReview(verdict: z.infer<typeof reviewVerdictSchema>): ReviewOutcome {
  if (verdict.approved) return { type: 'approved' };
  const type = verdict.onlyRuleFindings ? 'rulesFixRequested' : 'changesRequested';
  return { type, feedback: verdict.feedback };
}

/**
 * The ordinary slice review of a run that is not a candidate for a combined one: the slice's code
 * against its description, its recorded verification and the repository's rules — nothing else.
 */
async function reviewTheSlice(
  { slice, ports }: SliceStepContext,
  { start, end, evidence }: ReviewedRange,
): Promise<Result<Outcome, AgentRunFailed | AgentOutputInvalid>> {
  const verdict = await ports.agent.runForOutput({
    role: 'reviewer',
    prompt: reviewPrompt(slice, `${start}..${end}`, evidence),
    schema: reviewVerdictSchema,
  });
  return verdict.map(outcomeOfReview);
}

export const verifySlice: SliceStep = ({ slice, settings, ports }) => {
  const command = settings.verifyCommand;
  if (!command) return Promise.resolve(Result.ok<Outcome>({ type: 'verified' }));
  return Result.gen(async function* () {
    const before = yield* Result.await(ports.workspace.collectFacts());
    const { exitCode, output } = yield* Result.await(ports.agent.exec(command));
    const kept =
      exitCode === 0
        ? undefined
        : await keptOutput(output, `${slice.id}-attempt-${sliceAttempt(slice)}`, ports);
    const after = yield* Result.await(ports.workspace.collectFacts());
    const observed = { before, after };
    if (kept) {
      return Result.ok<Outcome>({
        type: 'verificationFailed',
        feedback: verifyFailedFeedback(command, kept),
        command,
        output: kept,
        observed,
      });
    }
    return Result.ok<Outcome>({ type: 'verified', verification: { command, observed } });
  });
};

/**
 * The failed command's output as the run keeps it. Output longer than its excerpt is saved whole
 * before anything else can stop the step; when it cannot be saved the run keeps the excerpt
 * alone, as a failed save must not cost the attempt.
 */
async function keptOutput(
  output: string,
  label: string,
  { failedOutputs }: StepPorts,
): Promise<CapturedOutput> {
  if (excerptOf(output) === output) return captureOutput(output);
  const saved = await failedOutputs.save(label, output);
  return captureOutput(output, saved.isOk() ? saved.value : undefined);
}
