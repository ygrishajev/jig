import { z } from 'zod';

/** The agent CLIs a run can call; a saved call names the one that served it. */
export const AGENT_NAMES = ['claude', 'opencode', 'codex'] as const;
export type AgentName = (typeof AGENT_NAMES)[number];

/** An agent name as a saved run records it; the config's own schema explains a wrong one. */
export const savedAgentNameSchema = z.enum(AGENT_NAMES);
