import { faker } from '@faker-js/faker';
import { Result } from 'better-result';
import { Command } from 'commander';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { presetName, runId } from '../../../tests/support/builders.js';
import type { IssueOutcome, JigOperations } from '../../app/api.js';
import { GithubRefused } from '../../ports/github.js';
import type { CommandIo } from '../command-io.js';
import type { FailureOutput } from '../with-error-handling.js';
import { registerGithubCommands } from './github.js';

describe('github implement command', () => {
  it('describes a newly opened PR ending with its URL, with nothing a draft adds', async () => {
    const { printedFor } = setup();
    const outcome = { kind: 'pullRequest', url: faker.internet.url(), reused: false } as const;

    expect((await printedFor(outcome)).endsWith(outcome.url)).toBe(true);
  });

  it('distinguishes a reused PR from a newly opened PR with the same URL', async () => {
    const { printedFor } = setup();
    const outcome = { kind: 'pullRequest', url: faker.internet.url(), reused: true } as const;

    const description = await printedFor(outcome);

    expect(description).toContain(outcome.url);
    expect(description).not.toBe(await printedFor({ ...outcome, reused: false }));
  });

  it('describes a draft PR with its URL and its findings comment URL', async () => {
    const { printedFor } = setup();
    const outcome = {
      kind: 'draftPullRequest',
      url: faker.internet.url(),
      reused: faker.datatype.boolean(),
      findingsUrl: faker.internet.url(),
    } as const;

    const description = await printedFor(outcome);

    expect(description).toContain(outcome.url);
    expect(description).toContain(outcome.findingsUrl);
    expect(description).not.toBe(await printedFor({ ...outcome, reused: !outcome.reused }));
    expect(description).not.toBe(
      await printedFor({ kind: 'pullRequest', url: outcome.url, reused: outcome.reused }),
    );
  });

  it.each(['done', 'stuck', 'blocked', 'halted'] as const)(
    'describes a %s comment with its status and URL',
    async (status) => {
      const { printedFor } = setup();
      const outcome = { kind: 'commented', outcome: status, url: faker.internet.url() } as const;

      const description = await printedFor(outcome);

      expect(description).toContain(outcome.outcome);
      expect(description).toContain(outcome.url);
    },
  );

  it('describes a refusal with every refused path and its comment URL', async () => {
    const { printedFor } = setup();
    const paths = faker.helpers.uniqueArray(
      () => `.github/workflows/${faker.string.alpha(8)}.yml`,
      2,
    );
    const outcome = { kind: 'refused', paths, url: faker.internet.url() } as const;

    const description = await printedFor(outcome);

    for (const path of paths) expect(description).toContain(path);
    expect(description).toContain(outcome.url);
  });

  it('asks for the parsed issue with the config file, preset and log format it was given', async () => {
    const { run, implementIssue, output } = setup();
    const issueNumber = faker.number.int({ min: 1, max: 10_000 });
    const config = `${faker.word.noun()}.json`;
    const preset = presetName();

    const logFormat = faker.helpers.arrayElement(['pretty', 'json'] as const);

    await run([
      '--issue',
      String(issueNumber),
      '--config',
      config,
      '--preset',
      preset,
      '--log-format',
      logFormat,
    ]);

    expect(implementIssue).toHaveBeenCalledWith({
      issueNumber,
      configPath: config,
      preset: { kind: 'named', name: preset },
      logFormat,
    });
    expect(output.setExitCode).not.toHaveBeenCalled();
  });

  it('asks for the run named by --id, and for no run without it', async () => {
    const { run, implementIssue } = setup();
    const id = runId();

    await run(['--issue', '1', '--id', id]);
    await run(['--issue', '1']);

    expect(implementIssue.mock.calls.map(([input]) => input.runId)).toEqual([id, undefined]);
  });

  it.each([
    ['issue', ['--issue', '0']],
    ['issue', ['--issue', '-1']],
    ['issue', ['--issue', 'text']],
    ['issue', ['--issue', '1.5']],
    ['run id', ['--issue', '1', '--id', 'Not_An-Id']],
  ])('refuses an invalid %s %j without asking to implement it', async (_, args) => {
    const { run, implementIssue, output } = setup();

    await run(args);

    expect(implementIssue).not.toHaveBeenCalled();
    expect(output.setExitCode).toHaveBeenCalledWith(1);
  });

  it("prints the operation's failure and exits with 1", async () => {
    const failure = new GithubRefused({ message: faker.lorem.sentence() });
    const { run, output } = setup({ published: Result.err(failure) });

    await run(['--issue', '1']);

    expect(output.printError).toHaveBeenCalledWith(failure.message);
    expect(output.setExitCode).toHaveBeenCalledWith(1);
  });

  function setup({
    published = Result.ok({ kind: 'pullRequest', url: faker.internet.url(), reused: false }),
  }: { published?: Awaited<ReturnType<JigOperations['implementIssue']>> } = {}) {
    const implementIssue = vi.fn<JigOperations['implementIssue']>(async () => published);
    const io = mock<CommandIo>({ defaultLogFormat: 'json' });
    const output = mock<FailureOutput>();
    const program = new Command();
    registerGithubCommands(program, implementIssue, io, output);
    const run = (args: string[]) =>
      program.parseAsync(['github', 'implement', ...args], { from: 'user' });
    return {
      implementIssue,
      output,
      run,
      printedFor: async (outcome: IssueOutcome) => {
        implementIssue.mockResolvedValueOnce(Result.ok(outcome));
        await run(['--issue', '1']);
        return io.print.mock.calls.at(-1)?.[0] ?? '';
      },
    };
  }
});
