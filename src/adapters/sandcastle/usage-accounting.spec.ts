import type { AgentProvider } from '@ai-hero/sandcastle';
import { faker } from '@faker-js/faker';
import { panic, Result } from 'better-result';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { unwrap } from '../../../tests/support/unwrap.js';
import type { AgentUsage } from '../../domain/usage.js';
import { agentLauncher } from './agents.js';
import type { CodexTotal } from './usage.js';
import { SessionUsageAccountant } from './usage-accounting.js';

describe('SessionUsageAccountant', () => {
  it('counts a fresh Codex call from zero, its cached input apart from the rest', async () => {
    const total = aTotal();
    const { invoke } = setup();

    const call = await invoke({ lines: [thread(faker.string.uuid()), completion(total)] });

    expect(call).toStrictEqual({ reported: [increase(ZERO, total)], incomplete: false });
  });

  it('counts each increase of the running total once, a repeated total not again', async () => {
    const first = aTotal();
    const second = above(first);
    const { invoke } = setup();

    const call = await invoke({
      lines: [
        thread(faker.string.uuid()),
        completion(first),
        unrelated(),
        completion(first),
        completion(second),
      ],
    });

    expect(call.reported).toStrictEqual([increase(ZERO, first), increase(first, second)]);
  });

  it('counts only what each resume of the same thread added to the total', async () => {
    const threadId = faker.string.uuid();
    const totals = [aTotal()];
    totals.push(above(totals[0]));
    totals.push(above(totals[1]));
    const { invoke } = setup();

    await invoke({ lines: [thread(threadId), completion(totals[0])] });
    const resumed = await invoke({
      continues: true,
      lines: [thread(threadId), completion(totals[1])],
    });
    const again = await invoke({
      continues: true,
      lines: [thread(threadId), completion(totals[2])],
    });

    expect(resumed.reported).toStrictEqual([increase(totals[0], totals[1])]);
    expect(again.reported).toStrictEqual([increase(totals[1], totals[2])]);
  });

  it('counts a fresh call from zero again, whatever the session ran before it', async () => {
    const earlier = aTotal();
    const later = aTotal();
    const { invoke } = setup();

    await invoke({ lines: [thread(faker.string.uuid()), completion(earlier)] });
    const fresh = await invoke({ lines: [thread(faker.string.uuid()), completion(later)] });

    expect(fresh.reported).toStrictEqual([increase(ZERO, later)]);
  });

  it("leaves a resume unknown once another agent's call ran after the Codex one", async () => {
    const threadId = faker.string.uuid();
    const first = aTotal();
    const { invoke } = setup();

    await invoke({ lines: [thread(threadId), completion(first)] });
    await invoke({ provider: 'claude', lines: [] });
    const resumed = await invoke({
      continues: true,
      lines: [thread(threadId), completion(above(first))],
    });

    expect(resumed).toStrictEqual({ reported: [], incomplete: false });
  });

  it.each([
    ['reported no completion', () => [thread(faker.string.uuid())]],
    ['printed a line that is not JSON', () => [thread(faker.string.uuid()), '{"type":"turn.']],
    [
      'completed without usage',
      () => [thread(faker.string.uuid()), JSON.stringify({ type: 'turn.completed' })],
    ],
    ['reported an all-zero total', () => [thread(faker.string.uuid()), completion(ZERO)]],
    ['completed before naming its thread', () => [completion(aTotal())]],
  ])(
    'leaves a fresh call that %s, and the resume after it, without usage',
    async (_case, lines) => {
      const { invoke } = setup();

      const fresh = await invoke({ lines: lines() });
      const resumed = await invoke({
        continues: true,
        lines: [thread(faker.string.uuid()), completion(aTotal())],
      });

      expect([fresh, resumed]).toStrictEqual([
        { reported: [], incomplete: false },
        { reported: [], incomplete: false },
      ]);
    },
  );

  it.each([
    [
      'names another thread',
      (_id: string, total: CodexTotal) => [thread(faker.string.uuid()), completion(above(total))],
    ],
    ['names no thread', (_id: string, total: CodexTotal) => [completion(above(total))]],
    [
      'reports a total with a count below the last',
      (id: string, total: CodexTotal) => [
        thread(id),
        completion({ ...above(total), output: total.output - 1 }),
      ],
    ],
    [
      'reports more new cached input than new input',
      (id: string, total: CodexTotal) => [
        thread(id),
        completion({ ...total, input: total.input + 1, cachedInput: total.cachedInput + 2 }),
      ],
    ],
    [
      'reports the same total again',
      (id: string, total: CodexTotal) => [thread(id), completion(total)],
    ],
    [
      'reports no valid completion',
      (id: string) => [thread(id), JSON.stringify({ type: 'turn.completed' })],
    ],
  ])(
    'leaves a resume that %s without usage, and the resume after it too',
    async (_case, resumedLines) => {
      const threadId = faker.string.uuid();
      const first = { ...aTotal(), output: faker.number.int({ min: 1, max: 1000 }) };
      const { invoke } = setup();

      await invoke({ lines: [thread(threadId), completion(first)] });
      const resumed = await invoke({ continues: true, lines: resumedLines(threadId, first) });
      const next = await invoke({
        continues: true,
        lines: [thread(threadId), completion(above(above(first)))],
      });

      expect([resumed, next]).toStrictEqual([
        { reported: [], incomplete: false },
        { reported: [], incomplete: false },
      ]);
    },
  );

  it('keeps what a call accepted before a truncated completion, marked incomplete, and leaves the resume unknown', async () => {
    const threadId = faker.string.uuid();
    const hundred = { input: 100, cachedInput: 0, output: 0 };
    const recovered = aTotal();
    const { invoke } = setup();

    const first = await invoke({
      lines: [
        thread(threadId),
        completion(hundred),
        completion(aTotal()).slice(0, -3),
        completion({ input: 140, cachedInput: 0, output: 0 }),
        completion({ input: 160, cachedInput: 0, output: 0 }),
      ],
    });
    const resumed = await invoke({
      continues: true,
      lines: [thread(threadId), completion({ input: 180, cachedInput: 0, output: 0 })],
    });
    const fresh = await invoke({ lines: [thread(faker.string.uuid()), completion(recovered)] });

    expect(first).toStrictEqual({
      reported: [{ tokens: { input: 100, cacheRead: 0, output: 0 } }],
      incomplete: true,
    });
    expect(resumed).toStrictEqual({ reported: [], incomplete: false });
    expect(fresh).toStrictEqual({ reported: [increase(ZERO, recovered)], incomplete: false });
  });

  it('accepts nothing after a line that is not JSON, even valid totals later in the call', async () => {
    const first = aTotal();
    const { invoke } = setup();

    const call = await invoke({
      lines: [
        thread(faker.string.uuid()),
        faker.lorem.sentence(),
        completion(first),
        completion(above(first)),
      ],
    });

    expect(call).toStrictEqual({ reported: [], incomplete: false });
  });

  it('marks a failed call that accepted a total incomplete, leaves a resume unknown and counts the fresh retry', async () => {
    const threadId = faker.string.uuid();
    const total = aTotal();
    const retried = aTotal();
    const { invoke } = setup();

    const failed = await invoke({ lines: [thread(threadId), completion(total)], fails: true });
    const resumed = await invoke({
      continues: true,
      lines: [thread(threadId), completion(above(total))],
    });
    const retry = await invoke({ lines: [thread(faker.string.uuid()), completion(retried)] });

    expect(failed).toStrictEqual({ reported: [increase(ZERO, total)], incomplete: true });
    expect(resumed.reported).toEqual([]);
    expect(retry).toStrictEqual({ reported: [increase(ZERO, retried)], incomplete: false });
  });

  it("adds up every usage event of another agent's call, fresh or continued, skipping lines that are not JSON", async () => {
    const [first, second] = [count(), count()];
    const { invoke } = setup();

    const call = await invoke({
      provider: 'claude',
      continues: true,
      lines: [claudeResult(first), faker.lorem.sentence(), claudeResult(second)],
    });

    expect(call).toStrictEqual({
      reported: [{ tokens: { input: first } }, { tokens: { input: second } }],
      incomplete: false,
    });
  });

  it('reports every rise of a session total once, across a fresh call and its resumes', async () => {
    await fc.assert(
      fc.asyncProperty(anyModel, anyThreadId, risingCalls, async (model, threadId, calls) => {
        const { invoke } = propertySetup({ model });

        const { recorded, final } = await runSuccessfulCalls(invoke, threadId, calls);

        const reports = recorded.flatMap((call) => call.reported);
        expect(recorded.map((call) => call.incomplete)).toStrictEqual(calls.map(() => false));
        expect(recorded.map((call) => call.reported.length)).toStrictEqual(
          calls.map((increments) => increments.length),
        );
        expect(sumOf(reports, 'cacheRead')).toBe(final.cachedInput);
        expect(sumOf(reports, 'input') + sumOf(reports, 'cacheRead')).toBe(final.input);
        expect(sumOf(reports, 'output')).toBe(final.output);
      }),
    );
  });

  it('stops counting a call at a fault, keeps what it accepted before and leaves the resume after it without usage', async () => {
    await fc.assert(
      fc.asyncProperty(anyModel, anyThreadId, faultedSession, async (model, threadId, session) => {
        const { invoke } = propertySetup({ model });
        const earlier = await runSuccessfulCalls(invoke, threadId, session.earlier);
        const accepted = cumulativeTotals(session.acceptedBefore, earlier.final);
        const lastAccepted = accepted.at(-1) ?? earlier.final;
        const afterFault = cumulativeTotals(session.validAfter, lastAccepted);
        const [resumeTotal] = cumulativeTotals(
          [session.resumeIncrement],
          afterFault.at(-1) ?? lastAccepted,
        );

        const affected = await invoke({
          continues: session.earlier.length > 0,
          lines: [
            thread(threadId),
            ...accepted.map(completion),
            faultLine(session.fault, lastAccepted),
            ...afterFault.map(completion),
          ],
        });
        const resumed = await invoke({
          continues: true,
          lines: [thread(threadId), completion(resumeTotal)],
        });

        expect(affected).toStrictEqual({
          reported: accepted.map((total, index) =>
            increase([earlier.final, ...accepted][index], total),
          ),
          incomplete: accepted.length > 0,
        });
        expect(resumed).toStrictEqual({ reported: [], incomplete: false });
      }),
    );
  });

  function setup() {
    const accountant = new SessionUsageAccountant();
    const invoke = (input: {
      lines: string[];
      provider?: 'codex' | 'claude';
      continues?: boolean;
      fails?: boolean;
    }) =>
      recordUsage(accountant, {
        agent: launched(input.provider ?? 'codex', faker.word.noun()),
        continues: input.continues ?? false,
        lines: input.lines,
        outcome: input.fails ? Result.err(faker.lorem.sentence()) : Result.ok(),
      });
    return { invoke };
  }

  /** Builds the same calls as `setup` from generated values only, so fast-check can replay them. */
  function propertySetup(input: { model: string }) {
    const accountant = new SessionUsageAccountant();
    const agent = launched('codex', input.model);
    const invoke = (call: { lines: string[]; continues: boolean }) =>
      recordUsage(accountant, { agent, ...call, outcome: Result.ok() });
    return { invoke };
  }
});

