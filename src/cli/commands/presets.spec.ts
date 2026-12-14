import { faker } from '@faker-js/faker';
import { Result } from 'better-result';
import { Command } from 'commander';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { aPreset } from '../../../tests/support/builders.js';
import type { JigOperations } from '../../app/api.js';
import { ConfigInvalid } from '../../config/errors.js';
import type { CommandIo } from '../command-io.js';
import type { FailureOutput } from '../with-error-handling.js';
import { registerPresetsCommand } from './presets.js';

describe('presets command', () => {
  it("prints the listing's failure and exits with 1", async () => {
    const failure = new ConfigInvalid({ message: faker.lorem.sentence() });
    const { run, listPresets, io, output } = setup({ listed: Result.err(failure) });

    await run();

    expect(listPresets).toHaveBeenCalledOnce();
    expect(io.print).not.toHaveBeenCalled();
    expect(output.printError).toHaveBeenCalledWith(failure.message);
    expect(output.setExitCode).toHaveBeenCalledWith(1);
  });

  it('lists each preset with where it was read from, and its description when it has one', async () => {
    const described = aPreset({ description: faker.lorem.sentence() });
    const bare = aPreset();
    const { run, printed } = setup({ listed: Result.ok([described, bare]) });

    await run();

    const lines = printed().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(new RegExp(`^${described.name}\\s+${described.label.source}\\s+`));
    expect(lines[0]?.endsWith(described.label.location)).toBe(true);
    expect(lines[1]?.trim()).toBe(described.description);
    expect(lines[2]).toMatch(new RegExp(`^${bare.name}\\s+${bare.label.source}\\s+`));
    expect(lines[2]?.endsWith(bare.label.location)).toBe(true);
  });

  it('says there are none rather than printing nothing', async () => {
    const { run, printed } = setup({ listed: Result.ok([]) });

    await run();

    expect(printed()).not.toBe('');
  });

  function setup({ listed }: { listed: Awaited<ReturnType<JigOperations['listPresets']>> }) {
    const listPresets = vi.fn<JigOperations['listPresets']>(async () => listed);
    const io = mock<CommandIo>();
    const output = mock<FailureOutput>();
    const program = new Command();
    registerPresetsCommand(program, listPresets, io, output);
    return {
      listPresets,
      io,
      output,
      printed: () => io.print.mock.calls.at(-1)?.[0] ?? '',
      run: () => program.parseAsync(['presets'], { from: 'user' }),
    };
  }
});
