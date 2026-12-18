import { Result } from 'better-result';
import { randomUUID } from 'node:crypto';
import { lstatSync, readdirSync, type Stats } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import writeFileAtomic from 'write-file-atomic';

import { type OutputFileName, outputFileNameSchema } from '../../domain/diagnostics.js';
import type { RunId } from '../../domain/run-id.js';
import { messageOf } from '../../failures/messages.js';
import { FailedOutputNotSaved, type FailedOutputs } from '../../ports/failed-outputs.js';
import type { WarningLog } from '../../ports/observability.js';
import type { RunOutputFile } from '../../ports/run-records.js';
import { jigDirectory, makeRunDirectory, outputDirectory, runDirectory } from './run-paths.js';

/**
 * The whole output of a run's failed commands, one file each in `.jig/<id>/output/`. Every file
 * gets a new name and is written atomically, so a file a run recorded never changes and an
 * interrupted write leaves no half file under a recorded name.
 */
export class FailedOutputFiles {
  constructor(private readonly repoRoot: string) {}

  /** The run's files for its steps; a file it cannot save is reported to `log`. */
  forRun(runId: RunId, log: WarningLog): FailedOutputs {
    return {
      save: (label, output) => this.save(runId, label, output, log),
      locate: (name) => this.locate(runId, name),
    };
  }

  private async save(
    runId: RunId,
    label: string,
    output: string,
    log: WarningLog,
  ): Promise<Result<OutputFileName, FailedOutputNotSaved>> {
    const saved = await this.write(runId, label, output);
    if (saved.isErr()) log.warn({ err: saved.error }, 'the failed output was not saved');
    return saved;
  }

  private async write(
    runId: RunId,
    label: string,
    output: string,
  ): Promise<Result<OutputFileName, FailedOutputNotSaved>> {
    const name = outputFileNameSchema.safeParse(`${label}-${randomUUID()}.log`);
    if (!name.success) {
      return Result.err(
        new FailedOutputNotSaved({ message: `"${label}" cannot name an output file.` }),
      );
    }
    const directory = outputDirectory(this.repoRoot, runId);
    const unsaved = (reason: string): FailedOutputNotSaved =>
      new FailedOutputNotSaved({
        message: `Cannot save the failed output in ${directory}: ${reason}`,
      });
    const link = this.linkIn(runId);
    if (link) return Result.err(unsaved(`${link} is a symbolic link`));
    return Result.tryPromise({
      try: async () => {
        await makeRunDirectory(this.repoRoot, runId);
        await mkdir(directory, { recursive: true });
        await writeFileAtomic(path.join(directory, name.data), output, { mode: OUTPUT_FILE_MODE });
        return name.data;
      },
      catch: (cause) => unsaved(messageOf(cause)),
    });
  }

  /** A symbolic link on the way to the run's files, `.jig` included, which nothing may follow. */
  private linkIn(runId: RunId): string | undefined {
    const directories = [
      jigDirectory(this.repoRoot),
      runDirectory(this.repoRoot, runId),
      outputDirectory(this.repoRoot, runId),
    ];
    return directories.find((directory) => statOf(directory)?.isSymbolicLink());
  }

  /** The files this machine holds for the run, oldest first; none when they cannot be read. */
  list(runId: RunId): RunOutputFile[] {
    const directory = outputDirectory(this.repoRoot, runId);
    if (!this.isPlainDirectory(runId)) return [];
    const entries = Result.try(() => readdirSync(directory));
    if (entries.isErr()) return [];
    return entries.value
      .flatMap((entry) => {
        const name = outputFileNameSchema.safeParse(entry);
        const file = path.join(directory, entry);
        const stat = statOf(file);
        return name.success && stat?.isFile() ? [{ name: name.data, path: file, stat }] : [];
      })
      .sort((first, second) => first.stat.mtimeMs - second.stat.mtimeMs)
      .map(({ name, path: file }) => ({ name, path: file }));
  }

  /** A linked directory could lead the run's files anywhere on this machine, so it holds none. */
  private isPlainDirectory(runId: RunId): boolean {
    const directory = outputDirectory(this.repoRoot, runId);
    return !this.linkIn(runId) && (statOf(directory)?.isDirectory() ?? false);
  }

  /** The saved file, when this machine holds it as a regular file. */
  locate(runId: RunId, name: OutputFileName): string | undefined {
    const file = path.join(outputDirectory(this.repoRoot, runId), name);
    return this.isPlainDirectory(runId) && statOf(file)?.isFile() ? file : undefined;
  }
}

/** Readable by the sandbox's user, which a staged copy keeps the permissions of. */
const OUTPUT_FILE_MODE = 0o644;

/** What `lstat` reports, or undefined for a path that is missing or cannot be read. */
function statOf(file: string): Stats | undefined {
  const stat = Result.try(() => lstatSync(file, { throwIfNoEntry: false }));
  return stat.isOk() ? stat.value : undefined;
}
