import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import { codexStreamLine, usageFromStreamLine } from './usage.js';

describe('usageFromStreamLine', () => {
  it("reads cost and tokens from claude's closing result event", () => {
    const usage = {
      input_tokens: count(),
      output_tokens: count(),
      cache_read_input_tokens: count(),
      cache_creation_input_tokens: count(),
      output_tokens_details: { thinking_tokens: count() },
    };
    const costUsd = faker.number.float({ min: 0.0001, max: 2, fractionDigits: 6 });

    const result = usageFromStreamLine(
      JSON.stringify({ type: 'result', total_cost_usd: costUsd, usage }),
    );

    expect(result).toEqual({
      costUsd,
      tokens: {
        input: usage.input_tokens,
        output: usage.output_tokens,
        cacheRead: usage.cache_read_input_tokens,
        cacheWrite: usage.cache_creation_input_tokens,
        reasoning: usage.output_tokens_details.thinking_tokens,
      },
    });
  });

  it("reads cost and tokens from opencode's step_finish event", () => {
    const tokens = {
      input: count(),
      output: count(),
      reasoning: count(),
      cache: { read: count(), write: count() },
    };
    const cost = faker.number.float({ min: 0.0001, max: 2, fractionDigits: 8 });

    const result = usageFromStreamLine(
      JSON.stringify({ type: 'step_finish', part: { type: 'step-finish', cost, tokens } }),
    );

    expect(result).toEqual({
      costUsd: cost,
      tokens: {
        input: tokens.input,
        output: tokens.output,
        cacheRead: tokens.cache.read,
        cacheWrite: tokens.cache.write,
        reasoning: tokens.reasoning,
      },
    });
  });

  it('keeps a count the event leaves out unknown and a reported zero as zero', () => {
    const output = count();

    const result = usageFromStreamLine(
      JSON.stringify({
        type: 'result',
        total_cost_usd: 0,
        usage: { input_tokens: 0, output_tokens: output },
      }),
    );

    expect(result).toStrictEqual({ costUsd: 0, tokens: { input: 0, output } });
  });

  it('ignores lines that report no usage', () => {
    expect(usageFromStreamLine(faker.lorem.sentence())).toBeUndefined();
    expect(
      usageFromStreamLine(JSON.stringify({ type: 'assistant', message: faker.lorem.sentence() })),
    ).toBeUndefined();
  });
});

describe('codexStreamLine', () => {
  it('reads the session total from a turn.completed event, cached input kept within input', () => {
    const cachedInput = count();
    const input = cachedInput + count();
    const output = count();

    const line = codexStreamLine(
      JSON.stringify({
        type: 'turn.completed',
        usage: { input_tokens: input, cached_input_tokens: cachedInput, output_tokens: output },
      }),
    );

    expect(line).toStrictEqual({ kind: 'completion', total: { input, cachedInput, output } });
  });

  it('reads the thread a thread.started event names', () => {
    const threadId = faker.string.uuid();

    expect(
      codexStreamLine(JSON.stringify({ type: 'thread.started', thread_id: threadId })),
    ).toEqual({ kind: 'thread', threadId });
  });

  it.each([
    ['without usage', {}],
    ['with a count missing', { usage: { input_tokens: 5, output_tokens: 1 } }],
    [
      'with a negative count',
      { usage: { input_tokens: 5, cached_input_tokens: 0, output_tokens: -1 } },
    ],
    [
      'with a fractional count',
      { usage: { input_tokens: 5.5, cached_input_tokens: 0, output_tokens: 1 } },
    ],
    [
      'with a count past the safe integers',
      { usage: { input_tokens: 2 ** 53, cached_input_tokens: 0, output_tokens: 1 } },
    ],
    [
      'with more cached input than input',
      { usage: { input_tokens: 5, cached_input_tokens: 6, output_tokens: 1 } },
    ],
  ])('takes a completion %s as a gap in accounting', (_case, event) => {
    expect(codexStreamLine(JSON.stringify({ type: 'turn.completed', ...event }))).toEqual({
      kind: 'invalidAccounting',
    });
  });

  it('takes a thread.started event without a thread id as a gap in accounting', () => {
    expect(codexStreamLine(JSON.stringify({ type: 'thread.started' }))).toEqual({
      kind: 'invalidAccounting',
    });
  });

  it('tells a line that is not JSON apart from a JSON event that is not about usage', () => {
    const completion = JSON.stringify({
      type: 'turn.completed',
      usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 },
    });

    expect(codexStreamLine(completion.slice(0, -2))).toEqual({ kind: 'unparseable' });
    expect(
      codexStreamLine(
        JSON.stringify({ type: 'item.completed', item: { text: faker.lorem.word() } }),
      ),
    ).toEqual({ kind: 'unrelated' });
    expect(codexStreamLine(JSON.stringify(faker.number.int()))).toEqual({ kind: 'unrelated' });
  });
});

function count() {
  return faker.number.int({ min: 0, max: 50_000 });
}
