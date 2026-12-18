import type { Command } from 'commander';

import type { JigOperations, RunStatus } from '../../app/api.js';
import { runIdSchema } from '../../domain/run-id.js';
import { runBranchFor } from '../../domain/run-state.js';
import { slicesInOrder } from '../../domain/slice.js';
import type { CommandIo } from '../command-io.js';
import { configInputSchema, configOption } from '../config-option.js';
import { type FailureOutput, withErrorHandling } from '../with-error-handling.js';
import { withInput } from '../with-input.js';

export function registerStatusCommand(
  program: Command,
  status: JigOperations['status'],
  { print }: Pick<CommandIo, 'print'>,
  failureOutput?: FailureOutput,
): void {
  program
    .command('status')
    .description('Show where a run is, without changing anything')
    .argument('<id>', 'run id')
    .addOption(configOption())
    .action(
      withErrorHandling(
        withInput(statusInputSchema, async ({ id, config }) => {
          const found = await status({ runId: id, configPath: config });
          return found.map((run) => {
            print(describeRun(run));
          });
        }),
        failureOutput,
      ),
    );
}

const statusInputSchema = configInputSchema.extend({ id: runIdSchema });

function describeRun({
  state,
  documents,
  outputs,
  currentFailureOutput,
  metrics,
  metricsLine,
}: RunStatus): string {
  const slices = slicesInOrder(state.slices).map((slice) => {
    const line = `  [${slice.status}] ${slice.id} — ${slice.title}`;
    return slice.lastFeedback ? `${line}\n      feedback: ${slice.lastFeedback}` : line;
  });
  return [
    `Run ${state.runId} — ${state.phase} (base: ${state.baseBranch})`,
    ...(state.blockedReason ? [`Blocked: ${state.blockedReason}`] : []),
    `${'branch'.padEnd(18)} ${runBranchFor(state.runId)}`,
    ...documents.map((document) => `${document.name.padEnd(18)} ${document.path}`),
    ...failureOutputLines(currentFailureOutput),
    ...(outputs.length > 0
      ? ['Failed output:', ...outputs.map((output) => `  ${output.path}`)]
      : []),
    ...(slices.length > 0 ? ['Slices:', ...slices] : []),
    ...(metrics.thisMachine.steps > 0 || metrics.wholeRun.calls > 0
      ? [`So far: ${metricsLine}`]
      : []),
  ].join('\n');
}

function failureOutputLines(output: RunStatus['currentFailureOutput']): string[] {
  if (!output) return [];
  return [
    `${'current failure'.padEnd(18)} ${output.path ?? `${output.name} (not on this machine)`}`,
  ];
}
