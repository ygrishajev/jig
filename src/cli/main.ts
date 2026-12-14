import { Command } from 'commander';

import type { JigOperations } from '../app/api.js';
import { registerPresetsCommand } from './commands/presets.js';
import { registerRunCommand } from './commands/run.js';
import { registerSandboxCommands } from './commands/sandbox.js';
import { registerStatusCommand } from './commands/status.js';
import type { CommandIo } from './command-io.js';
import type { FailureOutput } from './with-error-handling.js';

export function buildCli(
  operations: JigOperations,
  io: CommandIo,
  version: string,
  failureOutput?: FailureOutput,
): Command {
  const program = new Command();
  program.name('jig').description('Agentic SDLC pipeline orchestrator').version(version);
  registerSandboxCommands(program, operations, io, failureOutput);
  registerRunCommand(program, operations.run, io, failureOutput);
  registerStatusCommand(program, operations.status, io, failureOutput);
  registerPresetsCommand(program, operations.listPresets, io, failureOutput);
  return program;
}
