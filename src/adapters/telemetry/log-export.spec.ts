import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { FakeLogTransport } from '../../../tests/support/fakes.js';
import type { WarningLog } from '../../ports/observability.js';
import { logExport } from './log-export.js';
import { TelemetryFailed } from './telemetry-failed.js';

describe('logExport', () => {
  it('hands the transport every record written before closing, and drops one written after', async () => {
    const { records, close, transport } = setup();
    const kept = faker.lorem.sentence();

    records.write(kept);
    transport.becomeReady();
    const closing = close();
    records.write(faker.lorem.sentence());
    transport.finishExporting();
    await closing;

    expect(transport.written).toEqual([kept]);
  });

  it('asks the worker to flush once it is ready, and closes once the worker has shut down', async () => {
    const { close, transport } = setup();

    const closing = tracked(close());
    await nextTurn();
    const flushedBeforeReady = transport.flushed;
    transport.becomeReady();
    await nextTurn();
    const closedBeforeShutdown = closing.settled();
    transport.finishExporting();
    await closing.promise;

    expect({
      flushedBeforeReady,
      flushedAfterReady: transport.flushed,
      closedBeforeShutdown,
    }).toEqual({
      flushedBeforeReady: false,
      flushedAfterReady: true,
      closedBeforeShutdown: false,
    });
  });

  it('finishes closing when the worker exited before it was ever ready', async () => {
    const { close, transport } = setup();

    transport.finishExporting();

    expect((await close()).isOk()).toBe(true);
  });

  it('fails to close, without waiting on the worker, when the transport cannot be flushed', async () => {
    const { close, transport } = setup();
    transport.failFlushing(new Error(faker.lorem.sentence()));
    transport.becomeReady();

    const closed = await close();

    expect(closed.isErr() && closed.error).toBeInstanceOf(TelemetryFailed);
  });

  it('reports a failed export to the log it was given', () => {
    const { transport, log } = setup();
    const failure = new Error(faker.lorem.sentence());

    transport.emit('error', failure);

    expect(log.warn).toHaveBeenCalledWith({ err: failure }, expect.any(String));
  });

  function setup() {
    const transport = new FakeLogTransport();
    const log = mock<WarningLog>();
    const { records, close } = logExport(transport, log);
    return { transport, log, records, close };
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
