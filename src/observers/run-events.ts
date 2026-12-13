import { isPanic, panic } from 'better-result';
import { EventEmitter } from 'node:events';

import type { RunEvent } from '../domain/events.js';
import { messageOf } from '../failures/messages.js';
import type { EventSink, RunEventScope } from '../ports/observability.js';

export type RunEventMap = { event: [RunEvent] };

export class RunEvents extends EventEmitter<RunEventMap> implements EventSink {
  publish(event: RunEvent): void {
    this.emit('event', event);
  }
}

/**
 * Subscribes observers to every event, each heard inside `scope`'s dispatch of it. EventEmitter
 * calls listeners synchronously, so a throwing observer, the scope's included, would otherwise
 * abort the run that published the event. A `Panic` is a bug, and still does.
 */
export function observeAll(
  events: RunEvents,
  handlers: readonly ((event: RunEvent) => void)[],
  onObserverError: (error: unknown) => void,
  scope: RunEventScope = unscoped,
): void {
  const deliverToEach = (event: RunEvent): void => {
    for (const handle of handlers) handleIsolated(() => handle(event), onObserverError);
  };
  events.on('event', (event) =>
    handleIsolated(() => scope.dispatch(event, () => deliverToEach(event)), onObserverError),
  );
}

const unscoped: RunEventScope = { dispatch: (_event, deliver) => deliver() };

function handleIsolated(handle: () => void, onObserverError: (error: unknown) => void): void {
  try {
    handle();
  } catch (error) {
    if (isPanic(error)) panic(messageOf(error), error);
    onObserverError(error);
  }
}
