import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import {
  aCommit,
  aFeaturePlan,
  anImplementation,
  aSliceStepLocation,
  runId,
  tokenUsage,
} from '../../tests/support/builders.js';
import type { RunEvent } from '../domain/events.js';
import type { MetricRecord } from '../domain/metrics.js';
import { MetricsObserver } from './metrics.js';

describe('MetricsObserver', () => {
  it("records each finished step and retry where it happened, at the time the clock reads, and nothing for an agent's usage, which the run's state records with its call", () => {
    const { observe, records, at } = setup();
    const id = runId();
    const [planned, implemented] = [{ phase: 'planning' } as const, aSliceStepLocation()];
    const commit = aCommit();
    const [planningMs, implementingMs] = [durationMs(), durationMs()];
    const reason = faker.lorem.sentence();

    observe({ type: 'stepStarted', runId: id, at: planned });
    observe({
      type: 'stepFinished',
      runId: id,
      at: planned,
      outcome: { type: 'featurePlanned', plan: aFeaturePlan() },
      durationMs: planningMs,
    });
    observe({ type: 'stepRetried', runId: id, at: implemented, attempt: 1, reason });
    observe({ type: 'agentUsage', runId: id, role: 'implementer', tokens: tokenUsage() });
    observe({
      type: 'stepFinished',
      runId: id,
      at: implemented,
      outcome: anImplementation({ commit }),
      durationMs: implementingMs,
    });

    expect(records).toStrictEqual([
      {
        kind: 'step',
        at,
        runId: id,
        location: planned,
        outcome: 'featurePlanned',
        durationMs: planningMs,
      },
      { kind: 'retry', at, runId: id, location: implemented, reason },
      {
        kind: 'step',
        at,
        runId: id,
        location: implemented,
        outcome: 'implemented',
        durationMs: implementingMs,
        commit,
      },
    ]);
  });

  function setup() {
    const records: MetricRecord[] = [];
    const now = faker.date.recent().getTime();
    const observer = new MetricsObserver((record) => records.push(record), { now: () => now });
    return {
      observe: (event: RunEvent) => observer.handle(event),
      records,
      at: new Date(now).toISOString(),
    };
  }
});

function durationMs() {
  return faker.number.int({ min: 1, max: 60_000 });
}
