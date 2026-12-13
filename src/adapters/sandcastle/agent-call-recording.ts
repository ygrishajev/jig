import { randomUUID } from 'node:crypto';

import type { AgentChoice } from '../../config/agent-policy.js';
import type { AgentCallEnding } from '../../domain/agent-call.js';
import type { AgentRole } from '../../domain/agent-role.js';
import { addUsage, type AgentUsage } from '../../domain/usage.js';
import type { Clock } from '../../ports/observability.js';
import type { PendingAgentCalls } from '../../ports/pending-agent-calls.js';

/** The run's pending calls, the clock that times each call, and the agent each role was given. */
export interface AgentCallRecording {
  calls: PendingAgentCalls;
  clock: Clock;
  choices: Record<AgentRole, AgentChoice>;
}

/**
 * One agent call while it runs: it adds up the usage the agent reports and, once the call ends,
 * records it with a fresh id. Without a recording, as in a sandbox outside a run, nothing is kept.
 */
export class AgentCallInProgress {
  private usage?: AgentUsage;

  private readonly startedAt?: number;

  constructor(
    private readonly role: AgentRole,
    private readonly recording: AgentCallRecording | undefined,
  ) {
    this.startedAt = recording?.clock.now();
  }

  reported(usage: AgentUsage): void {
    this.usage = this.usage ? addUsage(this.usage, usage) : usage;
  }

  ended(ending: AgentCallEnding): void {
    if (!this.recording || this.startedAt === undefined) return;
    const { calls, clock, choices } = this.recording;
    const { provider, model } = choices[this.role];
    calls.record({
      id: randomUUID(),
      role: this.role,
      agent: provider,
      ...(model === undefined ? {} : { model }),
      startedAt: new Date(this.startedAt).toISOString(),
      durationMs: clock.now() - this.startedAt,
      ending,
      ...(this.usage ? { usage: this.usage } : {}),
    });
  }
}
