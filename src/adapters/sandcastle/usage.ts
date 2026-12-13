import { Result } from 'better-result';
import { z } from 'zod';

import type { AgentUsage } from '../../domain/usage.js';
import { messageOf } from '../../failures/messages.js';

/** What one raw line of `codex exec --json` means for usage accounting. */
export type CodexStreamLine =
  | { kind: 'thread'; threadId: string }
  | { kind: 'completion'; total: CodexTotal }
  | { kind: 'invalidAccounting' }
  | { kind: 'unrelated' }
  | { kind: 'unparseable' };

/** The running session total a Codex `turn.completed` reports; `input` includes `cachedInput`. */
export interface CodexTotal {
  input: number;
  cachedInput: number;
  output: number;
}

/**
 * The usage a Claude or opencode raw stream line reports, if it reports any; agents price their
 * own calls. A count the line leaves out stays unknown rather than becoming zero.
 */
export function usageFromStreamLine(line: string): AgentUsage | undefined {
  const event = jsonOf(line);
  if (event.isErr()) return undefined;

  const claude = claudeResultSchema.safeParse(event.value);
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

  const opencode = opencodeStepSchema.safeParse(event.value);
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

function jsonOf(line: string): Result<unknown, string> {
  return Result.try({ try: (): unknown => JSON.parse(line), catch: messageOf });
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

export function codexStreamLine(line: string): CodexStreamLine {
  const event = jsonOf(line);
  if (event.isErr()) return { kind: 'unparseable' };
  const typed = typedEventSchema.safeParse(event.value);
  if (!typed.success) return { kind: 'unrelated' };
  if (typed.data.type === 'thread.started') {
    const thread = codexThreadSchema.safeParse(event.value);
    return thread.success
      ? { kind: 'thread', threadId: thread.data.thread_id }
      : { kind: 'invalidAccounting' };
  }
  if (typed.data.type === 'turn.completed') {
    const completion = codexCompletionSchema.safeParse(event.value);
    return completion.success
      ? { kind: 'completion', total: completion.data }
      : { kind: 'invalidAccounting' };
  }
  return { kind: 'unrelated' };
}

const typedEventSchema = z.object({ type: z.string() });

const codexThreadSchema = z.object({ thread_id: z.string().min(1) });

const codexCount = z.number().int().nonnegative().safe();

/** Codex copies the session's running total into each `turn.completed`, not that turn's usage. */
const codexCompletionSchema = z
  .object({
    usage: z.object({
      input_tokens: codexCount,
      cached_input_tokens: codexCount,
      output_tokens: codexCount,
    }),
  })
  .refine(({ usage }) => usage.cached_input_tokens <= usage.input_tokens)
  .transform(({ usage }): CodexTotal => ({
    input: usage.input_tokens,
    cachedInput: usage.cached_input_tokens,
    output: usage.output_tokens,
  }));
