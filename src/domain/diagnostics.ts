import { z } from 'zod';

export function captureOutput(output: string | undefined, file?: OutputFileName): CapturedOutput {
  if (output === undefined) return OUTPUT_UNAVAILABLE;
  const truncated = output.length > EXCERPT_LIMIT;
  return { captured: true, excerpt: excerptOf(output), truncated, ...(file && { file }) };
}

const OUTPUT_UNAVAILABLE: CapturedOutput = { captured: false };

/**
 * How much of a failed command's output a run shows: the beginning names what ran, the end is
 * where most tools report the failure.
 */
const EXCERPT_LIMIT = 3000;

/**
 * The part of a command's output jig shows wherever it reports it: all of it up to the limit,
 * otherwise its beginning and its end around a marker that counts what it left out. The marker
 * counts against the limit, so an excerpt is never longer than the limit and an excerpt of an
 * excerpt is the same text.
 */
export function excerptOf(text: string): string {
  if (text.length <= EXCERPT_LIMIT) return text;
  const marker = omissionMarkerFor(text.length);
  const kept = EXCERPT_LIMIT - marker.length;
  const beginning = Math.floor(kept / 2);
  return `${text.slice(0, beginning)}${marker}${text.slice(text.length - (kept - beginning))}`;
}

/** The marker's own length changes how much is left out, so it is settled on its fixed point. */
function omissionMarkerFor(length: number): string {
  let omitted = length - EXCERPT_LIMIT;
  let marker = omissionMarker(omitted);
  while (length - (EXCERPT_LIMIT - marker.length) !== omitted) {
    omitted = length - (EXCERPT_LIMIT - marker.length);
    marker = omissionMarker(omitted);
  }
  return marker;
}

function omissionMarker(omitted: number): string {
  return `\n\n[… ${omitted} characters omitted …]\n\n`;
}

/**
 * Where a recorded failure falls among the run's others: the run's failure count when it was
 * recorded.
 */
export const diagnosticOrderSchema = z.number().int().nonnegative();

/** A review's requested changes, kept until a later review of the same slice approves it. */
export const rejectedReviewSchema = z.object({
  feedback: z.string(),
  at: diagnosticOrderSchema,
});

export type RejectedReview = z.infer<typeof rejectedReviewSchema>;

/**
 * The name of a file that holds the whole output of a failed command, as the run records it. It
 * names one file in the run's own output directory, never a path, so a saved run cannot point
 * outside it.
 */
export const outputFileNameSchema = z
  .string()
  .max(200)
  .regex(
    /^[a-z0-9][a-z0-9-]*\.log$/,
    'an output file name is lowercase letters, digits and hyphens ending in .log',
  );

export type OutputFileName = z.infer<typeof outputFileNameSchema>;

/**
 * A failed command's output as a run keeps it: its excerpt, verbatim so the file and line
 * references in it survive, and the file that holds all of it when one was saved.
 */
const keptOutputSchema = z.object({
  captured: z.literal(true),
  excerpt: z.string(),
  truncated: z.boolean(),
  file: outputFileNameSchema.optional(),
});

type KeptOutput = z.infer<typeof keptOutputSchema>;

/** A run saved before excerpts kept the end of the output only; that end is its excerpt. */
const savedTailSchema = z
  .object({ captured: z.literal(true), tail: z.string(), truncated: z.boolean() })
  .transform(({ tail, truncated }): KeptOutput => ({ captured: true, excerpt: tail, truncated }));

/** The output of a failed command, or the admission that there was none. */
export const capturedOutputSchema = z.union([
  keptOutputSchema,
  savedTailSchema,
  z.object({ captured: z.literal(false) }),
]);

export type CapturedOutput = z.infer<typeof capturedOutputSchema>;

/**
 * The last whole-run verification that failed, kept after a later check passes so the run still
 * shows what its repair addressed.
 */
export const failedFinalVerificationSchema = z.object({
  command: z.string().min(1).optional(),
  output: capturedOutputSchema,
  round: z.number().int().min(1),
  at: diagnosticOrderSchema,
  passedSince: z.boolean(),
});

export type FailedFinalVerification = z.infer<typeof failedFinalVerificationSchema>;
