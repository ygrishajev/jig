import { faker } from '@faker-js/faker';
import { Result } from 'better-result';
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

  function setup() {
    const accountant = new SessionUsageAccountant();
    const invoke = async (input: {
      lines: string[];
      provider?: 'codex' | 'claude';
      continues?: boolean;
      fails?: boolean;
    }) => {
      const reported: AgentUsage[] = [];
      let incomplete = false;
      const agent = unwrap(agentLauncher(input.provider ?? 'codex', faker.word.noun())).launch(
        undefined,
      );
      await accountant.account(
        { agent, continues: input.continues ?? false },
        {
          reported: (usage) => reported.push(usage),
          tokensIncomplete: () => {
            incomplete = true;
          },
        },
        async (readLine) => {
          for (const line of input.lines) readLine(line);
          return input.fails ? Result.err(faker.lorem.sentence()) : Result.ok();
        },
      );
      return { reported, incomplete };
    };
    return { invoke };
  }
});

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
