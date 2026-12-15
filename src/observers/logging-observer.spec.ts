import { faker } from '@faker-js/faker';
import { Writable } from 'node:stream';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';

import { aFeaturePlan, aSliceStepLocation, runId, sliceId } from '../../tests/support/builders.js';
import type { RunEvent } from '../domain/events.js';
import { LoggingObserver } from './logging-observer.js';

const PINO_LEVEL = { debug: 20, info: 30, warn: 40, error: 50 } as const;

describe('LoggingObserver', () => {
  it.each<[keyof typeof PINO_LEVEL, () => RunEvent[]]>([
    [
      'info',
      () => [
        { type: 'stepStarted', runId: runId(), at: aSliceStepLocation() },
        {
          type: 'stepFinished',
          runId: runId(),
          at: { phase: 'planning' },
          outcome: { type: 'featurePlanned', plan: aFeaturePlan() },
          durationMs: durationMs(),
        },
        {
          type: 'sliceStatusChanged',
          runId: runId(),
          sliceId: sliceId(),
          from: 'pending',
          to: 'in_review',
        },
        {
          type: 'agentToolCall',
          runId: runId(),
          role: role(),
          tool: faker.word.verb(),
          args: faker.lorem.words(),
        },
        { type: 'runResumed', runId: runId(), phase: 'planning' },
        { type: 'runHalted', runId: runId(), phase: 'gate' },
        { type: 'runFinished', runId: runId(), phase: 'done' },
      ],
    ],
    [
      'debug',
      () => [
        {
          type: 'stepFailed',
          runId: runId(),
          at: aSliceStepLocation({ sliceStatus: 'in_review' }),
          reason: faker.lorem.sentence(),
          durationMs: durationMs(),
        },
        { type: 'phaseChanged', runId: runId(), from: 'planning', to: 'designing' },
        { type: 'agentMessage', runId: runId(), role: role(), text: faker.lorem.sentence() },
      ],
    ],
    [
      'warn',
      () => [
        {
          type: 'stepRetried',
          runId: runId(),
          at: { phase: 'context' },
          attempt: faker.number.int({ min: 1, max: 5 }),
          reason: faker.lorem.sentence(),
        },
      ],
    ],
    [
      'error',
      () => [
        { type: 'runBlocked', runId: runId(), phase: 'merging', reason: faker.lorem.sentence() },
        { type: 'runFailed', runId: runId(), phase: 'slices', reason: faker.lorem.sentence() },
      ],
    ],
  ])('logs each of its events once at %s, keeping the event as fields', (level, eventsOf) => {
    const events = eventsOf();
    const { observe, lines } = setup();

    events.forEach(observe);

    expect(lines()).toEqual(
      events.map(({ type, ...fields }) =>
        expect.objectContaining({
          level: PINO_LEVEL[level],
          event: type,
          ...JSON.parse(JSON.stringify(fields)),
        }),
      ),
    );
  });

  function setup() {
    const written: string[] = [];
    const sink = new Writable({
      write(chunk, _encoding, done) {
        written.push(chunk.toString());
        done();
      },
    });
    const observer = new LoggingObserver(pino({ level: 'debug' }, sink));
    const observe = (event: RunEvent) => observer.handle(event);
    const lines = () => written.map((line) => JSON.parse(line));
    return { observe, lines };
  }
});

function role() {
  return faker.helpers.arrayElement(['planner', 'implementer', 'reviewer'] as const);
}

function durationMs() {
  return faker.number.int({ min: 1, max: 60_000 });
}
