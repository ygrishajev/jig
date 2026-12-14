import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import {
  aMetricsSummary,
  someAgentCallTotals,
  someOperationalTotals,
} from '../../tests/support/builders.js';
import type { AgentCallTotals } from '../domain/agent-call.js';
import { formatSummary } from './run-summary.js';

describe('formatSummary', () => {
  it("reads as one line, the whole run's agent calls apart from this machine's steps", () => {
    const summary = aMetricsSummary({
      wholeRun: {
        calls: 9,
        costUsd: 1.844,
        costReported: 9,
        tokens: 412_000,
        tokensReported: 9,
        tokensIncomplete: 0,
      },
      thisMachine: someOperationalTotals({
        slicesCommitted: 1,
        reviewRounds: 0,
        durationMs: 125_000,
        retries: 0,
      }),
    });

    expect(formatSummary(summary)).toBe(
      'whole run: 9 agent calls · 412k tokens · $1.84 · this machine: 1 slice · 0 review rounds · 2m 5s',
    );
  });

  it('says how many calls a partly reported total covers', () => {
    const summary = aMetricsSummary({
      wholeRun: {
        calls: 5,
        costUsd: 0.5,
        costReported: 2,
        tokens: 1200,
        tokensReported: 3,
        tokensIncomplete: 0,
      },
    });

    expect(formatSummary(summary)).toMatch(
      /^whole run: 5 agent calls · 1\.2k tokens from 3 of 5 calls · \$0\.50 from 2 of 5 calls · /,
    );
  });

  it('labels a token total that holds calls whose accounting fell short as incomplete', () => {
    const summary = aMetricsSummary({
      wholeRun: {
        calls: 4,
        costReported: 0,
        tokens: 2500,
        tokensReported: 3,
        tokensIncomplete: 2,
      },
    });

    expect(formatSummary(summary)).toMatch(
      /^whole run: 4 agent calls · 2\.5k tokens from 3 of 4 calls \(2 calls incomplete\) · cost unknown · /,
    );
  });

  it('shows cost and tokens no call reported as unknown, never as zero', () => {
    const calls = faker.number.int({ min: 1, max: 9 });
    const summary = aMetricsSummary({
      wholeRun: { calls, costReported: 0, tokensReported: 0, tokensIncomplete: 0 },
    });

    expect(formatSummary(summary)).toMatch(
      new RegExp(`^whole run: ${calls} agent calls? · tokens unknown · cost unknown · `),
    );
  });

  it('counts no tokens or cost for a run that has made no agent call', () => {
    const calls = faker.number.int({ min: 2, max: 9 });
    const reported = someAgentCallTotals({ calls });
    const thisMachine = someOperationalTotals();
    const segments = (wholeRun: AgentCallTotals) =>
      formatSummary(aMetricsSummary({ wholeRun, thisMachine })).split(' · ');
    const [callCount = '', , , ...rest] = segments(reported);

    expect(segments({ ...reported, calls: 0 })).toEqual([
      callCount.replace(String(calls), '0'),
      ...rest,
    ]);
  });

  it('shows the time of a run shorter than a minute in seconds alone', () => {
    const seconds = faker.number.int({ min: 1, max: 59 });
    const thisMachine = someOperationalTotals({ durationMs: seconds * 1000, retries: 0 });

    expect(formatSummary(aMetricsSummary({ thisMachine }))).toMatch(new RegExp(` · ${seconds}s$`));
  });

  it('shows a reported zero cost as zero', () => {
    const summary = aMetricsSummary({ wholeRun: someAgentCallTotals({ calls: 1, costUsd: 0 }) });

    expect(formatSummary(summary)).toMatch(/ · \$0\.00 · this machine: /);
  });

  it('counts retries once a run has had one', () => {
    const retries = faker.number.int({ min: 2, max: 9 });

    expect(
      formatSummary(aMetricsSummary({ thisMachine: someOperationalTotals({ retries }) })),
    ).toMatch(new RegExp(` · ${retries} retries$`));
  });
});
