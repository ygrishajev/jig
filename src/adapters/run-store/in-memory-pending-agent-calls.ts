import type { AgentCall } from '../../domain/agent-call.js';
import type { PendingAgentCalls } from '../../ports/pending-agent-calls.js';

/** Held in this process only: calls a process finished after its last save end with it. */
export class InMemoryPendingAgentCalls implements PendingAgentCalls {
  private pending: AgentCall[] = [];

  record(call: AgentCall): void {
    this.pending.push(call);
  }

  snapshot(): readonly AgentCall[] {
    return [...this.pending];
  }

  acknowledge(saved: readonly AgentCall[]): void {
    const savedIds = new Set(saved.map((call) => call.id));
    this.pending = this.pending.filter((call) => !savedIds.has(call.id));
  }
}
