import type { RunEvent } from '../domain/events.js';
import type { MetricRecord } from '../domain/metrics.js';
import type { Clock } from '../ports/observability.js';

/** Records one line per finished step and per retry; the run's state keeps its agent calls. */
export class MetricsObserver {
  constructor(
    private readonly append: (record: MetricRecord) => void,
    private readonly clock: Clock,
  ) {}

  handle(event: RunEvent): void {
    const at = new Date(this.clock.now()).toISOString();
    switch (event.type) {
      case 'stepFinished':
        return this.append({
          kind: 'step',
          at,
          runId: event.runId,
          location: event.at,
          outcome: event.outcome.type,
          durationMs: event.durationMs,
          ...(event.outcome.type === 'implemented' ? { commit: event.outcome.commit } : {}),
        });
      case 'stepRetried':
        return this.append({
          kind: 'retry',
          at,
          runId: event.runId,
          location: event.at,
          reason: event.reason,
        });
    }
  }
}
