import { faker } from '@faker-js/faker';
import { panic } from 'better-result';
import { describe, expect, it } from 'vitest';

import {
  aRejectedReview,
  aRunState,
  aSlice,
  aVerification,
  failureOutput,
  workObservations,
} from '../../tests/support/builders.js';
import { applyOutcome } from './apply-outcome.js';
import { captureOutput, excerptOf } from './diagnostics.js';
import type { Outcome } from './outcome.js';
import { runDiagnostics } from './run-diagnostics.js';
import { type RunState, runStateSchema } from './run-state.js';

describe('run diagnostics', () => {
  it('keeps a rejected review unresolved through the implementation and verification failures after it', () => {
    const { apply, sliceId, command } = setup();
    const feedback = faker.lorem.sentence();
    const output = failureOutput();

    const state = apply(
      { type: 'changesRequested', feedback },
      { type: 'hookRejected', feedback: faker.lorem.sentence() },
      { type: 'nothingChanged', feedback: faker.lorem.sentence() },
      verificationFailure(command, output),
    );

    const diagnostics = runDiagnostics(state);
    expect(diagnostics.unresolvedReviews).toEqual([{ sliceId, feedback, at: 1 }]);
    expect(diagnostics.lastVerificationFailure).toEqual({
      scope: { kind: 'slice', sliceId },
      command,
      output: { captured: true, excerpt: output, truncated: false },
      at: 4,
      current: true,
    });
  });

  it('replaces the unresolved review with the latest rejection', () => {
    const { apply, sliceId } = setup();
    const latest = faker.lorem.sentence();

    const state = apply(
      { type: 'changesRequested', feedback: faker.lorem.sentence() },
      { type: 'rulesFixRequested', feedback: latest },
    );

    expect(runDiagnostics(state).unresolvedReviews).toEqual([{ sliceId, feedback: latest, at: 2 }]);
  });

  it('resolves the rejected review on a later approval and leaves the resolved history out', () => {
    const { apply } = setup();

    const state = apply(
      { type: 'changesRequested', feedback: faker.lorem.sentence() },
      { type: 'approved' },
    );

    expect(state.slices[0].feedbackHistory).toHaveLength(1);
    expect(runDiagnostics(state).unresolvedReviews).toEqual([]);
  });

  it('keeps a slice verification failure as history once a later verification passes', () => {
    const { apply, sliceId, command } = setup();
    const output = failureOutput();

    const state = apply(verificationFailure(command, output), {
      type: 'verified',
      verification: aVerification({ command }),
    });

    expect(runDiagnostics(state).lastVerificationFailure).toMatchObject({
      scope: { kind: 'slice', sliceId },
      output: { captured: true, excerpt: output },
      current: false,
    });
  });

  it('reports the gaps of a failed final check as outstanding, beside its failed verification', () => {
    const { apply, command } = setup({ approved: true });
    const gaps = [faker.lorem.sentence(), faker.lorem.sentence()];
    const output = failureOutput();

    const state = apply(finalCheck({ command, output, gaps }));

    const diagnostics = runDiagnostics(state);
    expect(diagnostics.outstandingGaps).toEqual(gaps);
    expect(diagnostics.lastVerificationFailure).toEqual({
      scope: { kind: 'finalCheck', round: 1 },
      command,
      output: { captured: true, excerpt: output, truncated: false },
      at: 1,
      current: true,
    });
  });

  it('identifies a failure during the repair as later than the final check that asked for it', () => {
    const { apply, command } = setup({ approved: true });
    const repairOutput = failureOutput();

    const state = apply(
      finalCheck({ command, output: failureOutput(), gaps: [faker.lorem.sentence()] }),
      verificationFailure(command, repairOutput),
    );

    const repair = state.slices.find((slice) => slice.status === 'pending');
    const diagnostics = runDiagnostics(state);
    expect(diagnostics.lastVerificationFailure).toMatchObject({
      scope: { kind: 'slice', sliceId: repair?.id },
      output: { excerpt: repairOutput },
      at: 2,
      current: true,
    });
    expect(diagnostics.outstandingGaps).toHaveLength(1);
  });

  it('clears the outstanding gaps on a later successful check and keeps its earlier verification failure as history', () => {
    const { apply, command } = setup({ approved: true });
    const output = failureOutput();

    const state = apply(
      finalCheck({ command, output, gaps: [faker.lorem.sentence()] }),
      finalCheck({ command, gaps: [] }),
    );

    const diagnostics = runDiagnostics(state);
    expect(diagnostics.outstandingGaps).toEqual([]);
    expect(diagnostics.lastVerificationFailure).toEqual({
      scope: { kind: 'finalCheck', round: 1 },
      command,
      output: { captured: true, excerpt: output, truncated: false },
      at: 1,
      current: false,
    });
  });

  it('records the repaired check failing verification again as the current failure of round 2', () => {
    const { apply, command } = setup({ approved: true });
    const output = failureOutput();

    const state = apply(
      finalCheck({ command, output: failureOutput(), gaps: [] }),
      finalCheck({ command, output, gaps: [] }),
    );

    expect(runDiagnostics(state).lastVerificationFailure).toMatchObject({
      scope: { kind: 'finalCheck', round: 2 },
      output: { excerpt: output },
      at: 2,
      current: true,
    });
  });

  it('clears the current final verification failure once a later slice verification passes', () => {
    const { apply, command } = setup({ approved: true });

    const state = apply(finalCheck({ command, output: failureOutput(), gaps: [] }), {
      type: 'verified',
      verification: aVerification({ command }),
    });

    expect(runDiagnostics(state).lastVerificationFailure).toMatchObject({
      scope: { kind: 'finalCheck', round: 1 },
      current: false,
    });
  });

  it('loads a saved tail as the excerpt of its output', () => {
    const { apply, command } = setup();
    const tail = failureOutput();
    const state = apply(verificationFailure(command, failureOutput()));
    const saved = JSON.parse(JSON.stringify(state)) as { slices: { failedVerification: object }[] };
    Object.assign(saved.slices[0].failedVerification, {
      output: { captured: true, tail, truncated: true },
    });

    const reloaded = runStateSchema.parse(saved);

    expect(runDiagnostics(reloaded).lastVerificationFailure?.output).toEqual({
      captured: true,
      excerpt: tail,
      truncated: true,
    });
  });

  it('refuses a saved output file that names a path outside the run', () => {
    const { apply, command } = setup();
    const state = apply(verificationFailure(command, failureOutput()));
    const saved = JSON.parse(JSON.stringify(state)) as { slices: { failedVerification: object }[] };
    Object.assign(saved.slices[0].failedVerification, {
      output: { captured: true, excerpt: '', truncated: true, file: '../../state/run.log' },
    });

    expect(runStateSchema.safeParse(saved).success).toBe(false);
  });

  it('loads back every diagnostic a run saved', () => {
    const { apply, command } = setup();

    const state = apply(
      { type: 'changesRequested', feedback: faker.lorem.sentence() },
      verificationFailure(command, failureOutput()),
    );

    const reloaded = runStateSchema.parse(JSON.parse(JSON.stringify(state)));
    expect(runDiagnostics(reloaded)).toEqual(runDiagnostics(state));
    expect(reloaded.diagnosticSequence).toBe(2);
  });

  it('reports a review left on a stuck slice as unresolved', () => {
    const rejectedReview = aRejectedReview();
    const stuck = aSlice({ status: 'stuck', rejectedReview });

    const state = aRunState({ slices: [stuck] });

    expect(runDiagnostics(state).unresolvedReviews).toEqual([
      { sliceId: stuck.id, ...rejectedReview },
    ]);
  });

  it('marks undefined output unavailable', () => {
    expect(captureOutput(undefined)).toEqual({ captured: false });
  });

  it.each([0, EXCERPT_LIMIT - 1, EXCERPT_LIMIT])(
    'keeps all %i characters without marking output truncated',
    (length) => {
      const output = faker.string.alpha(length);

      expect(captureOutput(output)).toEqual({ captured: true, excerpt: output, truncated: false });
    },
  );

  it.each([EXCERPT_LIMIT + 1, EXCERPT_LIMIT * 400])(
    'keeps the exact beginning and end of %i characters within the limit, counting the rest',
    (length) => {
      const output = faker.string.alphanumeric(length);

      const excerpt = excerptOf(output);

      const { beginning, omitted, end } = partsOf(excerpt);
      expect(excerpt).toHaveLength(EXCERPT_LIMIT);
      expect(output.startsWith(beginning)).toBe(true);
      expect(output.endsWith(end)).toBe(true);
      expect(beginning.length + omitted + end.length).toBe(length);
      expect(Math.abs(beginning.length - end.length)).toBeLessThanOrEqual(1);
    },
  );

  it('leaves an excerpt as it is when it is processed again', () => {
    const excerpt = excerptOf(faker.string.alphanumeric(EXCERPT_LIMIT * 3));

    expect(excerptOf(excerpt)).toBe(excerpt);
    expect(captureOutput(excerpt)).toEqual({ captured: true, excerpt, truncated: false });
  });

  it('keeps the file the whole output was saved in beside its excerpt', () => {
    const output = faker.string.alphanumeric(EXCERPT_LIMIT + 1);
    const file = `${faker.string.alpha({ length: 8, casing: 'lower' })}.log`;

    expect(captureOutput(output, file)).toEqual({
      captured: true,
      excerpt: excerptOf(output),
      truncated: true,
      file,
    });
  });

  function setup({ approved = false }: { approved?: boolean } = {}) {
    const slice = aSlice({ order: 0, status: approved ? 'approved' : 'pending' });
    const start = aRunState({ phase: 'slices', slices: [slice], diagnosticSequence: 0 });
    const apply = (...outcomes: Outcome[]): RunState => outcomes.reduce(applyOutcome, start);
    return { apply, sliceId: slice.id, command: `npm run ${faker.word.verb()}` };
  }
});

function verificationFailure(command: string, output: string): Outcome {
  return {
    type: 'verificationFailed',
    feedback: faker.lorem.sentence(),
    command,
    output: captureOutput(output),
    observed: workObservations(),
  };
}

function finalCheck({
  command,
  output,
  gaps,
}: {
  command: string;
  output?: string;
  gaps: string[];
}): Outcome {
  return {
    type: 'finalChecked',
    verified: output === undefined,
    command,
    output,
    fulfilled: gaps.length === 0,
    gaps,
  };
}

/** How long an excerpt of a failed command's output is at most. */
const EXCERPT_LIMIT = 3000;

/** An excerpt's beginning and end, and the count its marker gives for what lies between. */
function partsOf(excerpt: string): { beginning: string; omitted: number; end: string } {
  const marker = /\n\n\[… (\d+) characters omitted …\]\n\n/.exec(excerpt);
  if (!marker) panic('The excerpt has no omission marker');
  return {
    beginning: excerpt.slice(0, marker.index),
    omitted: Number(marker[1]),
    end: excerpt.slice(marker.index + marker[0].length),
  };
}
