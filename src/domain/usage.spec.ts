import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { addUsage, type AgentUsage, chargedTokens } from './usage.js';

describe('addUsage', () => {
  it('adds what both reports carry, zeros included', () => {
    const total = addUsage(
      { costUsd: 0.5, tokens: { input: 10, output: 0 } },
      { costUsd: 0, tokens: { input: 5, output: 3 } },
    );

    expect(total).toEqual({ costUsd: 0.5, tokens: { input: 15, output: 3 } });
  });

  it('keeps a value only one report carries and leaves out one neither carries', () => {
    const total = addUsage(
      { costUsd: 0.5, tokens: { input: 10, reasoning: 2 } },
      { tokens: { input: 5, output: 3 } },
    );

    expect(total).toStrictEqual({ costUsd: 0.5, tokens: { input: 15, output: 3, reasoning: 2 } });
  });

  it('gives the same total whichever pair of three reports it adds first', () => {
    fc.assert(
      fc.property(anyUsage, anyUsage, anyUsage, (first, second, third) => {
        expectSameUsage(
          addUsage(addUsage(first, second), third),
          addUsage(first, addUsage(second, third)),
        );
      }),
    );
  });

  it('gives the same total in either order', () => {
    fc.assert(
      fc.property(anyUsage, anyUsage, (first, second) => {
        expectSameUsage(addUsage(first, second), addUsage(second, first));
      }),
    );
  });

  it('returns a report unchanged when the other one reports nothing, on either side', () => {
    fc.assert(
      fc.property(anyUsage, (usage) => {
        expectSameUsage(addUsage(NOTHING_REPORTED, usage), usage);
        expectSameUsage(addUsage(usage, NOTHING_REPORTED), usage);
      }),
    );
  });

  it('carries each value that either report carries, a reported zero included, and no other', () => {
    fc.assert(
      fc.property(anyUsage, anyUsage, (first, second) => {
        const total = addUsage(first, second);

        for (const category of TOKEN_CATEGORIES) {
          const eitherReports =
            Object.hasOwn(first.tokens, category) || Object.hasOwn(second.tokens, category);

          expect(Object.hasOwn(total.tokens, category)).toBe(eitherReports);
          expect(total.tokens[category]).toBe(
            eitherReports
              ? (first.tokens[category] ?? 0) + (second.tokens[category] ?? 0)
              : undefined,
          );
        }
        expect(Object.hasOwn(total, 'costUsd')).toBe(
          Object.hasOwn(first, 'costUsd') || Object.hasOwn(second, 'costUsd'),
        );
      }),
    );
  });
});

describe('chargedTokens', () => {
  it('adds input, output and cache tokens, leaving reasoning out', () => {
    const tokens = { input: 1000, output: 200, cacheRead: 30, cacheWrite: 4, reasoning: 500 };

    expect(chargedTokens(tokens)).toBe(1234);
  });

  it('has no total when the call reported no charged tokens', () => {
    expect(chargedTokens({ reasoning: 12 })).toBeUndefined();
  });

  it('keeps a reported zero', () => {
    expect(chargedTokens({ input: 0 })).toBe(0);
  });
});

const NOTHING_REPORTED: AgentUsage = { tokens: {} };

const TOKEN_CATEGORIES = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning'] as const;

/** Small enough that three of them add up to a safe integer. */
const tokenCount = fc.oneof(
  fc.constant(0),
  fc.integer({ min: 1, max: Math.floor(Number.MAX_SAFE_INTEGER / 3) }),
);

const costUsd = fc.oneof(
  fc.constant(0),
  fc.double({ min: 0, max: 1_000_000, noNaN: true, noDefaultInfinity: true }),
);

const anyUsage: fc.Arbitrary<AgentUsage> = fc.record(
  {
    costUsd,
    tokens: fc.record(
      {
        input: tokenCount,
        output: tokenCount,
        cacheRead: tokenCount,
        cacheWrite: tokenCount,
        reasoning: tokenCount,
      },
      { requiredKeys: [], noNullPrototype: true },
    ),
  },
  { requiredKeys: ['tokens'], noNullPrototype: true },
);

/** Token counts and which values are present must match exactly; costs are floats, so only nearly. */
function expectSameUsage(actual: AgentUsage, expected: AgentUsage) {
  expect(actual.tokens).toStrictEqual(expected.tokens);
  expect(Object.hasOwn(actual, 'costUsd')).toBe(Object.hasOwn(expected, 'costUsd'));
  expect(actual.costUsd ?? 0).toBeCloseTo(expected.costUsd ?? 0, 6);
}
