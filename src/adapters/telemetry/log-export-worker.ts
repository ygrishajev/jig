import type { Writable } from 'node:stream';
import openTelemetryTransport, { type Options } from 'pino-opentelemetry-transport';

/** The pino worker target: pino-opentelemetry-transport, closed by a flush request. */
export default async function logExportWorker(
  options: Options,
): Promise<Awaited<ReturnType<typeof openTelemetryTransport>> & { flush(): Promise<void> }> {
  return closingOnFlush(await openTelemetryTransport(options));
}

/**
 * thread-stream's `end()` destroys a worker whose destination takes more than 10 seconds to
 * close, while `flush()` waits as long as the destination does. A flush of `destination`
 * therefore ends it and settles once it has closed, which for pino-opentelemetry-transport is
 * once its logger provider has exported the last records and shut down.
 */
export function closingOnFlush<Destination extends Writable>(
  destination: Destination,
): Destination & { flush(): Promise<void> } {
  return Object.assign(destination, {
    flush: () =>
      new Promise<void>((resolve) => {
        if (destination.closed) {
          resolve();
          return;
        }
        destination.once('close', () => resolve());
        destination.end();
      }),
  });
}
