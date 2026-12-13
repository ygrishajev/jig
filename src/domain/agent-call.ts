import { z } from 'zod';

import { savedAgentNameSchema } from './agent-name.js';
import { agentRoleSchema } from './agent-role.js';
import { agentUsageSchema, chargedTokens } from './usage.js';

/**
 * The whole run's agent calls added up. Cost and tokens are what the agents reported: a total
 * is absent when no call reported it, and `…Reported` says how many calls it covers.
 * `tokensIncomplete` counts the calls among those whose tokens fall short of what they used.
 */
export interface AgentCallTotals {
  calls: number;
  costUsd?: number;
  costReported: number;
  tokens?: number;
  tokensReported: number;
  tokensIncomplete: number;
}

export const agentCallEndingSchema = z.enum(['completed', 'idleTimeout', 'failed']);

export type AgentCallEnding = z.infer<typeof agentCallEndingSchema>;

/**
 * The usage measured for one call. `tokensIncomplete` marks token counts that stop where
 * accounting lost track of the call, so they are a lower bound.
 */
export const agentCallUsageSchema = agentUsageSchema.extend({
  tokensIncomplete: z.literal(true).optional(),
});

export type AgentCallUsage = z.infer<typeof agentCallUsageSchema>;

/**
 * One finished agent call, as the run saves it. It names the agent and model alias the config
 * chose, and carries what the agent reported about its usage — never the prompt or the reply.
 */
export const agentCallSchema = z.object({
  id: z.string().min(1),
  role: agentRoleSchema,
  agent: savedAgentNameSchema,
  model: z.string().optional(),
  startedAt: z.string().datetime(),
  durationMs: z.number().nonnegative(),
  ending: agentCallEndingSchema,
  usage: agentCallUsageSchema.optional(),
});

export type AgentCall = z.infer<typeof agentCallSchema>;

export function mergeAgentCalls(
  saved: readonly AgentCall[],
  pending: readonly AgentCall[],
): AgentCall[] {
  const savedIds = new Set(saved.map((call) => call.id));
  return [...saved, ...pending.filter((call) => !savedIds.has(call.id))];
}

export function totalAgentCalls(calls: readonly AgentCall[]): AgentCallTotals {
  const costs = calls.flatMap((call) =>
    call.usage?.costUsd === undefined ? [] : [call.usage.costUsd],
  );
  const tokens = calls.flatMap(({ usage }) => {
    const charged = usage ? chargedTokens(usage.tokens) : undefined;
    return charged === undefined ? [] : [{ charged, incomplete: usage?.tokensIncomplete === true }];
  });
  return {
    calls: calls.length,
    ...(costs.length > 0 ? { costUsd: sum(costs) } : {}),
    costReported: costs.length,
    ...(tokens.length > 0 ? { tokens: sum(tokens.map(({ charged }) => charged)) } : {}),
    tokensReported: tokens.length,
    tokensIncomplete: tokens.filter(({ incomplete }) => incomplete).length,
  };
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
