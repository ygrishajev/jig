import { faker } from '@faker-js/faker';
import { panic } from 'better-result';
import { execFileSync } from 'node:child_process';
import { simpleGit } from 'simple-git';
import { describe, expect, it } from 'vitest';

import { runId } from '../../../tests/support/builders.js';
import { createRemote } from '../../../tests/support/temp-repo.js';
import { unwrap } from '../../../tests/support/unwrap.js';
import {
  emptyOrchestration,
  type Orchestration,
  OWNERSHIP_LEASE_MS,
  withPullRequest,
} from '../../domain/orchestration.js';
import type { RunId } from '../../domain/run-id.js';
import type { HeldPublication } from '../../ports/publication-receipts.js';
import { GitOrchestrationStore } from './orchestration-ref.js';
import { RemoteRef } from './remote-ref.js';

describe('GitOrchestrationStore', () => {
  it('starts empty and skips a push for unchanged state', async () => {
    const { dir, store } = await setup();
    expect(unwrap(await store.read())).toEqual(emptyOrchestration());
    unwrap(await store.update((state) => state));
    expect(await simpleGit(dir).listRemote(['origin', 'refs/jig/_orchestration'])).toBe('');
  });

  it('retains concurrent updates from another clone and coexists with run refs', async () => {
    const { dir, cloneOf, store } = await setup();
    const second = new GitOrchestrationStore(await cloneOf());
    const id = runId();
    const refs = new RemoteRef(dir);
    const runRef = `refs/jig/${id}`;
    const commit = unwrap(
      await refs.commitFile(runRef, 'run.json', faker.lorem.paragraph(), faker.git.commitMessage()),
    );
    unwrap(await refs.pushLeased([{ ref: runRef, source: commit }]));
    const runs = [runId(), runId()];
    const results = await Promise.all([
      store.update(publishing(runs[0])),
      second.update(publishing(runs[1])),
    ]);
    results.forEach(unwrap);
    const state = unwrap(await store.read());
    expect(Object.keys(state.receipts).sort()).toEqual(runs.sort());
    expect(unwrap(await refs.list([runRef])).get(runRef)).toBe(commit);
    const before = await simpleGit(dir).listRemote(['origin', 'refs/jig/_orchestration']);
    unwrap(await store.update((state) => ({ ...state })));
    expect(await simpleGit(dir).listRemote(['origin', 'refs/jig/_orchestration'])).toBe(before);
  });

  it('names the orchestration ref when competing jobs exhaust the retry budget', async () => {
    const { dir, origin, store, commitState } = await setup();
    const commits: string[] = [];
    for (let attempt = 0; attempt < 5; attempt++)
      commits.push(await commitState(publishing(runId())(emptyOrchestration())));
    let attempts = 0;
    const result = await store.update((state) => {
      execFileSync(
        'git',
        ['push', '--force', origin, `${commits[attempts++]}:refs/jig/_orchestration`],
        { cwd: dir, stdio: 'pipe' },
      );
      return publishing(runId())(state);
    });
    expect(attempts).toBe(5);
    expect(result.isErr() && result.error._tag).toBe('OrchestrationStateInvalid');
    expect(result.isErr() && result.error.message).toContain('refs/jig/_orchestration');
    expect(result.isErr() && result.error.message).toContain('Competing jobs');
  });

  it('reads version 1 state as empty and replaces it on its next update, over a write that lands first', async () => {
    const { dir, origin, cloneOf, store, commitState } = await setup();
    const legacy = await commitState(versionOne());
    unwrap(await new RemoteRef(dir).pushLeased([{ ref: ORCHESTRATION_REF, source: legacy }]));
    const competing = await commitState(versionOne());
    const run = runId();
    let attempts = 0;

    expect(unwrap(await store.read())).toEqual(emptyOrchestration());
    const updated = unwrap(
      await store.update((state) => {
        if (attempts++ === 0)
          execFileSync('git', ['push', '--force', origin, `${competing}:${ORCHESTRATION_REF}`], {
            cwd: dir,
            stdio: 'pipe',
          });
        return publishing(run)(state);
      }),
    );

    expect(attempts).toBe(2);
    expect(Object.keys(updated.receipts)).toEqual([run]);
    const other = new GitOrchestrationStore(await cloneOf());
    expect(unwrap(await other.read())).toEqual(updated);
    const [replacement] = (await simpleGit(dir).listRemote(['origin', ORCHESTRATION_REF])).split(
      '\t',
    );
    expect(await simpleGit(dir).revparse([`${replacement}^`])).toBe(competing);
  });

  it('writes version 2 over version 1 state even when the update leaves it unchanged', async () => {
    const { dir, store, commitState } = await setup();
    const legacy = await commitState(versionOne());
    unwrap(await new RemoteRef(dir).pushLeased([{ ref: ORCHESTRATION_REF, source: legacy }]));

    unwrap(await store.update((state) => state));

    const [replacement] = (await simpleGit(dir).listRemote(['origin', ORCHESTRATION_REF])).split(
      '\t',
    );
    expect(await simpleGit(dir).revparse([`${replacement}^`])).toBe(legacy);
    const saved = await simpleGit(dir).show([`${replacement}:orchestration.json`]);
    expect(JSON.parse(saved)).toEqual(emptyOrchestration());
  });

  it('refuses corrupt remote state', async () => {
    const { dir, store } = await setup();
    const refs = new RemoteRef(dir);
    const commit = unwrap(
      await refs.commitFile(
        'refs/jig/_orchestration',
        'orchestration.json',
        '{}',
        faker.git.commitMessage(),
      ),
    );
    unwrap(await refs.pushLeased([{ ref: 'refs/jig/_orchestration', source: commit }]));
    const result = await store.read();
    expect(result.isErr() && result.error._tag).toBe('OrchestrationStateInvalid');
  });

  it('grants a free lease and refuses another job while it is unexpired', async () => {
    const { cloneOf } = await setup();
    const now = faker.number.int({ min: 1, max: 1_000_000 });
    const first = new GitOrchestrationStore(await cloneOf(), () => now);
    const second = new GitOrchestrationStore(await cloneOf(), () => now + OWNERSHIP_LEASE_MS - 1);
    const id = runId();

    const held = unwrap(await first.claim(id));

    expect(held?.runId).toBe(id);
    expect(unwrap(await second.claim(id))).toBeUndefined();
    expect(unwrap(await second.read()).owners[id]?.token).toBe(held?.token);
  });

  it('hands an expired lease to the next job, whose renewal the first job then loses', async () => {
    const { cloneOf } = await setup();
    const now = faker.number.int({ min: 1, max: 1_000_000 });
    const crashed = new GitOrchestrationStore(await cloneOf(), () => now);
    const later = new GitOrchestrationStore(await cloneOf(), () => now + OWNERSHIP_LEASE_MS);
    const id = runId();
    const abandoned = unwrap(await crashed.claim(id));

    const taken = unwrap(await later.claim(id));

    expect(taken?.token).not.toBe(abandoned?.token);
    expect(unwrap(await crashed.renew(aHeld(abandoned)))).toBe(false);
    expect(unwrap(await later.renew(aHeld(taken)))).toBe(true);
  });

  it('extends a renewed lease from the time of renewal', async () => {
    const { cloneOf } = await setup();
    const clock = { now: faker.number.int({ min: 1, max: 1_000_000 }) };
    const store = new GitOrchestrationStore(await cloneOf(), () => clock.now);
    const id = runId();
    const held = aHeld(unwrap(await store.claim(id)));
    clock.now += faker.number.int({ min: 1, max: OWNERSHIP_LEASE_MS });

    unwrap(await store.renew(held));

    expect(unwrap(await store.read()).owners[id]).toEqual({
      token: held.token,
      expiresAt: clock.now + OWNERSHIP_LEASE_MS,
    });
  });

  it("releases only its own lease and leaves another job's in place", async () => {
    const { store, cloneOf } = await setup();
    const other = new GitOrchestrationStore(await cloneOf());
    const [mine, theirs] = [runId(), runId()];
    const held = aHeld(unwrap(await store.claim(mine)));
    const otherHeld = aHeld(unwrap(await other.claim(theirs)));

    unwrap(await store.release(held));
    unwrap(await store.release({ runId: theirs, token: held.token }));

    expect(unwrap(await store.read()).owners).toEqual({
      [theirs]: expect.objectContaining({ token: otherHeld.token }),
    });
  });

  async function setup() {
    const { cloneOf, origin } = await createRemote();
    const dir = await cloneOf();
    const refs = new RemoteRef(dir);
    return {
      dir,
      origin,
      cloneOf,
      store: new GitOrchestrationStore(dir),
      commitState: async (state: object) =>
        unwrap(
          await refs.commitFile(
            ORCHESTRATION_REF,
            'orchestration.json',
            JSON.stringify(state),
            faker.git.commitMessage(),
          ),
        ),
    };
  }
});

const ORCHESTRATION_REF = 'refs/jig/_orchestration';

function publishing(run: RunId) {
  return (state: Orchestration) =>
    withPullRequest(state, run, {
      number: faker.number.int({ min: 1 }),
      url: faker.internet.url(),
    });
}

function versionOne() {
  return {
    version: 1,
    requests: { [faker.string.uuid()]: { runId: runId(), text: faker.lorem.paragraph() } },
    receipts: { [faker.string.uuid()]: { number: 1, url: faker.internet.url() } },
  };
}

function aHeld(held: HeldPublication | undefined): HeldPublication {
  if (!held) panic('Expected the claim to grant the lease');
  return held;
}
