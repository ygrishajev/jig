import { z } from 'zod';

import {
  capturedOutputSchema,
  diagnosticOrderSchema,
  type OutputFileName,
  rejectedReviewSchema,
} from './diagnostics.js';
import { workObservationsSchema } from './work-facts.js';

/** The work a slice in a status is waiting for; an approved or stuck slice waits for none. */
export type SliceAction = 'implement' | 'verify' | 'review';

export function sliceAction(status: SliceStatus): SliceAction | undefined {
  return ACTION_OF_STATUS[status];
}

const ACTION_OF_STATUS: Record<SliceStatus, SliceAction | undefined> = {
  pending: 'implement',
  verifying: 'verify',
  in_review: 'review',
  approved: undefined,
  stuck: undefined,
};

/** Slice ids become lookup keys in state and log lines, so they are restricted to safe characters. */
const SLICE_ID_PATTERN = /^[a-z0-9-]+$/;

const SLICE_ID_MESSAGE = 'slice id must be lowercase letters, digits and hyphens';

export const plannedSliceSchema = z.object({
  id: z.string().regex(SLICE_ID_PATTERN, SLICE_ID_MESSAGE),
  title: z.string().min(1),
  description: z.string().min(1),
});

export type PlannedSlice = z.infer<typeof plannedSliceSchema>;

export const sliceStatusSchema = z.enum(['pending', 'in_review', 'verifying', 'approved', 'stuck']);

export type SliceStatus = z.infer<typeof sliceStatusSchema>;

/** What a slice's verification recorded: the command that passed, and where the work stood around it. */
export const verificationRecordSchema = z.object({
  command: z.string().min(1),
  observed: workObservationsSchema,
});

export type VerificationRecord = z.infer<typeof verificationRecordSchema>;

/**
 * What a slice's last failed verification ran, reported and left behind: a failing command can
 * change the work it failed on, so the facts around it are recorded for the audit. It stays after
 * a later verification passes, marked `passedSince`.
 */
const failedVerificationSchema = z.object({
  command: z.string().min(1),
  observed: workObservationsSchema,
  output: capturedOutputSchema,
  at: diagnosticOrderSchema,
  passedSince: z.boolean(),
});

export type FailedVerification = z.infer<typeof failedVerificationSchema>;

export const sliceSchema = plannedSliceSchema.extend({
  order: z.number().int().nonnegative(),
  status: sliceStatusSchema,
  reviewCycles: z.number().int().nonnegative(),
  hookFailures: z.number().int().nonnegative(),
  verificationFailures: z.number().int().nonnegative(),
  emptyAttempts: z.number().int().nonnegative(),
  ruleFixCycles: z.number().int().nonnegative(),
  lastFeedback: z.string().optional(),
  feedbackHistory: z.array(z.string()),
  commit: z.string().optional(),
  verification: verificationRecordSchema.optional(),
  failedVerification: failedVerificationSchema.optional(),
  rejectedReview: rejectedReviewSchema.optional(),
});

export type Slice = z.infer<typeof sliceSchema>;

/** Which attempt at the slice is under way: the first, plus one for every time it was sent back. */
export function sliceAttempt(slice: Slice): number {
  return SEND_BACK_COUNTERS.reduce((attempt, counter) => attempt + slice[counter], 1);
}

/** The counters of each way a slice goes back to its implementer, each against its own cap. */
const SEND_BACK_COUNTERS = [
  'reviewCycles',
  'hookFailures',
  'verificationFailures',
  'emptyAttempts',
  'ruleFixCycles',
] as const;

export type SendBackCounter = (typeof SEND_BACK_COUNTERS)[number];

export function sliceFromPlan(planned: PlannedSlice, order: number): Slice {
  return {
    ...planned,
    order,
    status: 'pending',
    reviewCycles: 0,
    hookFailures: 0,
    verificationFailures: 0,
    emptyAttempts: 0,
    ruleFixCycles: 0,
    feedbackHistory: [],
  };
}

/**
 * The rounds before the one the implementer still has to address: once `lastFeedback` is cleared
 * the whole history is earlier, because every round in it was already worked on.
 */
export function earlierFeedback(slice: Slice): string[] {
  if (!slice.lastFeedback) return slice.feedbackHistory;
  return slice.feedbackHistory.slice(0, -1);
}

export function slicesInOrder(slices: readonly Slice[]): Slice[] {
  return [...slices].sort((a, b) => a.order - b.order);
}

/**
 * The slice's verification failure that no later verification passed, when its excerpt left part
 * of its output out, with the file holding all of it when that output was saved.
 */
export function unresolvedTruncatedFailure(slice: Slice): { file?: OutputFileName } | undefined {
  const failed = slice.failedVerification;
  if (!failed || failed.passedSince || !failed.output.captured) return undefined;
  if (!failed.output.truncated) return undefined;
  return failed.output.file ? { file: failed.output.file } : {};
}
