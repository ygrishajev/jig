import { describe, expect, it } from 'vitest';

import { addUsage, chargedTokens } from './usage.js';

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