type RecordedCall = Awaited<ReturnType<typeof recordUsage>>;

/** A fresh call, then a resume for each further call, each reporting its rising session totals. */
async function runSuccessfulCalls(
  invoke: (call: { lines: string[]; continues: boolean }) => Promise<RecordedCall>,
  threadId: string,
  calls: Increment[][],
) {
  const recorded: RecordedCall[] = [];
  let final = ZERO;
  for (const [index, increments] of calls.entries()) {
    const totals = cumulativeTotals(increments, final);
    recorded.push(
      await invoke({ continues: index > 0, lines: [thread(threadId), ...totals.map(completion)] }),
    );
    final = totals.at(-1) ?? final;
  }
  return { recorded, final };
}

async function recordUsage(
  accountant: SessionUsageAccountant,
  call: {
    agent: AgentProvider;
    continues: boolean;
    lines: string[];
    outcome: Result<void, string>;
  },
) {
  const reported: AgentUsage[] = [];
  let incomplete = false;
  await accountant.account(
    { agent: call.agent, continues: call.continues },
    {
      reported: (usage) => reported.push(usage),
      tokensIncomplete: () => {
        incomplete = true;
      },
    },
    async (readLine) => {
      for (const line of call.lines) readLine(line);
      return call.outcome;
    },
  );
  return { reported, incomplete };
}

