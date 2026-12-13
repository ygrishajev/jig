import { Result } from 'better-result';

import { mergeAgentCalls } from '../domain/agent-call.js';
import type { RunState } from '../domain/run-state.js';
import type { PendingAgentCalls } from '../ports/pending-agent-calls.js';
import type { RunStore, RunStoreFailure } from '../ports/run-store.js';

/**
 * Saves `state` with the agent calls pending when the save starts and returns what was saved.
 * Only a save that succeeded acknowledges them, so a failed save leaves them pending.
 */
export async function checkpointWithAgentCalls<S extends RunState>(
  state: S,
  { store, calls }: { store: RunStore; calls: PendingAgentCalls },
): Promise<Result<S, RunStoreFailure>> {
  const pending = calls.snapshot();
  const withCalls: S = { ...state, agentCalls: mergeAgentCalls(state.agentCalls, pending) };
  const saved = await store.save(withCalls);
  if (saved.isErr()) return Result.err(saved.error);
  calls.acknowledge(pending);
  return Result.ok(withCalls);
}
