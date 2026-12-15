import { faker } from '@faker-js/faker';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { runId } from '../../tests/support/builders.js';
import {
  claimPublication,
  type CommentIdentity,
  commentMarker,
  commentReceipt,
  emptyOrchestration,
  findingsCommentReceipt,
  type FindingsIdentity,
  findingsMarker,
  type Orchestration,
  ownsPublication,
  type PublicationLease,
  publicationLease,
  pullRequestReceipt,
  refusalCommentReceipt,
  refusalMarker,
  refusalOf,
  releasePublication,
  renewPublication,
  savedOrchestrationSchema,
  withComment,
  withFindingsComment,
  withPullRequest,
  withRefusal,
  withRefusalComment,
} from './orchestration.js';
import { runIdSchema } from './run-id.js';

describe('orchestration state', () => {
  it('records a PR per run, independently from comments for each outcome and revision', () => {
    const { state, id } = setup();
    const pr = { number: faker.number.int({ min: 1 }), url: faker.internet.url() };
    const identity: CommentIdentity = {
      runId: id,
      outcome: 'stuck',
      revision: faker.git.commitSha(),
    };
    expect(commentReceipt(state, identity)).toBeUndefined();
    const published = withPullRequest(state, id, pr);
    expect(pullRequestReceipt(published, id)).toEqual(pr);
    expect(pullRequestReceipt(published, runId())).toBeUndefined();
    const url = faker.internet.url();
    const commented = withComment(published, identity, url);
    expect(commentReceipt(commented, identity)).toBe(url);
    expect(
      commentReceipt(commented, { ...identity, revision: faker.git.commitSha() }),
    ).toBeUndefined();
    expect(commentReceipt(commented, { ...identity, outcome: 'blocked' })).toBeUndefined();
    expect(commentReceipt(commented, { ...identity, runId: runId() })).toBeUndefined();
    const next = { ...identity, revision: faker.git.commitSha() };
    const nextUrl = faker.internet.url();
    const revised = withComment(commented, next, nextUrl);
    expect(commentReceipt(revised, next)).toBe(nextUrl);
    expect(commentReceipt(revised, identity)).toBe(url);
    expect(withComment(commented, identity, faker.internet.url())).toBe(commented);
    expect(withPullRequest(commented, id, { ...pr, url: faker.internet.url() })).toBe(commented);
  });

  it('treats a run id naming an inherited property as a run with no records yet', () => {
    const { state } = setup();
    const id = runIdSchema.parse('constructor');
    const pr = { number: faker.number.int({ min: 1 }), url: faker.internet.url() };

    expect(pullRequestReceipt(state, id)).toBeUndefined();
    expect(pullRequestReceipt(withPullRequest(state, id, pr), id)).toEqual(pr);
  });

  it('discards version 1 state, whose records belong to no run', () => {
    const legacy = {
      version: 1,
      requests: { [faker.string.uuid()]: { runId: runId(), text: faker.lorem.paragraph() } },
      receipts: { [faker.string.uuid()]: { number: 1, url: faker.internet.url() } },
    };

    expect(savedOrchestrationSchema.parse(legacy)).toEqual({
      state: emptyOrchestration(),
      replaceSaved: true,
    });
  });

  it('loads version 2 state as saved and refuses state missing its records', () => {
    const { state, id } = setup();
    const saved = withPullRequest(state, id, {
      number: faker.number.int({ min: 1 }),
      url: faker.internet.url(),
    });
    const { owners: _owners, ...incomplete } = saved;

    expect(savedOrchestrationSchema.parse(JSON.parse(JSON.stringify(saved)))).toEqual({
      state: saved,
      replaceSaved: false,
    });
    expect(savedOrchestrationSchema.safeParse(incomplete).success).toBe(false);
  });

  it('keeps the first refusal of a run revision and its comment apart from status comments and other runs', () => {
    const { state, id } = setup();
    const refusal = {
      runId: id,
      revision: faker.git.commitSha(),
      paths: [faker.system.filePath()],
    };
    const refused = withRefusal(state, refusal);
    const url = faker.internet.url();
    const commented = withRefusalComment(refused, refusal, url);
    const otherRun = { runId: runId(), revision: refusal.revision };

    expect(refusalOf(refused, refusal)).toEqual(refusal);
    expect(withRefusal(refused, { ...refusal, paths: [faker.system.filePath()] })).toBe(refused);
    expect(refusalOf(refused, { ...refusal, revision: faker.git.commitSha() })).toBeUndefined();
    expect(refusalOf(refused, otherRun)).toBeUndefined();
    expect(refusalCommentReceipt(commented, refusal)).toBe(url);
    expect(withRefusalComment(commented, refusal, faker.internet.url())).toBe(commented);
    expect(
      refusalCommentReceipt(commented, { ...refusal, revision: faker.git.commitSha() }),
    ).toBeUndefined();
    expect(refusalCommentReceipt(commented, otherRun)).toBeUndefined();
    expect(commented.comments).toEqual({});
  });

  it('records a findings comment per PR, run, outcome and revision, apart from status comments', () => {
    const { state, id } = setup();
    const identity: FindingsIdentity = {
      repository: { owner: faker.internet.username(), repo: faker.string.alpha(10) },
      pullRequest: faker.number.int({ min: 1 }),
      runId: id,
      outcome: 'stuck',
      revision: faker.git.commitSha(),
    };
    const url = faker.internet.url();
    const status = withComment(state, identity, faker.internet.url());
    expect(findingsCommentReceipt(status, identity)).toBeUndefined();

    const commented = withFindingsComment(status, identity, url);

    expect(findingsCommentReceipt(commented, identity)).toBe(url);
    expect(withFindingsComment(commented, identity, faker.internet.url())).toBe(commented);
    for (const other of [
      { ...identity, pullRequest: identity.pullRequest + 1 },
      { ...identity, repository: { ...identity.repository, repo: faker.string.alpha(11) } },
      { ...identity, runId: runId() },
      { ...identity, outcome: 'blocked' as const },
      { ...identity, revision: faker.git.commitSha() },
    ]) {
      expect(findingsCommentReceipt(commented, other)).toBeUndefined();
      expect(findingsMarker(other)).not.toBe(findingsMarker(identity));
    }
    expect(findingsMarker(identity)).toBe(findingsMarker({ ...identity }));
    expect(findingsMarker(identity)).not.toBe(commentMarker(identity));
  });

  it('marks each comment with a marker unique to what it announces', () => {
    const { id } = setup();
    const revision = faker.git.commitSha();
    const identity: CommentIdentity = { runId: id, outcome: 'stuck', revision };
    const refused = { runId: id, revision };

    expect(commentMarker(identity)).toBe(commentMarker({ ...identity }));
    expect(commentMarker(identity)).not.toBe(commentMarker({ ...identity, outcome: 'blocked' }));
    expect(refusalMarker(refused)).toBe(refusalMarker({ ...refused }));
    expect(refusalMarker(refused)).not.toBe(
      refusalMarker({ ...refused, revision: faker.git.commitSha() }),
    );
    expect(refusalMarker(refused)).not.toBe(refusalMarker({ ...refused, runId: runId() }));
    expect(refusalMarker(refused)).not.toBe(commentMarker(identity));
  });

  it('lets one owner publish a run until its lease expires or it releases it, leaving other runs free', () => {
    const { state, id } = setup();
    const now = faker.number.int({ min: 1000, max: 100000 });
    const first = { token: faker.string.uuid(), expiresAt: now + 10 };
    const second = { token: faker.string.uuid(), expiresAt: now + 20 };
    const owned = claimPublication(state, id, first, now);

    expect(ownsPublication(owned, id, first.token)).toBe(true);
    expect(claimPublication(owned, id, second, now + 9)).toBe(owned);
    expect(ownsPublication(claimPublication(owned, id, second, now + 10), id, second.token)).toBe(
      true,
    );
    expect(releasePublication(owned, id, second.token)).toBe(owned);
    const released = releasePublication(owned, id, first.token);
    expect(ownsPublication(released, id, first.token)).toBe(false);
    expect(ownsPublication(claimPublication(released, id, second, now), id, second.token)).toBe(
      true,
    );
    const other = runId();
    expect(ownsPublication(claimPublication(owned, other, second, now), other, second.token)).toBe(
      true,
    );
  });

  it('holds a fresh lease against other claims until it has gone unrenewed for the lease period', () => {
    const { state, id } = setup();
    const now = faker.number.int({ min: 1000, max: 100000 });
    const other = { token: faker.string.uuid(), expiresAt: now + 2 * LEASE_PERIOD };
    const owned = claimPublication(state, id, publicationLease(faker.string.uuid(), now), now);

    expect(claimPublication(owned, id, other, now + LEASE_PERIOD - 1)).toBe(owned);
    expect(
      ownsPublication(claimPublication(owned, id, other, now + LEASE_PERIOD), id, other.token),
    ).toBe(true);
  });

  it('finds no receipt, refusal or owner for any run in empty state', () => {
    fc.assert(
      fc.property(anyRunId, fc.string(), fc.string(), (id, revision, token) => {
        const state = emptyOrchestration();

        expect(pullRequestReceipt(state, id)).toBeUndefined();
        expect(refusalOf(state, { runId: id, revision })).toBeUndefined();
        expect(ownsPublication(state, id, token)).toBe(false);
      }),
    );
  });

  it('reads back the receipt recorded for any run, also after saving and loading the state', () => {
    fc.assert(
      fc.property(anyRunId, anyReceipt, (id, receipt) => {
        const recorded = withPullRequest(emptyOrchestration(), id, receipt);
        const loaded = savedOrchestrationSchema.parse(JSON.parse(JSON.stringify(recorded)));

        expect(pullRequestReceipt(recorded, id)).toEqual(receipt);
        expect(loaded).toEqual({ state: recorded, replaceSaved: false });
        expect(pullRequestReceipt(loaded.state, id)).toEqual(receipt);
      }),
    );
  });

  it("records a run's receipt without touching another run's receipt or giving one to a run without", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.tuple(anyRunId, anyReceipt), { selector: ([id]) => id, minLength: 2 }),
        ([[id, receipt], [unrecorded], ...others]) => {
          const state = others.reduce(
            (recorded, [other, otherReceipt]) => withPullRequest(recorded, other, otherReceipt),
            emptyOrchestration(),
          );

          const recorded = withPullRequest(state, id, receipt);

          expect(pullRequestReceipt(recorded, id)).toEqual(receipt);
          expect(pullRequestReceipt(recorded, unrecorded)).toBeUndefined();
          for (const [other, otherReceipt] of others) {
            expect(pullRequestReceipt(recorded, other)).toEqual(otherReceipt);
          }
        },
      ),
    );
  });

  it('keeps the first receipt recorded for a run', () => {
    fc.assert(
      fc.property(anyRunId, anyReceipt, anyReceipt, (id, first, second) => {
        const recorded = withPullRequest(emptyOrchestration(), id, first);

        expect(withPullRequest(recorded, id, second)).toBe(recorded);
        expect(pullRequestReceipt(recorded, id)).toEqual(first);
      }),
    );
  });

  it("gives a claim the run unless another job's lease on it is unexpired, leaving other runs' leases alone", () => {
    fc.assert(
      fc.property(leaseScenario, ({ state, id, claim, now, holder, expiry }) => {
        const claimed = claimPublication(state, id, claim, now);

        if (holder === 'another job' && expiry === 'unexpired') {
          expect(claimed).toBe(state);
        } else {
          expect(ownLease(claimed, id)).toEqual(claim);
        }
        expect(leasesBesides(claimed, id)).toEqual(leasesBesides(state, id));
      }),
    );
  });

  it("renews only the claimant's own lease, never handing a run to its token", () => {
    fc.assert(
      fc.property(leaseScenario, ({ state, id, claim, holder }) => {
        const renewed = renewPublication(state, id, claim);

        if (holder === 'claimant') {
          expect(ownLease(renewed, id)).toEqual(claim);
          expect(leasesBesides(renewed, id)).toEqual(leasesBesides(state, id));
        } else {
          expect(renewed).toBe(state);
        }
      }),
    );
  });

  it("releases only the claimant's own lease, never another job's", () => {
    fc.assert(
      fc.property(leaseScenario, ({ state, id, claim, holder }) => {
        const released = releasePublication(state, id, claim.token);

        if (holder === 'claimant') {
          expect(ownLease(released, id)).toBeUndefined();
          expect(leasesBesides(released, id)).toEqual(leasesBesides(state, id));
        } else {
          expect(released).toBe(state);
        }
      }),
    );
  });

  function setup() {
    return { state: emptyOrchestration(), id: runId() };
  }
});

