import { faker } from '@faker-js/faker';
import { Result } from 'better-result';
import { Command } from 'commander';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import {
  aDesignFinding,
  aMetricsSummary,
  aRunBlockedByDesignReview,
  aRunState,
  aSlice,
  runId,
  someAgentCallTotals,
  someOperationalTotals,
} from '../../../tests/support/builders.js';
import { type JigOperations, RunRequestInvalid, type RunStatus } from '../../app/api.js';
import type { RunState } from '../../domain/run-state.js';
import { runBranchFor } from '../../domain/run-state.js';
import type { CommandIo } from '../command-io.js';
import type { FailureOutput } from '../with-error-handling.js';
import { registerStatusCommand } from './status.js';

describe('status command', () => {
  it('asks for the run it was given, read through the config file it was given', async () => {
    const { run, status, output } = setup();
    const id = runId();
    const config = `${faker.word.noun()}.json`;

    await run([id, '--config', config]);

    expect(status).toHaveBeenCalledWith({ runId: id, configPath: config });
    expect(output.setExitCode).not.toHaveBeenCalled();
  });

  it('refuses a run id it cannot parse without asking for a status', async () => {
    const { run, status, output } = setup();

    await run([faker.string.alpha({ casing: 'upper', length: 8 })]);

    expect(status).not.toHaveBeenCalled();
    expect(output.setExitCode).toHaveBeenCalledWith(1);
  });

  it("prints the operation's failure and exits with 1", async () => {
    const failure = new RunRequestInvalid({ message: faker.lorem.sentence() });
    const { run, output } = setup({ found: Result.err(failure) });

    await run([runId()]);

    expect(output.printError).toHaveBeenCalledWith(failure.message);
    expect(output.setExitCode).toHaveBeenCalledWith(1);
  });

  describe('what it prints', () => {
    it("shows the run's phase, base and branch", async () => {
      const { printedFor } = setup();
      const state = aRunState({ phase: 'slices' });

      const lines = (await printedFor(aStatus({ state }))).split('\n');

      expect(lines[0]).toContain(state.runId);
      expect(lines[0]).toContain(state.phase);
      expect(lines[0]).toContain(state.baseBranch);
      expect(lines.some((line) => line.endsWith(runBranchFor(state.runId)))).toBe(true);
    });

    it('lists the slices in order with their status and the feedback the last attempt got', async () => {
      const { printedFor } = setup();
      const lastFeedback = faker.lorem.sentence();
      const first = aSlice({ order: 0, status: 'approved' });
      const second = aSlice({ order: 1, status: 'pending', lastFeedback });

      const shown = await printedFor(aStatus({ state: aRunState({ slices: [second, first] }) }));

      expect(shown.indexOf(first.id)).toBeLessThan(shown.indexOf(second.id));
      expect(shown).toContain(`[${first.status}] ${first.id}`);
      expect(shown).toContain(lastFeedback);
    });

    it('adds why a blocked run stopped as one line, and says where its documents are', async () => {
      const { printedFor } = setup();
      const blockedReason = faker.lorem.sentence();
      const path = faker.system.filePath();
      const unblocked = aStatus({ state: aRunState(), documents: [{ name: 'design.md', path }] });
      const blocked = { ...unblocked, state: { ...unblocked.state, blockedReason } };

      const unblockedLines = (await printedFor(unblocked)).split('\n');
      const blockedLines = (await printedFor(blocked)).split('\n');

      expect(blockedLines.filter((line) => line.includes(blockedReason))).toHaveLength(1);
      expect(blockedLines.filter((line) => !line.includes(blockedReason))).toEqual(unblockedLines);
      expect(unblockedLines.some((line) => line.endsWith(path))).toBe(true);
    });

    it('names every design finding that blocks the run, and where its review report is', async () => {
      const { printedFor } = setup();
      const outstanding = [aDesignFinding(), aDesignFinding()];
      const state = aRunBlockedByDesignReview({ outstanding });
      const path = faker.system.filePath();

      const shown = await printedFor(
        aStatus({
          state,
          documents: [{ name: 'design-review.md', path }],
        }),
      );

      for (const finding of outstanding) {
        expect(shown).toContain(finding.id);
        expect(shown).toContain(finding.recommendation);
      }
      expect(shown).toContain(path);
    });

    it('lists the saved output files and where the output of the current failure is', async () => {
      const { printedFor } = setup();
      const outputs = [outputFile(), outputFile()];
      const current = outputs[1];

      const shown = await printedFor(
        aStatus({ state: aRunState(), outputs, currentFailureOutput: current }),
      );

      const lines = shown.split('\n');
      for (const output of outputs) expect(lines).toContain(`  ${output.path}`);
      expect(lines.filter((line) => line.endsWith(current.path))).toHaveLength(2);
    });

    it('names the output of the current failure when this machine does not hold it', async () => {
      const { printedFor } = setup();
      const { name } = outputFile();

      const shown = await printedFor(
        aStatus({ state: aRunState(), currentFailureOutput: { name, path: undefined } }),
      );

      expect(shown).toContain(name);
      expect(shown).not.toContain(String(undefined));
    });

    it.each([
      ['a step has run here', { steps: 1 }, { calls: 0 }],
      ['the run saved an agent call elsewhere', { steps: 0 }, { calls: 1 }],
    ])('sums up the run so far once %s', async (_case, operational, calls) => {
      const { printedFor } = setup();
      const metricsLine = faker.lorem.sentence();
      const metrics = aMetricsSummary({
        thisMachine: someOperationalTotals(operational),
        wholeRun: someAgentCallTotals(calls),
      });

      const shown = await printedFor(aStatus({ state: aRunState(), metrics, metricsLine }));

      expect(shown.split('\n').at(-1)).toBe(`So far: ${metricsLine}`);
    });

    it('shows no summary before any step or agent call', async () => {
      const { printedFor } = setup();
      const metricsLine = faker.lorem.sentence();
      const metrics = aMetricsSummary({
        thisMachine: someOperationalTotals({ steps: 0 }),
        wholeRun: someAgentCallTotals({ calls: 0 }),
      });

      const state = aRunState({ slices: [] });

      const shown = await printedFor(aStatus({ state, metrics, metricsLine }));

      expect(shown.split('\n').at(-1)?.endsWith(runBranchFor(state.runId))).toBe(true);
    });

    it('shows no slice list for a run that has none yet', async () => {
      const { printedFor } = setup();

      const plain = await printedFor(aStatus({ state: aRunState({ slices: [] }) }));
      const sliced = await printedFor(aStatus({ state: aRunState({ slices: [aSlice()] }) }));

      expect(plain.split('\n').length).toBeLessThan(sliced.split('\n').length - 1);
    });
  });

  function setup({
    found = Result.ok(aStatus({ state: aRunState() })),
  }: { found?: Awaited<ReturnType<JigOperations['status']>> } = {}) {
    const status = vi.fn<JigOperations['status']>(async () => found);
    const io = mock<CommandIo>();
    const output = mock<FailureOutput>();
    const program = new Command();
    registerStatusCommand(program, status, io, output);
    const run = (args: string[]) => program.parseAsync(['status', ...args], { from: 'user' });
    return {
      status,
      output,
      run,
      printedFor: async (shown: RunStatus) => {
        status.mockResolvedValueOnce(Result.ok(shown));
        await run([shown.state.runId]);
        return io.print.mock.calls.at(-1)?.[0] ?? '';
      },
    };
  }
});

function aStatus({
  state,
  documents = [],
  outputs = [],
  currentFailureOutput,
  metrics = aMetricsSummary(),
  metricsLine = faker.lorem.sentence(),
}: Partial<RunStatus> & { state: RunState }): RunStatus {
  return { state, documents, outputs, currentFailureOutput, metrics, metricsLine };
}

function outputFile() {
  const name = `${faker.lorem.slug()}-${faker.string.uuid()}.log`;
  return { name, path: `${faker.system.directoryPath()}/${name}` };
}
