import type { AgentProvider } from '@ai-hero/sandcastle';
import type { Result } from 'better-result';

import type { AgentUsage, TokenUsage } from '../../domain/usage.js';
import { runsCodex } from './agents.js';
import {
  type CodexStreamLine,
  codexStreamLine,
  type CodexTotal,
  usageFromStreamLine,
} from './usage.js';

/** Where an invocation's usage goes: each accepted measurement once, and a mark if it falls short. */
export interface UsageSink {
  reported(usage: AgentUsage): void;
  tokensIncomplete(): void;
}

/** The agent an invocation launches, and whether it resumes its last conversation. */
export interface UsageLaunch {
  agent: AgentProvider;
  continues: boolean;
}

/** A Codex invocation starts a new session, or resumes the session baseline, if there is one. */
type CodexStart = 'fresh' | { resumes: CodexBaseline | undefined };

/** The Codex session `codex exec resume --last` continues, and the total it last reported. */
interface CodexBaseline {
  threadId: string;
  total: CodexTotal;
}

/**
 * Turns the raw stream of each agent invocation in one sandbox into usage. Claude and opencode
 * report what each event used, so their reports add up. Codex reports its session's running
 * total, so only verified increases count, and only a successful invocation that ended on a
 * trusted total leaves a baseline for the resume that follows it.
 */
export class SessionUsageAccountant {
  private baseline?: CodexBaseline;

  async account<T, E>(
    { agent, continues }: UsageLaunch,
    sink: UsageSink,
    use: (readLine: (line: string) => void) => Promise<Result<T, E>>,
  ): Promise<Result<T, E>> {
    const resumable = this.baseline;
    this.baseline = undefined;
    if (!runsCodex(agent)) return use((line) => reportAdditive(line, sink));
    const invocation = new CodexInvocation(continues ? { resumes: resumable } : 'fresh', sink);
    const result = await use((line) => invocation.read(codexStreamLine(line)));
    this.baseline = invocation.finish(result.isOk());
    return result;
  }
}

function reportAdditive(line: string, sink: UsageSink): void {
  const usage = usageFromStreamLine(line);
  if (usage) sink.reported(usage);
}

/**
 * One Codex invocation's accounting. Anything that breaks the chain of verified totals — an
 * unreadable line, a completion without valid usage, a thread it cannot match, a total that fell
 * or did not move — ends its trust for good: what it accepted stays, marked incomplete.
 */
class CodexInvocation {
  private trusted: boolean;

  private readonly expectedThreadId?: string;

  private threadId?: string;

  private total: CodexTotal;

  private accepted = false;

  constructor(
    start: CodexStart,
    private readonly sink: UsageSink,
  ) {
    const baseline = start === 'fresh' ? undefined : start.resumes;
    this.trusted = start === 'fresh' || baseline !== undefined;
    this.expectedThreadId = baseline?.threadId;
    this.total = baseline?.total ?? ZERO_TOTAL;
  }

  read(line: CodexStreamLine): void {
    if (!this.trusted) return;
    switch (line.kind) {
      case 'thread':
        return this.joinThread(line.threadId);
      case 'completion':
        return this.complete(line.total);
      case 'invalidAccounting':
      case 'unparseable':
        return this.invalidate();
      case 'unrelated':
        return;
    }
  }

  private joinThread(threadId: string): void {
    const known = this.threadId ?? this.expectedThreadId;
    if (known !== undefined && known !== threadId) return this.invalidate();
    this.threadId = threadId;
  }

  private invalidate(): void {
    if (!this.trusted) return;
    this.trusted = false;
    if (this.accepted) this.sink.tokensIncomplete();
  }

  private complete(total: CodexTotal): void {
    if (this.threadId === undefined) return this.invalidate();
    const increase = increaseBetween(this.total, total);
    if (!increase) return this.invalidate();
    if (isZero(increase)) {
      if (!this.accepted) this.invalidate();
      return;
    }
    this.accepted = true;
    this.total = total;
    this.sink.reported({ tokens: increase });
  }

  /** The baseline this invocation leaves for a resume, or none when it cannot be trusted. */
  finish(succeeded: boolean): CodexBaseline | undefined {
    if (!succeeded || !this.accepted) this.invalidate();
    if (!this.trusted || this.threadId === undefined) return undefined;
    return { threadId: this.threadId, total: this.total };
  }
}

const ZERO_TOTAL: CodexTotal = { input: 0, cachedInput: 0, output: 0 };

/**
 * The tokens used between two session totals, with cached input apart from the rest; `undefined`
 * when a count fell or more cached input arrived than input, which no real session reports.
 */
function increaseBetween(before: CodexTotal, after: CodexTotal): TokenUsage | undefined {
  const input = after.input - before.input;
  const cacheRead = after.cachedInput - before.cachedInput;
  const output = after.output - before.output;
  if (cacheRead < 0 || output < 0 || input < cacheRead) return undefined;
  return { input: input - cacheRead, cacheRead, output };
}

function isZero({ input, cacheRead, output }: TokenUsage): boolean {
  return input === 0 && cacheRead === 0 && output === 0;
}