/** How long a lease holds unrenewed, read off one granted at time zero. */
const LEASE_PERIOD = publicationLease(faker.string.uuid(), 0).expiresAt;

const anyRunId = fc
  .oneof(fc.constant('constructor'), fc.stringMatching(/^[a-z0-9-]+$/))
  .map((raw) => runIdSchema.parse(raw));

const anyReceipt = fc.record({
  number: fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }),
  url: fc.string(),
});

const instant = fc.integer({ min: 0, max: 2 ** 45 });

const leaseShift = fc.integer({ min: 1, max: 2 ** 31 });

const anyLease = fc.record({ token: fc.string(), expiresAt: instant });

const heldExpiry = fc.oneof(
  leaseShift.map((shift) => ({ expiry: 'unexpired' as const, shift })),
  leaseShift.map((shift) => ({ expiry: 'expired' as const, shift: -shift })),
  fc.constant({ expiry: 'at expiry' as const, shift: 0 }),
);

const leaseScenario = fc
  .record({
    id: anyRunId,
    others: fc.uniqueArray(fc.tuple(anyRunId, anyLease), { selector: ([id]) => id, maxLength: 4 }),
    tokens: fc.uniqueArray(fc.string(), { minLength: 2, maxLength: 2 }),
    holder: fc.constantFrom('nobody', 'claimant', 'another job'),
    held: heldExpiry,
    now: instant,
    claimExpiresAt: instant,
  })
  .map(({ id, others, tokens: [claimToken, otherToken], holder, held, now, claimExpiresAt }) => {
    const heldLease = {
      token: holder === 'claimant' ? claimToken : otherToken,
      expiresAt: now + held.shift,
    };
    const owners: Record<string, PublicationLease> = Object.fromEntries([
      ...others.filter(([other]) => other !== id),
      ...(holder === 'nobody' ? [] : [[id, heldLease] as const]),
    ]);
    return {
      state: { ...emptyOrchestration(), owners },
      id,
      claim: { token: claimToken, expiresAt: claimExpiresAt },
      now,
      holder,
      expiry: held.expiry,
    };
  });

function ownLease(state: Orchestration, id: string): PublicationLease | undefined {
  return Object.hasOwn(state.owners, id) ? state.owners[id] : undefined;
}

function leasesBesides(state: Orchestration, id: string): [string, PublicationLease][] {
  return Object.entries(state.owners).filter(([other]) => other !== id);
}
