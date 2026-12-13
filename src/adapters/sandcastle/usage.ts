import { z } from 'zod';

import type { AgentUsage } from '../../domain/usage.js';

/**
 * The usage an agent's raw stream line reports, if it reports any; agents price their own calls.
 * A count the line leaves out stays unknown rather than becoming zero.
 */
export function usageFromStreamLine(line: string): AgentUsage | undefined {
  let event: unknown;
  try {
    event = JSON.parse(line);
  } catch {
    return undefined;
  }

  const claude = claudeResultSchema.safeParse(event);
  if (claude.success) {
    const usage = claude.data.usage;
    return onlyReported({
      costUsd: claude.data.total_cost_usd,
      tokens: {
        input: usage.input_tokens,
        output: usage.output_tokens,
        cacheRead: usage.cache_read_input_tokens,
        cacheWrite: usage.cache_creation_input_tokens,
        reasoning: usage.output_tokens_details?.thinking_tokens,
      },
    });
  }

  const opencode = opencodeStepSchema.safeParse(event);
  if (opencode.success) {
    const { cost, tokens } = opencode.data.part;
    return onlyReported({
      costUsd: cost,
      tokens: {
        input: tokens.input,
        output: tokens.output,
        cacheRead: tokens.cache?.read,
        cacheWrite: tokens.cache?.write,
        reasoning: tokens.reasoning,
      },
    });
  }
  return undefined;
}

const tokenCount = z.number().int().nonnegative().optional();

/** Claude Code ends every print-mode call with one `result` event carrying the call's totals. */
const claudeResultSchema = z.object({
  type: z.literal('result'),
  total_cost_usd: z.number().nonnegative().optional(),
  usage: z.object({
    input_tokens: tokenCount,
    output_tokens: tokenCount,
    cache_read_input_tokens: tokenCount,
    cache_creation_input_tokens: tokenCount,
    output_tokens_details: z.object({ thinking_tokens: tokenCount }).optional(),
  }),
});

function onlyReported({ costUsd, tokens }: AgentUsage): AgentUsage {
  const reportedTokens = Object.fromEntries(
    Object.entries(tokens).filter(([, count]) => count !== undefined),
  );
  return costUsd === undefined ? { tokens: reportedTokens } : { costUsd, tokens: reportedTokens };
}

/** opencode reports each model step's tokens and cost in a `step_finish` event. */
const opencodeStepSchema = z.object({
  type: z.literal('step_finish'),
  part: z.object({
    cost: z.number().nonnegative().optional(),
    tokens: z.object({
      input: tokenCount,
      output: tokenCount,
      reasoning: tokenCount,
      cache: z.object({ read: tokenCount, write: tokenCount }).optional(),
    }),
  }),
});
