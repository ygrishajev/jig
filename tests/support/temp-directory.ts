import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { onTestFinished } from 'vitest';

/**
 * A fresh empty directory, removed once the test that asked for it finishes. Cleanup is
 * registered before creation settles, so a test that ends while `mkdtemp` is still pending
 * still removes the directory once it appears.
 */
export async function tempDirectory(prefix = 'jig-test-') {
  const creation = mkdtemp(path.join(tmpdir(), prefix));
  onTestFinished(() =>
    creation.then(
      (directory) => rm(directory, { recursive: true, force: true }),
      () => undefined,
    ),
  );
  return creation;
}
