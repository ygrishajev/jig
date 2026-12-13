import { z } from 'zod';

import { savedAgentNameSchema } from './agent-name.js';
import { agentRoleSchema } from './agent-role.js';
import { agentUsageSchema, chargedTokens } from './usage.js';

/**
 * The whole run's agent calls added up. Cost and tokens are what the agents reported: a total
 * is absent when no call reported it, and `…Reported` says how many calls it covers.
 */
export interface AgentCallTotals {
  calls: number;
  costUsd?: number;
  costReported: number;
  tokens?: number;
  tokensReported: number;
}

/** How an agent call ended: with a reply, cut off for going quiet too long, or failed otherwise. */
export const agentCallEndingSchema = z.enum(['replied', 'idleTimeout', 'failed']);

export type AgentCallEnding = z.infer<typeof agentCallEndingSchema>;

/**
 * One finished agent call, as the run saves it. It names the agent and model alias the config
 * chose, and carries what the agent reported about its usage — never the prompt or the reply.
 */
export const agentCallSchema = z.object({
  id: z.string().min(1),
  role: agentRoleSchema,
  agent: savedAgentNameSchema,
  model: z.string().min(1).optional(),
  startedAt: z.string().datetime(),
  durationMs: z.number().nonnegative(),
  ending: agentCallEndingSchema,
  usage: agentUsageSchema.optional(),
});

export type AgentCall = z.infer<typeof agentCallSchema>;

/** `saved` with every call of `pending` it does not already hold, in the order they finished. */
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
  const tokens = calls.flatMap((call) => {
    const charged = call.usage ? chargedTokens(call.usage.tokens) : undefined;
    return charged === undefined ? [] : [charged];
  });
  return {
    calls: calls.length,
    ...(costs.length > 0 ? { costUsd: sum(costs) } : {}),
    costReported: costs.length,
    ...(tokens.length > 0 ? { tokens: sum(tokens) } : {}),
    tokensReported: tokens.length,
  };
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
