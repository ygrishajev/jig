import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import { anAgentCall, anAgentUsage } from '../../tests/support/builders.js';
import { mergeAgentCalls, totalAgentCalls } from './agent-call.js';

describe('mergeAgentCalls', () => {
  it('appends the pending calls the run has not saved, keeping each saved call once', () => {
    const saved = [anAgentCall(), anAgentCall()];
    const fresh = anAgentCall();

    const merged = mergeAgentCalls(saved, [saved[1], fresh]);

    expect(merged).toEqual([...saved, fresh]);
  });
});

describe('totalAgentCalls', () => {
  it('counts every call and adds up the cost and tokens they reported', () => {
    const first = anAgentUsage({ costUsd: 0.25, tokens: { input: 100, output: 20, reasoning: 7 } });
    const second = anAgentUsage({ costUsd: 0.5, tokens: { cacheRead: 3, cacheWrite: 4 } });

    const totals = totalAgentCalls([anAgentCall({ usage: first }), anAgentCall({ usage: second })]);

    expect(totals).toEqual({
      calls: 2,
      costUsd: 0.75,
      costReported: 2,
      tokens: 127,
      tokensReported: 2,
      tokensIncomplete: 0,
    });
  });

  it('counts a call that reported nothing without making its cost or tokens zero', () => {
    const totals = totalAgentCalls([
      anAgentCall({ usage: undefined }),
      anAgentCall({ usage: { tokens: {} } }),
    ]);

    expect(totals).toEqual({ calls: 2, costReported: 0, tokensReported: 0, tokensIncomplete: 0 });
  });

  it('keeps a reported zero apart from what calls did not report', () => {
    const tokens = faker.number.int({ min: 1, max: 10_000 });

    const totals = totalAgentCalls([
      anAgentCall({ usage: { costUsd: 0, tokens: { output: tokens } } }),
      anAgentCall({ usage: undefined }),
    ]);

    expect(totals).toEqual({
      calls: 2,
      costUsd: 0,
      costReported: 1,
      tokens,
      tokensReported: 1,
      tokensIncomplete: 0,
    });
  });

  it('adds an incomplete subtotal to the tokens once, and counts the calls that hold one', () => {
    const input = faker.number.int({ min: 1, max: 10_000 });
    const cacheRead = faker.number.int({ min: 1, max: 10_000 });
    const output = faker.number.int({ min: 1, max: 10_000 });

    const totals = totalAgentCalls([
      anAgentCall({ usage: { tokens: { input, cacheRead }, tokensIncomplete: true } }),
      anAgentCall({ usage: { tokens: { output } } }),
      anAgentCall({ usage: undefined }),
    ]);

    expect(totals).toEqual({
      calls: 3,
      costReported: 0,
      tokens: input + cacheRead + output,
      tokensReported: 2,
      tokensIncomplete: 1,
    });
  });
});
