import { faker } from '@faker-js/faker';
import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';

import { closingOnFlush } from './log-export-worker.js';

describe('closingOnFlush', () => {
  it('settles a flush only once the destination has handled every record and closed', async () => {
    const { destination, received, finishShuttingDown } = setup();
    const records = [faker.lorem.sentence(), faker.lorem.sentence()];
    for (const record of records) destination.write(record);

    const flushing = tracked(destination.flush());
    await nextTurn();
    const settledWhileShuttingDown = flushing.settled();
    finishShuttingDown();
    await flushing.promise;

    expect({ settledWhileShuttingDown, received, closed: destination.closed }).toEqual({
      settledWhileShuttingDown: false,
      received: records,
      closed: true,
    });
  });

  it('settles a flush of a destination that has already closed', async () => {
    const { destination } = setup();
    destination.destroy();
    await nextTurn();

    await expect(destination.flush()).resolves.toBeUndefined();
  });

  function setup() {
    const received: string[] = [];
    let finishShuttingDown = () => {};
    const destination = closingOnFlush(
      new Writable({
        write: (chunk: Buffer, _encoding, done) => {
          received.push(chunk.toString());
          done();
        },
        final: (done) => {
          finishShuttingDown = () => done();
        },
      }),
    );
    return { destination, received, finishShuttingDown: () => finishShuttingDown() };
  }
});

function tracked(promise: Promise<unknown>) {
  let settled = false;
  void promise.then(() => {
    settled = true;
  });
  return { promise, settled: () => settled };
}

function nextTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
