import { faker } from '@faker-js/faker';
import { Result } from 'better-result';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import {
  aFirstDesignReview,
  aRevisionAwaitingReReview,
  aRunState,
  aSlice,
} from '../../../tests/support/builders.js';
import { InMemoryRunStore } from '../../../tests/support/fakes.js';
import { tempDirectory } from '../../../tests/support/temp-directory.js';
import { unwrap } from '../../../tests/support/unwrap.js';
import type { RunId } from '../../domain/run-id.js';
import { type RunState } from '../../domain/run-state.js';
import { RemoteUnavailable } from '../../ports/git-failures.js';
import type { Clock } from '../../ports/observability.js';
import type { RunCode } from '../../ports/run-code.js';
import { RunCodeUnavailable } from '../../ports/run-state-failures.js';
import type { RunStore, RunStoreFailure } from '../../ports/run-store.js';
import { LocalRunStore } from '../local-store/local-run-store.js';
import { CompositeRunStore } from './composite-run-store.js';

describe('CompositeRunStore', () => {
  it('loads the copy with the highest revision, whichever store holds it', async () => {
    const stale = aRunState({ phase: 'planning', revision: 3 });
    const fresher = aRunState({ runId: stale.runId, phase: 'slices', revision: 7 });
    const { store } = await setup({ copies: [stale, fresher] });

    expect((await store.load(stale.runId)).unwrap()).toEqual(fresher);
  });

  it('keeps the freshest copy when a staler one comes after it', async () => {
    const fresher = aRunState({ phase: 'slices', revision: 7 });
    const stale = aRunState({ runId: fresher.runId, phase: 'planning', revision: 3 });
    const { store } = await setup({ copies: [fresher, stale] });

    expect((await store.load(fresher.runId)).unwrap()).toEqual(fresher);
  });

  it('takes the copy listed first when two stores hold the same revision', async () => {
    const first = aRunState({ phase: 'slices', revision: 5 });
    const second = aRunState({ runId: first.runId, phase: 'planning', revision: 5 });
    const { store } = await setup({ copies: [first, second] });

    expect((await store.load(first.runId)).unwrap()).toEqual(first);
  });

  it('lets every store see the run before anything is saved', async () => {
    const state = aRunState();
    const { store, stores } = await setup({ copies: [state, undefined] });

    await store.load(state.runId);

    for (const each of stores) expect(each.load).toHaveBeenCalledWith(state.runId);
  });

  it('saves the next revision to every store, past the freshest one it loaded', async () => {
    const stale = aRunState({ revision: 2 });
    const fresher = aRunState({ runId: stale.runId, revision: 9 });
    const { store, stores } = await setup({ copies: [stale, fresher] });
    await store.load(stale.runId);

    await store.save(aRunState({ ...stale, phase: 'done' }));
    await store.save(aRunState({ ...stale, phase: 'stuck' }));

    for (const each of stores) {
      expect((await each.load(stale.runId)).unwrap()).toMatchObject({
        phase: 'stuck',
        revision: fresher.revision + 2,
      });
    }
  });

  it('starts a run it never loaded from the revision it was given', async () => {
    const state = aRunState({ revision: faker.number.int({ min: 0, max: 50 }) });
    const { store, stores, jigVersion } = await setup({ copies: [undefined] });

    await store.save(state);

    expect((await stores[0].load(state.runId)).unwrap()).toEqual({
      ...state,
      revision: state.revision + 1,
      jigVersion,
      savedAt: expect.any(String),
    });
  });

  it('stamps every copy of one save with the same jig version and save time', async () => {
    const state = aRunState();
    const { store, stores, jigVersion, clock } = await setup({ copies: [undefined, undefined] });

    await store.save(state);

    const copies = await Promise.all(
      stores.map(async (each) => unwrap(await each.load(state.runId))),
    );
    const savedAt = new Date(clock.readings[0]).toISOString();
    expect(clock.readings).toHaveLength(1);
    for (const copy of copies) expect(copy).toMatchObject({ jigVersion, savedAt });
  });

  it('stamps each save with its own time and the next revision', async () => {
    const state = aRunState();
    const { store, stores, clock } = await setup({ copies: [undefined] });

    await store.save(state);
    const first = unwrap(await stores[0].load(state.runId));
    await store.save(state);
    const second = unwrap(await stores[0].load(state.runId));

    expect(second?.revision).toBe(state.revision + 2);
    expect(second?.savedAt).toBe(new Date(clock.readings[1]).toISOString());
    expect(second?.savedAt).not.toBe(first?.savedAt);
  });

  it('spends the revision of a save one store refused, so the retry never reuses it', async () => {
    const state = aRunState();
    const failure = new RemoteUnavailable({ message: faker.lorem.sentence() });
    const { store, stores } = await setup({ copies: [undefined, undefined] });
    stores[1].save.mockResolvedValueOnce(Result.err(failure));

    const refused = await store.save(state);
    await store.save(state);

    expect(refused.isErr() && refused.error).toBe(failure);
    expect(unwrap(await stores[0].load(state.runId))?.revision).toBe(state.revision + 2);
    expect(unwrap(await stores[1].load(state.runId))?.revision).toBe(state.revision + 2);
  });

  it('peeks at the freshest copy through every store without loading any of them', async () => {
    const stale = aRunState({ revision: 3 });
    const fresher = aRunState({ runId: stale.runId, revision: 7 });
    const { store, stores } = await setup({ copies: [stale, fresher] });

    expect((await store.peek(stale.runId)).unwrap()).toEqual(fresher);
    for (const each of stores) expect(each.load).not.toHaveBeenCalled();
  });

  it('loads the design review evidence of the freshest copy from stores that serialize it', async () => {
    const stale = aRunState({
      phase: 'revisingDesign',
      designReview: aFirstDesignReview(),
      revision: 4,
    });
    const fresher = aRunState({
      ...stale,
      phase: 'reviewingDesign',
      designReview: aRevisionAwaitingReReview(),
      revision: 5,
    });
    const { store } = await setup({ copies: [stale, fresher], serialized: true });

    expect((await store.load(stale.runId)).unwrap()).toEqual(fresher);
  });

  it('records the run branch commit with each save of a run that defers its code', async () => {
    const state = aRunState({ codePublication: 'deferred', codeRevision: faker.git.commitSha() });
    const checkpoint = faker.git.commitSha();
    const { store, stores } = await setup({ copies: [undefined, undefined], checkpoint });

    unwrap(await store.save(state));

    for (const each of stores)
      expect(unwrap(await each.load(state.runId))?.codeRevision).toBe(checkpoint);
  });

  it('keeps the recorded checkpoint while the run branch has no commit here', async () => {
    const state = aRunState({ codePublication: 'deferred', codeRevision: faker.git.commitSha() });
    const { store, stores } = await setup({ copies: [undefined] });

    unwrap(await store.save(state));

    expect(unwrap(await stores[0].load(state.runId))?.codeRevision).toBe(state.codeRevision);
  });

  it('neither records nor restores code for a run that publishes it with its state', async () => {
    const state = aRunState({ codeRevision: faker.git.commitSha() });
    const { store, stores, code } = await setup({ copies: [state] });

    unwrap(await store.load(state.runId));
    unwrap(await store.save(state));

    expect(unwrap(await stores[0].load(state.runId))?.codeRevision).toBe(state.codeRevision);
    expect(code.checkpoint).not.toHaveBeenCalled();
    expect(code.restore).not.toHaveBeenCalled();
  });

  it('restores the code checkpoint of the copy it loads', async () => {
    const stale = aRunState({
      codePublication: 'deferred',
      codeRevision: faker.git.commitSha(),
      revision: 2,
    });
    const fresher = { ...stale, codeRevision: faker.git.commitSha(), revision: 3 };
    const { store, code } = await setup({ copies: [stale, fresher] });

    expect(unwrap(await store.load(stale.runId))).toEqual(fresher);
    expect(code.restore).toHaveBeenCalledWith(stale.runId, fresher.codeRevision);
  });

  it('returns the failure to restore code instead of the run', async () => {
    const state = aRunState({ codePublication: 'deferred', codeRevision: faker.git.commitSha() });
    const failure = new RunCodeUnavailable({ message: faker.lorem.sentence() });
    const { store } = await setup({ copies: [state], restored: Result.err(failure) });

    const loaded = await store.load(state.runId);

    expect(loaded.isErr() && loaded.error).toBe(failure);
  });

  it('refuses copies of one revision that record different code checkpoints', async () => {
    const first = aRunState({ codePublication: 'deferred', codeRevision: faker.git.commitSha() });
    const second = { ...first, codeRevision: faker.git.commitSha() };
    const { store, code } = await setup({ copies: [first, second] });

    const loaded = await store.load(first.runId);

    expect(loaded.isErr() && loaded.error._tag).toBe('RunStateConflict');
    expect(code.restore).not.toHaveBeenCalled();
  });

  it.each([
    ['listed first', 0],
    ['listed second', 1],
  ])('refuses a tied copy without a checkpoint whether it is %s', async (_order, missingAt) => {
    const checkpointed = aRunState({
      codePublication: 'deferred',
      codeRevision: faker.git.commitSha(),
    });
    const { codeRevision: _dropped, ...missing } = checkpointed;
    const copies = missingAt === 0 ? [missing, checkpointed] : [checkpointed, missing];
    const { store, code } = await setup({ copies });

    const loaded = await store.load(checkpointed.runId);
    const peeked = await store.peek(checkpointed.runId);

    expect(loaded.isErr() && loaded.error._tag).toBe('RunStateConflict');
    expect(peeked.isErr() && peeked.error._tag).toBe('RunStateConflict');
    expect(code.restore).not.toHaveBeenCalled();
  });

  it.each([
    ['listed first', 0],
    ['listed second', 1],
  ])(
    'refuses a tied copy with another publication policy whether it is %s',
    async (_order, publishedAt) => {
      const deferred = aRunState({ codePublication: 'deferred' });
      const { codePublication: _dropped, ...published } = deferred;
      const copies = publishedAt === 0 ? [published, deferred] : [deferred, published];
      const { store } = await setup({ copies });

      const loaded = await store.load(deferred.runId);
      const peeked = await store.peek(deferred.runId);

      expect(loaded.isErr() && loaded.error._tag).toBe('RunStateConflict');
      expect(peeked.isErr() && peeked.error._tag).toBe('RunStateConflict');
    },
  );

  it('peeks at tied copies that record different checkpoints as a conflict', async () => {
    const first = aRunState({ codePublication: 'deferred', codeRevision: faker.git.commitSha() });
    const second = { ...first, codeRevision: faker.git.commitSha() };
    const { store } = await setup({ copies: [second, first] });

    const peeked = await store.peek(first.runId);

    expect(peeked.isErr() && peeked.error._tag).toBe('RunStateConflict');
  });

  it('accepts a stale copy that disagrees with the freshest one', async () => {
    const fresher = aRunState({
      codePublication: 'deferred',
      codeRevision: faker.git.commitSha(),
      revision: 4,
    });
    const { codeRevision: _dropped, ...stale } = { ...fresher, revision: 3 };
    const { store, code } = await setup({ copies: [stale, fresher] });

    expect(unwrap(await store.peek(fresher.runId))).toEqual(fresher);
    expect(unwrap(await store.load(fresher.runId))).toEqual(fresher);
    expect(code.restore).toHaveBeenCalledWith(fresher.runId, fresher.codeRevision);
  });

  it('recovers only untouched legacy state and keeps peek read-only', async () => {
    const state = aRunState({ codePublication: 'deferred', startingCommit: faker.git.commitSha() });
    const { store, code } = await setup({ copies: [state] });
    expect(unwrap(await store.peek(state.runId))).toEqual(state);
    expect(code.restore).not.toHaveBeenCalled();
    expect(unwrap(await store.load(state.runId))).toEqual({
      ...state,
      codeRevision: state.startingCommit,
    });
    expect(code.restore).toHaveBeenCalledWith(state.runId, state.startingCommit);
  });

  it.each([
    aRunState({ codePublication: 'deferred' }),
    aRunState({
      phase: 'planning',
      codePublication: 'deferred',
      startingCommit: faker.git.commitSha(),
    }),
    aRunState({
      codePublication: 'deferred',
      startingCommit: faker.git.commitSha(),
      slices: [aSlice()],
    }),
  ])('refuses saving or restoring state without a trustworthy checkpoint', async (state) => {
    const { store, code, stores } = await setup({ copies: [state] });
    const loaded = await store.load(state.runId);
    const saved = await store.save(state);
    expect(loaded.isErr() && loaded.error).toBeInstanceOf(RunCodeUnavailable);
    expect(saved.isErr() && saved.error).toBeInstanceOf(RunCodeUnavailable);
    expect(code.restore).not.toHaveBeenCalled();
    expect(stores[0].save).not.toHaveBeenCalled();
  });

  async function setup(input: {
    copies: (RunState | undefined)[];
    serialized?: boolean;
    checkpoint?: string;
    restored?: Result<void, RunStoreFailure>;
  }) {
    const stores = await Promise.all(
      input.copies.map(async (copy) => {
        const memory = input.serialized
          ? new LocalRunStore(await tempDirectory('jig-store-'))
          : new InMemoryRunStore();
        if (copy) await memory.save(copy);
        return mock<RunStore>({
          load: vi.fn((runId: RunId) => memory.load(runId)),
          peek: vi.fn((runId: RunId) => memory.peek(runId)),
          save: vi.fn((state: RunState) => memory.save(state)),
        });
      }),
    );
    const code = mock<RunCode>({
      checkpoint: vi.fn().mockResolvedValue(Result.ok(input.checkpoint)),
      restore: vi.fn().mockResolvedValue(input.restored ?? Result.ok()),
    });
    const jigVersion = faker.system.semver();
    const clock = new ReadingClock();
    return {
      store: new CompositeRunStore(stores, code, { jigVersion, clock }),
      stores,
      code,
      jigVersion,
      clock,
    };
  }
});

/** A clock that moves on with each reading and keeps them, so a spec can read back when it saved. */
class ReadingClock implements Clock {
  readonly readings: number[] = [];

  now() {
    const reading = faker.date.recent().getTime() + this.readings.length;
    this.readings.push(reading);
    return reading;
  }
}
