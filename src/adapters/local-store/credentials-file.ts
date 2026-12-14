import { Result } from 'better-result';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import writeFileAtomic from 'write-file-atomic';

import { JIG_DIR } from '../../config/scratch-directory.js';
import { messageOf } from '../../failures/messages.js';
import { LocalPreparationFailed, type LocalStateUnwritable } from '../../ports/local-state.js';
import { refuseSymlinks } from '../find-symlink.js';
import { CREDENTIALS_FILE, parseCredentials, withCredential } from './credentials-content.js';
import { onLocalState } from './local-state.js';
import { ignoreJigDirectory } from './run-paths.js';

export function readCredentialsFile(
  repoRoot: string,
): Result<Record<string, string>, LocalPreparationFailed> {
  const file = path.join(repoRoot, CREDENTIALS_FILE);
  const refused = refuseSymlinks([path.join(repoRoot, JIG_DIR), file]);
  if (refused.isErr()) return Result.err(refused.error);
  if (!existsSync(file)) return Result.ok({});
  return Result.try({
    try: () => readFileSync(file, 'utf-8'),
    catch: (cause) =>
      new LocalPreparationFailed({
        message: `Cannot read ${CREDENTIALS_FILE}: ${messageOf(cause)}`,
      }),
  }).andThen(parseCredentials);
}

/** Sets one credential, keeping the rest of the file, readable only by the operator. */
export async function saveCredential(
  repoRoot: string,
  name: string,
  value: string,
): Promise<Result<void, LocalPreparationFailed | LocalStateUnwritable>> {
  const directory = path.join(repoRoot, JIG_DIR);
  const file = path.join(repoRoot, CREDENTIALS_FILE);
  const gitignore = path.join(directory, '.gitignore');
  const refused = refuseSymlinks([directory, gitignore, file]);
  if (refused.isErr()) return Result.err(refused.error);
  const ignored = await onLocalState(file, async () => {
    await ignoreJigDirectory(repoRoot);
    return simpleGit({ baseDir: repoRoot }).checkIgnore(CREDENTIALS_FILE);
  });
  if (ignored.isErr()) return Result.err(ignored.error);
  if (ignored.value.length === 0) {
    return Result.err(
      new LocalPreparationFailed({
        message: `Not saving a credential to ${CREDENTIALS_FILE}: git tracks that file or does not ignore it.`,
      }),
    );
  }
  return onLocalState(file, async () => {
    const current = existsSync(file) ? await readFile(file, 'utf-8') : '';
    await writeFileAtomic(file, withCredential(current, name, value), { mode: 0o600 });
  });
}

export { CREDENTIALS_FILE };