function launched(provider: 'codex' | 'claude', model: string) {
  return unwrap(agentLauncher(provider, model)).launch(undefined);
}

const ZERO: CodexTotal = { input: 0, cachedInput: 0, output: 0 };

function count() {
  return faker.number.int({ min: 1, max: 50_000 });
}

function aTotal(): CodexTotal {
  const cachedInput = count();
  return { input: cachedInput + count(), cachedInput, output: count() };
}

function above(total: CodexTotal): CodexTotal {
  const cached = count();
  return {
    input: total.input + cached + count(),
    cachedInput: total.cachedInput + cached,
    output: total.output + count(),
  };
}

/** What a call used between two session totals, as jig records it: no cost, cached input apart. */
function increase(before: CodexTotal, after: CodexTotal): AgentUsage {
  const cacheRead = after.cachedInput - before.cachedInput;
  return {
    tokens: {
      input: after.input - before.input - cacheRead,
      cacheRead,
      output: after.output - before.output,
    },
  };
}

function thread(threadId: string) {
  return JSON.stringify({ type: 'thread.started', thread_id: threadId });
}

function completion({ input, cachedInput, output }: CodexTotal) {
  return JSON.stringify({
    type: 'turn.completed',
    usage: { input_tokens: input, cached_input_tokens: cachedInput, output_tokens: output },
  });
}

function unrelated() {
  return JSON.stringify({
    type: 'item.completed',
    item: { type: 'agent_message', text: faker.lorem.sentence() },
  });
}

