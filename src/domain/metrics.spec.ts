import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import {
  aCommit,
  anAgentCall,
  aSliceStepLocation,
  runId,
  sliceId,
} from '../../tests/support/builders.js';
import { type MetricRecord, summarizeMetrics } from './metrics.js';

describe('summarizeMetrics', () => {
  it("totals this machine's duration, steps, retries, review rounds and committed slices", () => {
    const first = sliceId();
    const second = sliceId();
    const firstCommit = aCommit();
    const secondCommit = aCommit();
    const records: MetricRecord[] = [
      step({ sliceId: first, outcome: 'implemented', durationMs: 1000, commit: firstCommit }),
      step({ sliceId: first, outcome: 'changesRequested', durationMs: 2000 }),
      step({
        sliceId: first,
        outcome: 'implemented',
        durationMs: 3000,
        commit: aCommit({ ...firstCommit }),
      }),
      step({ sliceId: second, outcome: 'implemented', durationMs: 4000, commit: secondCommit }),
      {
        kind: 'retry',
        at: now(),
        runId: runId(),
        location: { phase: 'context' },
        reason: faker.lorem.sentence(),
      },
    ];

    const summary = summarizeMetrics([], records);

    expect(summary.thisMachine).toEqual({
      durationMs: 10_000,
      steps: 4,
      retries: 1,
      reviewRounds: 1,
      slicesCommitted: 2,
      linesChanged: [firstCommit, firstCommit, secondCommit].reduce(
        (total, commit) => total + commit.insertions + commit.deletions,
        0,
      ),
    });
  });

  it("counts the whole run's agent calls from its state, with no step logged here", () => {
    const calls = [anAgentCall(), anAgentCall({ usage: undefined })];

    const summary = summarizeMetrics(calls, []);

    expect(summary.wholeRun.calls).toBe(calls.length);
    expect(summary.thisMachine.steps).toBe(0);
  });

  it('counts a rules-only rejection as a review round', () => {
    const summary = summarizeMetrics(
      [],
      [
        step({ sliceId: sliceId(), outcome: 'rulesFixRequested', durationMs: 1000 }),
        step({ sliceId: sliceId(), outcome: 'changesRequested', durationMs: 1000 }),
      ],
    );

    expect(summary.thisMachine.reviewRounds).toBe(2);
  });
});

function step(input: {
  sliceId: string;
  outcome: 'implemented' | 'changesRequested' | 'rulesFixRequested';
  durationMs: number;
  commit?: ReturnType<typeof aCommit>;
}): MetricRecord {
  return {
    kind: 'step',
    at: now(),
    runId: runId(),
    location: aSliceStepLocation({ sliceId: input.sliceId }),
    outcome: input.outcome,
    durationMs: input.durationMs,
    ...(input.commit ? { commit: input.commit } : {}),
  };
}

function now() {
  return new Date().toISOString();
}
