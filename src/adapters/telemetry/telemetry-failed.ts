import { TaggedError } from 'better-result';

/** OpenTelemetry could not start, export or shut down; the run carries on without it. */
export class TelemetryFailed extends TaggedError('TelemetryFailed')<{ message: string }> {}
