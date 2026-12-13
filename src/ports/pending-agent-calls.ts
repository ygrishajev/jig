import type { AgentCall } from '../domain/agent-call.js';

/**
 * The agent calls a run finished since its last save. The sandbox records each call as it
 * finishes; a save takes a snapshot and acknowledges it once saved, so a call that finishes
 * during the save, or one a failed save did not keep, waits for the next save.
 */
export interface PendingAgentCalls {
  record(call: AgentCall): void;
  snapshot(): readonly AgentCall[];
  acknowledge(saved: readonly AgentCall[]): void;
}
