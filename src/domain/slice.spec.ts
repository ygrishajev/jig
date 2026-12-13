import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import { aFailedVerification, aSlice } from '../../tests/support/builders.js';
import { earlierFeedback, sliceAttempt, sliceSchema, slicesInOrder } from './slice.js';

describe('slicesInOrder', () => {
  it('lists slices by their planned order without reordering the input', () => {
    const { slices, ordered } = setup({ count: 5 });

    const listed = slicesInOrder(slices);

    expect(listed.map((slice) => slice.id)).toEqual(ordered.map((slice) => slice.id));
  });

  function setup(input: { count: number }) {
    const ordered = Array.from({ length: input.count }, (_, order) => aSlice({ order }));
    const slices = faker.helpers.shuffle([...ordered]);
    return { slices: Object.freeze(slices), ordered };
  }
});

describe('sliceSchema', () => {
  it('loads the failed verification a slice recorded with its output and the work around it', () => {
    const failedVerification = aFailedVerification();

    const parsed = sliceSchema.parse({ ...aSlice(), failedVerification });

    expect(parsed.failedVerification).toEqual(failedVerification);
  });
});

describe('earlierFeedback', () => {
  it('returns every round but the latest while the latest feedback is still to address', () => {
    const { history, slice } = setup();

    expect(earlierFeedback(slice)).toEqual(history.slice(0, -1));
  });

  it('returns the whole history once the latest feedback has been cleared', () => {
    const { history, slice } = setup({ verified: true });

    expect(earlierFeedback(slice)).toEqual(history);
  });

  function setup(input: { verified?: boolean } = {}) {
    const history = [faker.lorem.sentence(), faker.lorem.sentence(), faker.lorem.sentence()];
    const slice = aSlice({
      feedbackHistory: history,
      lastFeedback: input.verified ? undefined : history[2],
    });
    return { history, slice };
  }
});

describe('sliceAttempt', () => {
  it('counts a slice never sent back as its first attempt', () => {
    const slice = aSlice({
      reviewCycles: 0,
      hookFailures: 0,
      verificationFailures: 0,
      emptyAttempts: 0,
      ruleFixCycles: 0,
    });

    expect(sliceAttempt(slice)).toBe(1);
  });

  it('adds every send-back of each kind to the first attempt', () => {
    const slice = aSlice({
      reviewCycles: 1,
      hookFailures: 2,
      verificationFailures: 4,
      emptyAttempts: 8,
      ruleFixCycles: 16,
    });

    expect(sliceAttempt(slice)).toBe(32);
  });

  it('moves to the next attempt when verification sends the slice back with no new review', () => {
    const reviewCycles = faker.number.int({ min: 0, max: 5 });
    const verificationFailures = faker.number.int({ min: 0, max: 5 });
    const before = aSlice({ reviewCycles, verificationFailures });

    const after = { ...before, verificationFailures: verificationFailures + 1 };

    expect(sliceAttempt(after)).toBe(sliceAttempt(before) + 1);
  });
});
