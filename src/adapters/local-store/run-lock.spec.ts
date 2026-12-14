import { faker } from '@faker-js/faker';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { runId } from '../../../tests/support/builders.js';
import { tempDirectory } from '../../../tests/support/temp-directory.js';
import { unwrap } from '../../../tests/support/unwrap.js';
import { LocalStateUnwritable } from '../../ports/local-state.js';
import { RunInProgress, RunLockLost } from '../../ports/run-state-failures.js';
import { lockRun } from './run-lock.js';
import { runDirectory } from './run-paths.js';

describe('lockRun', () => {
  it.each([
    { link: '.jig', linksTo: 'directory' },
    { link: '.jig/.gitignore', linksTo: 'file' },
    { link: '.jig/{id}', linksTo: 'directory' },
    { link: '.jig/{id}/run.lock', linksTo: 'file' },
    { link: '.jig/{id}/state', linksTo: 'directory' },
    { link: '.jig/{id}/state/design.md', linksTo: 'file' },
    { link: '.jig/{id}/state/run.json', linksTo: 'file' },
  ] as const)('refuses a run when $link is a symbolic link', async ({ link, linksTo }) => {
    const { repoRoot, id, plantLink } = await setup();
    const { linkPath, outside, untouched } = await plantLink(link, linksTo);

    const refusal = await lockRun(repoRoot, id);

    expect(refusal.isErr() && refusal.error).toBeInstanceOf(LocalStateUnwritable);
    expect(refusal.isErr() && refusal.error).toMatchObject({ path: linkPath });
    await untouched();
    expect(existsSync(outside)).toBe(true);
  });

  it('refuses a second process on the same run', async () => {
    const { repoRoot, id, lock } = await setup();
    const held = await lock();

    const second = await lockRun(repoRoot, id);

    expect(second.isErr() && second.error).toBeInstanceOf(RunInProgress);
    expect(held.checkHeld().isOk()).toBe(true);
  });

  it('lets the next writer in once the first releases the run', async () => {
    const { lock } = await setup();
    const first = await lock();
    expect((await first.release()).isOk()).toBe(true);

    const next = await lock();

    expect(next.checkHeld().isOk()).toBe(true);
  });

  it('locks each run on its own', async () => {
    const { repoRoot, lock } = await setup();
    const held = await lock();

    const other = unwrap(await lockRun(repoRoot, runId()));
    onTestFinished(async () => {
      unwrap(await other.release());
    });

    expect(other.checkHeld().isOk()).toBe(true);
    expect(held.checkHeld().isOk()).toBe(true);
  });

  it('reports the run lost for good once its lock is gone, and still releases it', async () => {
    const { repoRoot, id, lock } = await setup();
    const held = await lock({ staleAfterMs: 2_000 });

    await rm(path.join(runDirectory(repoRoot, id), 'run.lock'), { recursive: true });

    await vi.waitFor(() => expect(held.checkHeld().isErr()).toBe(true), {
      timeout: 8_000,
      interval: 50,
    });
    const lost = held.checkHeld();
    expect(lost.isErr() && lost.error).toBeInstanceOf(RunLockLost);
    expect(lost.isErr() && lost.error.message).toContain(id);
    expect((await held.release()).isOk()).toBe(true);
    expect(held.checkHeld().isErr()).toBe(true);
  }, 10_000);

  async function setup() {
    const repoRoot = await tempDirectory('jig-lock-');
    const id = runId();
    const plantLink = async (link: string, linksTo: 'directory' | 'file') => {
      const linkPath = path.join(repoRoot, link.replace('{id}', id));
      const outsideDirectory = await tempDirectory('jig-outside-');
      const contents = faker.lorem.sentence();
      const outside = path.join(outsideDirectory, faker.string.uuid());
      await writeFile(outside, contents);
      await mkdir(path.dirname(linkPath), { recursive: true });
      await symlink(linksTo === 'directory' ? outsideDirectory : outside, linkPath);
      const untouched = async () => {
        expect(await readFile(outside, 'utf-8')).toBe(contents);
        expect(await readdir(outsideDirectory)).toEqual([path.basename(outside)]);
      };
      return { linkPath, outside, untouched };
    };
    const lock = async (timing?: { staleAfterMs: number }) => {
      const held = unwrap(await lockRun(repoRoot, id, timing));
      onTestFinished(async () => {
        unwrap(await held.release());
      });
      return held;
    };
    return { repoRoot, id, plantLink, lock };
  }
});
