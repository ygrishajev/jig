import { faker } from '@faker-js/faker';
import { Result } from 'better-result';
import { Command } from 'commander';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { aRunState, aSlice, presetName, runId } from '../../../tests/support/builders.js';
import { fakeStandardInput } from '../../../tests/support/fake-standard-input.js';
import { tempDirectory } from '../../../tests/support/temp-directory.js';
import { type JigOperations, type RunReport, RunRequestInvalid } from '../../app/api.js';
import { runBranchFor, runStopReason } from '../../domain/run-state.js';
import type { StandardInput } from '../../ports/request-inputs.js';
import type { OutcomeLog } from '../command-io.js';
import type { FailureOutput } from '../with-error-handling.js';
import { registerRunCommand } from './run.js';

describe('run command', () => {
  it('starts the run a request file describes, with the options it was given', async () => {
    const text = faker.lorem.paragraph();
    const { parse, run, writeRequest } = setup();
    const file = await writeRequest(text);
    const id = runId();
    const config = `${faker.word.noun()}.json`;
    const preset = presetName();

    await parse([file, '--id', id, '--no-merge', '--config', config, '--preset', preset]);

    expect(run).toHaveBeenCalledWith({
      run: { start: { text, file, merge: false }, runId: id },
      configPath: config,
      preset: { kind: 'named', name: preset },
      logFormat: 'json',
    });
  });

  it('resumes the run an id names and tells the operator what to do next', async () => {
    const state = aRunState({ phase: 'done' });
    const { parse, run, outcomeLog, output } = setup({ report: { state, status: 'done' } });

    await parse(['--id', state.runId]);

    expect(run).toHaveBeenCalledWith(expect.objectContaining({ run: { resume: state.runId } }));
    expect(outcomeLog.info).toHaveBeenCalledWith(
      { runId: state.runId, branch: runBranchFor(state.runId) },
      expect.stringContaining(runBranchFor(state.runId)),
    );
    expect(output.setExitCode).not.toHaveBeenCalled();
  });

  it('asks the operation for a preset on a bare --preset', async () => {
    const { parse, run } = setup();

    await parse(['--id', runId(), '--preset']);

    expect(run).toHaveBeenCalledWith(expect.objectContaining({ preset: { kind: 'ask' } }));
  });

  it("prints the operation's failure and exits with 1", async () => {
    const failure = new RunRequestInvalid({ message: faker.lorem.sentence() });
    const { parse, output, outcomeLog } = setup({ failure });

    await parse(['--id', runId()]);

    expect(output.printError).toHaveBeenCalledWith(failure.message);
    expect(output.setExitCode).toHaveBeenCalledWith(1);
    expect(outcomeLog.info).not.toHaveBeenCalled();
  });

  it('refuses input that names neither a request nor a run without asking for one', async () => {
    const { parse, run, output } = setup();

    await parse([]);

    expect(run).not.toHaveBeenCalled();
    expect(output.setExitCode).toHaveBeenCalledWith(1);
  });

  it('refuses a terminal on standard input without reading it or asking for a run', async () => {
    const standardInput = fakeStandardInput({ isTerminal: true });
    const { parse, run, output } = setup({ standardInput });

    await parse(['-']);

    expect(standardInput.readAll).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(output.setExitCode).toHaveBeenCalledWith(1);
  });

  it('refuses blank piped text without asking for a run', async () => {
    const { parse, run, output } = setup({
      standardInput: fakeStandardInput({ text: ' \n\t\n' }),
    });

    await parse(['-']);

    expect(run).not.toHaveBeenCalled();
    expect(output.setExitCode).toHaveBeenCalledWith(1);
  });

  it('refuses a request file it cannot read without asking for a run', async () => {
    const { parse, run, output } = setup();

    await parse([`${faker.string.uuid()}.md`]);

    expect(run).not.toHaveBeenCalled();
    expect(output.setExitCode).toHaveBeenCalledWith(1);
  });

  it('starts a run that merges and leaves its id to the operation when neither is given', async () => {
    const text = faker.lorem.paragraph();
    const { parse, run, writeRequest } = setup();
    const file = await writeRequest(text);

    await parse([file]);

    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ run: { start: { text, file, merge: true } }, preset: undefined }),
    );
  });

  it('reads the request from standard input when the request is -', async () => {
    const text = faker.lorem.paragraph();
    const { parse, run } = setup({ standardInput: fakeStandardInput({ text }) });

    await parse(['-']);

    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ run: { start: { text, merge: true } } }),
    );
  });

  it.each([
    ['a run id', ['--id', '../x']],
    ['a preset name that could leave the presets directory', ['--id', 'a', '--preset', '../x']],
  ])('refuses %s it cannot parse without asking for a run', async (_, args) => {
    const { parse, run, output } = setup();

    await parse(args);

    expect(run).not.toHaveBeenCalled();
    expect(output.setExitCode).toHaveBeenCalledWith(1);
  });

  it('refuses a run id it cannot parse beside a request without reading the request', async () => {
    const { parse, run, output, writeRequest } = setup();
    const file = await writeRequest(faker.lorem.paragraph());

    await parse([file, '--id', '../x']);

    expect(run).not.toHaveBeenCalled();
    expect(output.setExitCode).toHaveBeenCalledWith(1);
  });

  describe('what it tells the operator to do next', () => {
    it('names the branch holding the work, with nothing to resume, once the run is done', async () => {
      const state = aRunState({ phase: 'done' });

      const step = await nextStepFor({ state, status: 'done' });

      expect(step).toContain(runBranchFor(state.runId));
      expect(step).not.toContain(`jig run --id ${state.runId}`);
    });

    it('asks for the design to be read before resuming a run paused after planning', async () => {
      const state = aRunState({ phase: 'paused' });

      const step = await nextStepFor({ state, status: 'halted' });

      expect(step).toContain(`jig run --id ${state.runId}`);
      expect(step).not.toContain(runBranchFor(state.runId));
    });

    it('gives the reason a blocked run stopped and how to resume it', async () => {
      const reason = faker.lorem.sentence();
      const state = aRunState({ phase: 'merging', blockedReason: reason });

      const step = await nextStepFor({ state, status: 'blocked', reason });

      expect(step).toContain(reason);
      expect(step).toContain(`jig run --id ${state.runId}`);
    });

    it.each(['hookFailures', 'verificationFailures'] as const)(
      'reports an exhausted %s budget and points to its feedback',
      async (counter) => {
        const state = aRunState({
          phase: 'stuck',
          slices: [aSlice({ status: 'stuck', [counter]: 3 })],
        });

        const step = await nextStepFor({ state, status: 'stuck' });

        expect(step).toContain(runStopReason(state));
        expect(step).toContain(`jig status ${state.runId}`);
      },
    );

    it('names the stuck slice and its branch, and points to status rather than a resume', async () => {
      const stuck = aSlice({ status: 'stuck' });
      const state = aRunState({ phase: 'stuck', slices: [aSlice({ status: 'approved' }), stuck] });

      const step = await nextStepFor({ state, status: 'stuck' });

      expect(step).toContain(stuck.id);
      expect(step).toContain(runBranchFor(state.runId));
      expect(step).toContain(`jig status ${state.runId}`);
      expect(step).not.toContain('jig run --id');
    });

    async function nextStepFor(report: RunReport) {
      const { parse, outcomeLog } = setup({ report });
      await parse(['--id', report.state.runId]);
      return outcomeLog.info.mock.calls.at(-1)?.[1];
    }
  });

  function setup(
    input: {
      report?: RunReport;
      failure?: RunRequestInvalid;
      standardInput?: StandardInput;
    } = {},
  ) {
    const report = input.report ?? { state: aRunState(), status: 'done' as const };
    const run = vi.fn<JigOperations['run']>(async () =>
      input.failure ? Result.err(input.failure) : Result.ok(report),
    );
    const outcomeLog = mock<OutcomeLog>();
    const output = mock<FailureOutput>();
    const standardInput = input.standardInput ?? fakeStandardInput();
    const program = new Command();
    registerRunCommand(
      program,
      run,
      {
        requestInputs: {
          cwd: () => process.cwd(),
          standardInput: () => standardInput,
          readTextFile: (file) => readFile(file, 'utf-8'),
        },
        outcomeLog: () => outcomeLog,
        defaultLogFormat: 'json',
      },
      output,
    );
    return {
      run,
      outcomeLog,
      output,
      parse: async (argv: string[]) => {
        await program.parseAsync(['run', ...argv, '--log-format', 'json'], { from: 'user' });
      },
      writeRequest: async (text: string) => {
        const file = path.join(
          await tempDirectory('jig-run-request-'),
          `${faker.string.uuid()}.md`,
        );
        await writeFile(file, text);
        return file;
      },
    };
  }
});
