import { z } from 'zod';

export const AGENT_NAMES = ['claude', 'opencode', 'codex'] as const;
export type AgentName = (typeof AGENT_NAMES)[number];

/** An agent name as a saved run records it; the config's own schema explains a wrong one. */
export const savedAgentNameSchema = z.enum(AGENT_NAMES);
