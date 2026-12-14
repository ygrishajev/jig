import { Result, TaggedError } from 'better-result';
import { execa } from 'execa';
import { remark } from 'remark';
import { engine } from 'unified-engine';
import { VFile } from 'vfile';

import { withErrorHandling } from '../src/cli/with-error-handling.js';
import { messageOf } from '../src/failures/messages.js';

class DocsLintFailed extends TaggedError('DocsLintFailed')<{ message: string }> {}

const lintTrackedMarkdown = withErrorHandling(() =>
  Result.gen(async function* () {
    const paths = yield* Result.await(trackedMarkdownPaths());
    const exitCode = yield* Result.await(lintFiles(paths));
    if (exitCode !== 0) return Result.err(new DocsLintFailed({ message: 'lint:docs failed' }));
    return Result.ok();
  }),
);

function trackedMarkdownPaths(): Promise<Result<string[], DocsLintFailed>> {
  return Result.tryPromise({
    try: async () => (await execa('git', ['ls-files', '-z', '--', '*.md'])).stdout,
    catch: (cause) => new DocsLintFailed({ message: `git ls-files failed: ${messageOf(cause)}` }),
  }).then((listed) => listed.map((stdout) => stdout.split('\0').filter(Boolean)));
}

/**
 * The engine expands a string operand that looks like a glob, so `[draft].md` would match
 * nothing; a `VFile` operand is taken as the file it names. The options are remark-cli's.
 */
function lintFiles(paths: string[]): Promise<Result<number, DocsLintFailed>> {
  return Result.tryPromise({
    try: () =>
      new Promise<number>((resolve, reject) => {
        engine(
          {
            processor: remark(),
            files: paths.map((path) => new VFile({ path })),
            cwd: process.cwd(),
            packageField: 'remarkConfig',
            rcName: '.remarkrc',
            ignoreName: '.remarkignore',
            pluginPrefix: 'remark',
            frail: true,
            quiet: true,
            out: false,
            output: false,
          },
          (error, code) => (error ? reject(error) : resolve(code ?? 0)),
        );
      }),
    catch: (cause) => new DocsLintFailed({ message: `remark failed: ${messageOf(cause)}` }),
  });
}

await lintTrackedMarkdown();
