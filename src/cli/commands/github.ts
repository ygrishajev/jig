import type { Command } from 'commander';
import { z } from 'zod';

import type { IssueOutcome, JigOperations } from '../../app/api.js';
import { runIdSchema } from '../../domain/run-id.js';
import type { CommandIo } from '../command-io.js';
import {
  configInputSchema,
  configOption,
  presetInputSchema,
  presetOption,
} from '../config-option.js';
import { logFormatInputSchema, logFormatOption } from '../log-format-option.js';
import { type FailureOutput, withErrorHandling } from '../with-error-handling.js';
import { withInput } from '../with-input.js';

export function registerGithubCommands(
  program: Command,
  implementIssue: JigOperations['implementIssue'],
  { defaultLogFormat, print }: Pick<CommandIo, 'defaultLogFormat' | 'print'>,
  failureOutput?: FailureOutput,
): void {
  program
    .command('github')
    .description('Implement GitHub issues as pull requests')
    .command('implement')
    .description('Implement an issue and open a pull request')
    .option('--issue <number>', 'issue number')
    .option(
      '--id <id>',
      'run id: resumes that run of the issue if it exists, otherwise names the new one; without it, every invocation starts a fresh run',
    )
    .addOption(configOption())
    .addOption(presetOption())
    .addOption(logFormatOption(defaultLogFormat))
    .action(
      withErrorHandling(
        withInput(githubInputSchema, async ({ issue, id, config, preset, logFormat }) => {
          const outcome = await implementIssue({
            issueNumber: issue,
            runId: id,
            configPath: config,
            preset,
            logFormat,
          });
          return outcome.map((published) => {
            print(describeIssueOutcome(published));
          });
        }),
        failureOutput,
      ),
    );
}

const githubInputSchema = logFormatInputSchema
  .merge(configInputSchema)
  .merge(presetInputSchema)
  .extend({ issue: z.coerce.number().int().positive(), id: runIdSchema.optional() });

function describeIssueOutcome(outcome: IssueOutcome): string {
  if (outcome.kind === 'commented') return `${outcome.outcome}: ${outcome.url}`;
  if (outcome.kind === 'refused')
    return `Refused, changes workflows (${outcome.paths.join(', ')}): ${outcome.url}`;
  if (outcome.kind === 'draftPullRequest')
    return `${outcome.reused ? 'Reused draft PR' : 'Draft PR'} (stuck): ${outcome.url}, findings: ${outcome.findingsUrl}`;
  return `${outcome.reused ? 'Reused PR' : 'PR'}: ${outcome.url}`;
}
