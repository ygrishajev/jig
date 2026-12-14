import { faker } from '@faker-js/faker';
import { Panic, panic, Result } from 'better-result';
import type { Logger } from 'pino';
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { runId } from '../../tests/support/builders.js';
import { InMemoryPublicationReceipts } from '../../tests/support/fake-publication.js';
import { unwrap } from '../../tests/support/unwrap.js';
import { claimPublication, publicationLease } from '../domain/orchestration.js';
import { GitCommandFailed } from '../ports/git-failures.js';
import { OrchestrationStateInvalid } from '../ports/publication-receipts.js';
import { withPublicationOwnership } from './publication-ownership.js';

describe('withPublicationOwnership', () => {
  it('refuses a second owner while the first publishes, and releases however the work ends', async () => {
    const { store, anotherJob, id, logger } = setup();
    const other = anotherJob();
    const value = faker.lorem.word();
    const failure = aWorkFailure();

    const outer = await withPublicationOwnership(store, id, logger, async () => {
      const inner = await withPublicationOwnership(other, id, logger, async () => Result.ok());
      expect(inner.isErr() && inner.error._tag).toBe('PublicationInProgress');
      return Result.ok(value);
    });
    const failed = await withPublicationOwnership(other, id, logger, async () =>
      Result.err(failure),
    );
    const after = await withPublicationOwnership(store, id, logger, async () => Result.ok(value));

    expect(unwrap(outer)).toBe(value);
    expect(failed.isErr() && failed.error).toBe(failure);
    expect(unwrap(after)).toBe(value);
    expect(unwrap(await store.read()).owners).toEqual({});
  });

  it('takes over a lease a crashed owner left once it expires', async () => {
    const { store, anotherJob, id, logger } = setup();
    const now = faker.number.int({ min: 1, max: 1_000_000 });
    const crashed = { token: faker.string.uuid(), expiresAt: now + 1 };
    unwrap(await store.update((state) => claimPublication(state, id, crashed, now)));
    const value = faker.lorem.word();

    const early = await withPublicationOwnership(
      anotherJob(() => now),
      id,
      logger,
      () => Promise.resolve(Result.ok(value)),
    );
    const late = await withPublicationOwnership(
      anotherJob(() => crashed.expiresAt),
      id,
      logger,
      () => Promise.resolve(Result.ok(value)),
    );

    expect(early.isErr() && early.error._tag).toBe('PublicationInProgress');
    expect(unwrap(late)).toBe(value);
  });

  it('stops a publisher whose lease another job took over before its next effect', async () => {
    const { anotherJob, id, logger } = setup();
    const clock = { now: faker.number.int({ min: 1, max: 1_000_000 }) };
    const slow = anotherJob(() => clock.now);
    const other = anotherJob(() => clock.now);
    const effects: string[] = [];

    const stopped = await withPublicationOwnership(slow, id, logger, async (whileOwned) => {
      clock.now += LEASE_PERIOD;
      const takeover = await withPublicationOwnership(other, id, logger, (otherOwned) =>
        otherOwned(async () => Result.ok(effects.push('other'))),
      );
      unwrap(takeover);
      return whileOwned(async () => Result.ok(effects.push('slow')));
    });

    expect(stopped.isErr() && stopped.error._tag).toBe('PublicationInProgress');
    expect(effects).toEqual(['other']);
  });

  it('keeps a renewed lease past its first expiry, so no other job can take over', async () => {
    const { anotherJob, id, logger } = setup();
    const clock = { now: faker.number.int({ min: 1, max: 1_000_000 }) };
    const slow = anotherJob(() => clock.now);
    const other = anotherJob(() => clock.now);
    const value = faker.lorem.word();

    const finished = await withPublicationOwnership(slow, id, logger, async (whileOwned) => {
      clock.now += LEASE_PERIOD - 1;
      unwrap(await whileOwned(async () => Result.ok()));
      clock.now += LEASE_PERIOD - 1;
      const refused = await withPublicationOwnership(other, id, logger, async () => Result.ok());
      expect(refused.isErr() && refused.error._tag).toBe('PublicationInProgress');
      return whileOwned(async () => Result.ok(value));
    });

    expect(unwrap(finished)).toBe(value);
  });

  it('returns a lease it could not claim without publishing', async () => {
    const { store, id, logger, corruptReceipts } = setup();
    corruptReceipts();
    const effects: string[] = [];

    const result = await withPublicationOwnership(store, id, logger, async () =>
      Result.ok(effects.push('published')),
    );

    expect(result.isErr() && result.error._tag).toBe('OrchestrationStateInvalid');
    expect(effects).toEqual([]);
  });

  it('returns a lease it could not renew without taking the next effect', async () => {
    const { store, id, logger, corruptReceipts } = setup();
    const effects: string[] = [];

    const result = await withPublicationOwnership(store, id, logger, (whileOwned) => {
      corruptReceipts();
      return whileOwned(async () => Result.ok(effects.push('published')));
    });

    expect(result.isErr() && result.error._tag).toBe('OrchestrationStateInvalid');
    expect(effects).toEqual([]);
  });

  it('returns the failed release when the work succeeded', async () => {
    const { store, id, logger, corruptReceipts } = setup();

    const result = await withPublicationOwnership(store, id, logger, async () => {
      corruptReceipts();
      return Result.ok(faker.lorem.word());
    });

    expect(result.isErr() && result.error._tag).toBe('OrchestrationStateInvalid');
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('keeps the work failure and logs the failed release that followed it', async () => {
    const { store, id, logger, corruptReceipts } = setup();
    const failure = aWorkFailure();

    const result = await withPublicationOwnership(store, id, logger, async () => {
      corruptReceipts();
      return Result.err(failure);
    });

    expect(result.isErr() && result.error).toBe(failure);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const [record] = logger.warn.mock.calls[0];
    expect((record as { err: { _tag: string } }).err._tag).toBe('OrchestrationStateInvalid');
  });

  it('releases ownership when the publisher panics and rethrows the panic', async () => {
    const { store, anotherJob, id, logger } = setup();
    const message = faker.lorem.sentence();
    const value = faker.lorem.word();

    const failed = withPublicationOwnership(store, id, logger, async () => panic(message));

    await expect(failed).rejects.toThrow(Panic);
    await expect(failed).rejects.toThrow(message);
    expect(
      unwrap(
        await withPublicationOwnership(anotherJob(), id, logger, async () => Result.ok(value)),
      ),
    ).toBe(value);
  });

  function setup() {
    const store = new InMemoryPublicationReceipts();
    return {
      store,
      anotherJob: (now?: () => number) => store.anotherJob(now),
      corruptReceipts: () =>
        store.failOnceSaving(
          () => true,
          new OrchestrationStateInvalid({ message: faker.lorem.sentence() }),
        ),
      id: runId(),
      logger: mock<Logger>(),
    };
  }
});

function aWorkFailure() {
  return new GitCommandFailed({
    message: faker.lorem.sentence(),
    command: faker.lorem.word(),
    output: faker.lorem.sentence(),
  });
}

/** How long a lease holds unrenewed, read off one granted at time zero. */
const LEASE_PERIOD = publicationLease(faker.string.uuid(), 0).expiresAt;
