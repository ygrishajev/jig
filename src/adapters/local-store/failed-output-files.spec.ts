import { faker } from '@faker-js/faker';
import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { runId, sliceId } from '../../../tests/support/builders.js';
import { tempDirectory } from '../../../tests/support/temp-directory.js';
import { unwrap } from '../../../tests/support/unwrap.js';
import type { WarningLog } from '../../ports/observability.js';
import { FailedOutputFiles } from './failed-output-files.js';
import { outputDirectory, runDirectory } from './run-paths.js';

describe('FailedOutputFiles', () => {
  it('saves each output whole in a new file of its own, even under the same label', async () => {
    const { outputs, id } = await setup();
    const label = sliceId();
    const [first, second] = [faker.lorem.paragraphs(30), faker.lorem.paragraphs(30)];

    const firstName = unwrap(await outputs.forRun(id, mock<WarningLog>()).save(label, first));
    const secondName = unwrap(await outputs.forRun(id, mock<WarningLog>()).save(label, second));

    expect(firstName).not.toBe(secondName);
    expect(await readFile(outputs.locate(id, firstName) ?? '', 'utf8')).toBe(first);
    expect(await readFile(outputs.locate(id, secondName) ?? '', 'utf8')).toBe(second);
    expect(
      outputs
        .list(id)
        .map(({ name }) => name)
        .sort(),
    ).toEqual([firstName, secondName].sort());
  });

  it('keeps the files out of the operator repository', async () => {
    const { outputs, id, repoRoot } = await setup();

    unwrap(await outputs.forRun(id, mock<WarningLog>()).save(sliceId(), faker.lorem.sentence()));

    expect(await readFile(path.join(repoRoot, '.jig', '.gitignore'), 'utf8')).toBe('*\n');
  });

  it('finds no file the machine does not hold', async () => {
    const { outputs, id } = await setup();
    const name = `${sliceId()}-${faker.string.uuid()}.log`;

    expect(outputs.locate(id, name)).toBeUndefined();
    expect(outputs.list(id)).toEqual([]);
  });

  it('lists only the files it could have saved, never another entry in the directory', async () => {
    const { outputs, id, repoRoot } = await setup();
    const name = unwrap(
      await outputs.forRun(id, mock<WarningLog>()).save(sliceId(), faker.lorem.sentence()),
    );
    const directory = outputDirectory(repoRoot, id);
    await writeFile(path.join(directory, 'notes.txt'), faker.lorem.sentence());
    await symlink(path.join(directory, name), path.join(directory, `${sliceId()}.log`));

    expect(outputs.list(id)).toEqual([{ name, path: path.join(directory, name) }]);
  });

  it('refuses a label that cannot name a file in its directory, and reports it', async () => {
    const { outputs, id } = await setup();
    const log = mock<WarningLog>();

    const saved = await outputs.forRun(id, log).save('../escape', faker.lorem.sentence());

    expect(saved.isErr() && saved.error._tag).toBe('FailedOutputNotSaved');
    expect(log.warn).toHaveBeenCalledOnce();
    expect(outputs.list(id)).toEqual([]);
  });

  it('refuses to save through, or read from, an output directory that is a symbolic link', async () => {
    const { outputs, id, repoRoot } = await setup();
    const elsewhere = await tempDirectory();
    await mkdir(runDirectory(repoRoot, id), { recursive: true });
    await symlink(elsewhere, outputDirectory(repoRoot, id));

    const saved = await outputs
      .forRun(id, mock<WarningLog>())
      .save(sliceId(), faker.lorem.sentence());

    expect(saved.isErr() && saved.error._tag).toBe('FailedOutputNotSaved');
    expect(outputs.list(id)).toEqual([]);
  });

  it('refuses to save through, or read from, a .jig directory that is a symbolic link', async () => {
    const { outputs, id, repoRoot } = await setup();
    const elsewhere = await tempDirectory();
    const name = `${sliceId()}-${faker.string.uuid()}.log`;
    await symlink(elsewhere, path.join(repoRoot, '.jig'));
    const outside = outputDirectory(repoRoot, id);
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(outside, name), faker.lorem.sentence());

    const saved = await outputs
      .forRun(id, mock<WarningLog>())
      .save(sliceId(), faker.lorem.sentence());

    expect(saved.isErr() && saved.error._tag).toBe('FailedOutputNotSaved');
    expect(await readdir(outside)).toEqual([name]);
    expect(outputs.locate(id, name)).toBeUndefined();
    expect(outputs.list(id)).toEqual([]);
  });

  async function setup() {
    const repoRoot = await tempDirectory('jig-outputs-');
    return { outputs: new FailedOutputFiles(repoRoot), id: runId(), repoRoot };
  }
});
