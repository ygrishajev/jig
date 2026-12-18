import { type Result, TaggedError } from 'better-result';

import type { OutputFileName } from '../domain/diagnostics.js';

/** The whole output of a run's failed commands, kept on this machine beside the run's state. */
export interface FailedOutputs {
  /** Saves `output` in a new file whose name starts with `label`; it never replaces a file. */
  save(label: string, output: string): Promise<Result<OutputFileName, FailedOutputNotSaved>>;
  /** Where this machine holds the saved file, or undefined when it does not hold it. */
  locate(name: OutputFileName): string | undefined;
}

/** The output could not be written to its file: a full disk, a permission, a symbolic link in the way. */
export class FailedOutputNotSaved extends TaggedError('FailedOutputNotSaved')<{
  message: string;
}> {}
