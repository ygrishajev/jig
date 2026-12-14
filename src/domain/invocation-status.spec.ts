import { describe, expect, it } from 'vitest';

import {
  type InvocationStatus,
  outcomeIsComplete,
  outcomeIsResumable,
} from './invocation-status.js';

describe('outcomeIsComplete', () => {
  const completion: Record<InvocationStatus, boolean> = {
    done: true,
    stuck: false,
    halted: false,
    blocked: false,
  };

  it.each(statusesOf(completion))('reports whether %s finished the work', (status) => {
    expect(outcomeIsComplete(status)).toBe(completion[status]);
  });
});

describe('outcomeIsResumable', () => {
  const resumable: Record<InvocationStatus, boolean> = {
    done: false,
    stuck: false,
    halted: true,
    blocked: true,
  };

  it.each(statusesOf(resumable))('reports whether a run that ended %s can be resumed', (status) => {
    expect(outcomeIsResumable(status)).toBe(resumable[status]);
  });
});

/** Every status, read off a record the compiler holds to the whole list. */
function statusesOf(expected: Record<InvocationStatus, boolean>): InvocationStatus[] {
  return Object.keys(expected) as InvocationStatus[];
}
