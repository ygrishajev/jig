import type { Logger } from 'pino';

import { observeAll, RunEvents } from '../observers/run-events.js';
import type { RunEventObserver, RunEventScope } from '../ports/observability.js';

/**
 * Events the given observers hear, inside `scope` when one is given; one that fails is logged,
 * and the others still hear the event.
 */
export function observedEvents(
  logger: Logger,
  observers: readonly RunEventObserver[],
  scope?: RunEventScope,
): RunEvents {
  const events = new RunEvents();
  const onObserverError = (error: unknown): void =>
    logger.warn({ err: error }, 'an observer failed');
  observeAll(
    events,
    observers.map((observer) => (event) => observer.handle(event)),
    onObserverError,
    scope,
  );
  return events;
}
