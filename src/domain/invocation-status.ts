export type InvocationStatus = 'done' | 'stuck' | 'halted' | 'blocked';

/** Whether an invocation finished the run's work, merged or not. */
export function outcomeIsComplete(status: InvocationStatus): boolean {
  return status === 'done';
}

/** Whether resuming the run can take it further: a stuck run has ended, a done one has finished. */
export function outcomeIsResumable(status: InvocationStatus): boolean {
  return status === 'halted' || status === 'blocked';
}
