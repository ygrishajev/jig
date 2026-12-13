import { describe, expect, it } from 'vitest';

import {
  INVOCATION_STATUSES,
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

  it.each(INVOCATION_STATUSES)('reports whether %s finished the work', (status) => {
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

  it.each(INVOCATION_STATUSES)('reports whether a run that ended %s can be resumed', (status) => {
    expect(outcomeIsResumable(status)).toBe(resumable[status]);
  });
});
