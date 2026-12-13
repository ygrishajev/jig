import { faker } from '@faker-js/faker';
import { isPanic, panic } from 'better-result';
import { describe, expect, it } from 'vitest';

import { runId } from '../../tests/support/builders.js';
import type { RunEvent } from '../domain/events.js';
import type { RunEventScope } from '../ports/observability.js';
import { observeAll, RunEvents } from './run-events.js';

describe('RunEvents', () => {
  it('hands every published event to its listeners, in order', () => {
    const events = new RunEvents();
    const received: RunEvent[] = [];
    events.on('event', (event) => received.push(event));
    const finished: RunEvent = { type: 'runFinished', runId: runId(), phase: 'done' };
    const blocked: RunEvent = {
      type: 'runBlocked',
      runId: runId(),
      phase: 'merging',
      reason: faker.lorem.sentence(),
    };

    events.publish(finished);
    events.publish(blocked);

    expect(received).toEqual([finished, blocked]);
  });

  it('keeps the run going when an observer fails', () => {
    const events = new RunEvents();
    const received: RunEvent[] = [];
    const failures: unknown[] = [];
    observeAll(
      events,
      [
        () => {
          throw new Error(faker.lorem.sentence());
        },
        (event) => received.push(event),
      ],
      (error) => failures.push(error),
    );
    const event: RunEvent = { type: 'runFinished', runId: runId(), phase: 'done' };

    expect(() => events.publish(event)).not.toThrow();
    expect(received).toEqual([event]);
    expect(failures).toHaveLength(1);
  });

  it('lets a bug in an observer through', () => {
    const events = new RunEvents();
    observeAll(events, [() => panic(faker.lorem.sentence())], () => {});
    const event: RunEvent = { type: 'runFinished', runId: runId(), phase: 'done' };

    expect(isPanic(captured(() => events.publish(event)))).toBe(true);
  });

  it('hands each event to the observers inside its scope, isolating each from the others', () => {
    const { events, heard, failures } = setup({ scope: 'delivers' });

    events.publish({ type: 'runFinished', runId: runId(), phase: 'done' });

    expect(heard).toEqual(['opened runFinished', 'heard runFinished', 'closed runFinished']);
    expect(failures).toHaveLength(1);
  });

  it('keeps the run going when its scope fails', () => {
    const { events, heard, failures } = setup({ scope: 'fails' });

    expect(() =>
      events.publish({ type: 'runFinished', runId: runId(), phase: 'done' }),
    ).not.toThrow();
    expect(heard).toEqual([]);
    expect(failures).toHaveLength(1);
  });

  function setup(input: { scope: 'delivers' | 'fails' }) {
    const events = new RunEvents();
    const heard: string[] = [];
    const failures: unknown[] = [];
    const scope: RunEventScope = {
      dispatch: (event, deliver) => {
        if (input.scope === 'fails') throw new Error(faker.lorem.sentence());
        heard.push(`opened ${event.type}`);
        deliver();
        heard.push(`closed ${event.type}`);
      },
    };
    observeAll(
      events,
      [
        () => {
          throw new Error(faker.lorem.sentence());
        },
        (event) => heard.push(`heard ${event.type}`),
      ],
      (error) => failures.push(error),
      scope,
    );
    return { events, heard, failures };
  }
});

function captured(act: () => void): unknown {
  try {
    act();
  } catch (error) {
    return error;
  }
  return undefined;
}
