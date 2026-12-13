import { z } from 'zod';

/** A commit and how much it changed, so the size of each slice is on record. */
export interface CommitSummary {
  sha: string;
  filesChanged: number;
  insertions: number;
  deletions: number;
}

const tokenCountSchema = z.number().int().nonnegative();

/** The tokens an agent reported; a category it did not report is absent, never zero. */
export const tokenUsageSchema = z.object({
  input: tokenCountSchema.optional(),
  output: tokenCountSchema.optional(),
  cacheRead: tokenCountSchema.optional(),
  cacheWrite: tokenCountSchema.optional(),
  reasoning: tokenCountSchema.optional(),
});

export type TokenUsage = z.infer<typeof tokenUsageSchema>;

/** What an agent reported about one call: agents price their own calls, when they price them. */
export const agentUsageSchema = z.object({
  costUsd: z.number().nonnegative().optional(),
  tokens: tokenUsageSchema,
});

export type AgentUsage = z.infer<typeof agentUsageSchema>;

/**
 * Two usage reports of one call added up. A value only one of them reports stays unknown: the
 * other report's share of it is missing, so the sum would understate it.
 */
export function addUsage(first: AgentUsage, second: AgentUsage): AgentUsage {
  const tokens: TokenUsage = {};
  for (const category of tokenUsageSchema.keyof().options) {
    const total = knownSum(first.tokens[category], second.tokens[category]);
    if (total !== undefined) tokens[category] = total;
  }
  const costUsd = knownSum(first.costUsd, second.costUsd);
  return costUsd === undefined ? { tokens } : { costUsd, tokens };
}

function knownSum(first: number | undefined, second: number | undefined): number | undefined {
  return first === undefined || second === undefined ? undefined : first + second;
}

/** The tokens a call is charged for, if it reported any; reasoning is already in its output. */
export function chargedTokens({
  input,
  output,
  cacheRead,
  cacheWrite,
}: TokenUsage): number | undefined {
  const reported = [input, output, cacheRead, cacheWrite].filter((count) => count !== undefined);
  return reported.length > 0 ? reported.reduce((total, count) => total + count, 0) : undefined;
}
