import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import {
  aCommit,
  anImplementation,
  runId,
  sliceId,
  tokenUsage,
} from '../../tests/support/builders.js';
import { SteppingClock } from '../../tests/support/fakes.js';
import type { RunEvent, StepLocation } from '../domain/events.js';
import type { MetricRecord } from '../domain/metrics.js';
import { MetricsObserver } from './metrics.js';

describe('MetricsObserver', () => {
  it("logs nothing for an agent's usage, which the run's state records with its call", () => {
    const { observe, records } = setup();
    const id = runId();
    const at: StepLocation = { phase: 'slices', sliceId: sliceId(), sliceStatus: 'pending' };

    observe({ type: 'stepStarted', runId: id, at });
    observe({ type: 'agentUsage', runId: id, role: 'implementer', tokens: tokenUsage() });

    expect(records).toEqual([]);
  });

  it('records a retry where it happened and why', () => {
    const { observe, records } = setup();
    const at: StepLocation = { phase: 'planning', sliceId: undefined, sliceStatus: undefined };
    const reason = faker.lorem.sentence();

    observe({ type: 'stepRetried', runId: runId(), at, attempt: 1, reason });

    expect(records).toMatchObject([{ kind: 'retry', location: at, reason }]);
  });

  it('records a step with its outcome, duration and the size of its commit', () => {
    const { observe, records } = setup();
    const commit = aCommit();
    const durationMs = faker.number.int({ min: 1, max: 60_000 });

    observe({
      type: 'stepFinished',
      runId: runId(),
      at: { phase: 'slices', sliceId: sliceId(), sliceStatus: 'pending' },
      outcome: anImplementation({ commit }),
      durationMs,
    });

    expect(records[0]).toMatchObject({ kind: 'step', outcome: 'implemented', durationMs, commit });
  });

  function setup() {
    const records: MetricRecord[] = [];
    const observer = new MetricsObserver((record) => records.push(record), new SteppingClock());
    return { observe: (event: RunEvent) => observer.handle(event), records };
  }
});