function claudeResult(input: number) {
  return JSON.stringify({ type: 'result', usage: { input_tokens: input } });
}

/** What a session total rose by in one completion: new cached and uncached input, and output. */
interface Increment {
  cachedInput: number;
  uncachedInput: number;
  output: number;
}

/** Small enough that a session of every generated call still totals safe integers. */
const incrementCount = fc.oneof(
  fc.constant(0),
  fc.integer({ min: 1, max: Math.floor(Number.MAX_SAFE_INTEGER / 64) }),
);

const anyIncrement: fc.Arbitrary<Increment> = fc
  .record({ cachedInput: incrementCount, uncachedInput: incrementCount, output: incrementCount })
  .filter(({ cachedInput, uncachedInput, output }) => cachedInput + uncachedInput + output > 0);

const callIncrements = fc.array(anyIncrement, { minLength: 1, maxLength: 4 });

const risingCalls = fc.array(callIncrements, { minLength: 1, maxLength: 4 });

const anyModel = fc.string({ minLength: 1 });

const anyThreadId = fc.string({ minLength: 1 });

const COUNTERS = ['output', 'uncachedInput', 'cachedInput'] as const;

/**
 * A fault in the stream: a total with one counter below the last accepted one, or a line that is
 * not valid accounting.
 */
type Fault =
  | { kind: 'falling'; counter: (typeof COUNTERS)[number]; drop: number }
  | { kind: 'invalid'; line: string };

const invalidLine = fc.oneof(
  fc.string().map((text) => `{"type":"turn.completed","usage":${JSON.stringify(text)}`),
  fc.constant(JSON.stringify({ type: 'turn.completed' })),
  fc.integer({ max: -1 }).map((negative) =>
    JSON.stringify({
      type: 'turn.completed',
      usage: { input_tokens: negative, cached_input_tokens: 0, output_tokens: 0 },
    }),
  ),
  fc.constant(JSON.stringify({ type: 'thread.started' })),
);

const anyFault: fc.Arbitrary<Fault> = fc.oneof(
  fc.record({
    kind: fc.constant('falling' as const),
    counter: fc.constantFrom(...COUNTERS),
    drop: fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }),
  }),
  fc.record({ kind: fc.constant('invalid' as const), line: invalidLine }),
);

/**
 * Successful earlier calls, then a call that accepts some totals, meets a fault and goes on with
 * valid totals, then a resume with a valid total. A total can only fall below one already reached,
 * so a fall before the affected call accepts anything follows at least one earlier call.
 */
const faultedSession = fc
  .record({
    fault: anyFault,
    acceptedBefore: fc.array(anyIncrement, { maxLength: 3 }),
    validAfter: fc.array(anyIncrement, { minLength: 1, maxLength: 3 }),
    resumeIncrement: anyIncrement,
  })
  .chain((affected) =>
    fc
      .array(callIncrements, {
        minLength:
          affected.fault.kind === 'falling' && affected.acceptedBefore.length === 0 ? 1 : 0,
        maxLength: 3,
      })
      .map((earlier) => ({ ...affected, earlier })),
  );

function cumulativeTotals(increments: Increment[], start: CodexTotal = ZERO): CodexTotal[] {
  const totals: CodexTotal[] = [];
  let total = start;
  for (const { cachedInput, uncachedInput, output } of increments) {
    total = {
      input: total.input + cachedInput + uncachedInput,
      cachedInput: total.cachedInput + cachedInput,
      output: total.output + output,
    };
    totals.push(total);
  }
  return totals;
}

function faultLine(fault: Fault, last: CodexTotal): string {
  return fault.kind === 'invalid' ? fault.line : completion(fallen(last, fault));
}

/** `last` with one counter that is above zero lowered, starting the search at the chosen counter. */
function fallen(last: CodexTotal, fault: Extract<Fault, { kind: 'falling' }>): CodexTotal {
  const values = {
    output: last.output,
    uncachedInput: last.input - last.cachedInput,
    cachedInput: last.cachedInput,
  };
  const start = COUNTERS.indexOf(fault.counter);
  const counter =
    [...COUNTERS.slice(start), ...COUNTERS.slice(0, start)].find(
      (candidate) => values[candidate] > 0,
    ) ?? panic('a fall needs a total above zero');
  const drop = 1 + ((fault.drop - 1) % values[counter]);
  if (counter === 'output') return { ...last, output: last.output - drop };
  if (counter === 'uncachedInput') return { ...last, input: last.input - drop };
  return { ...last, input: last.input - drop, cachedInput: last.cachedInput - drop };
}

function sumOf(reports: AgentUsage[], category: 'input' | 'cacheRead' | 'output') {
  return reports.reduce((total, report) => total + (report.tokens[category] ?? 0), 0);
}
