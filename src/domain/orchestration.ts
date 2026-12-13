import { z } from 'zod';

import type { InvocationStatus } from './invocation-status.js';
import type { RepositoryIdentity } from './repository-identity.js';
import { type RunId, runIdSchema } from './run-id.js';

/** Which run's revision a refusal holds back. */
export interface RefusedRevision {
  runId: RunId;
  revision: string;
}

/** Which findings comment a draft PR carries: one per PR, run, outcome and exact revision. */
export interface FindingsIdentity extends CommentIdentity {
  repository: RepositoryIdentity;
  pullRequest: number;
}

export interface CommentIdentity {
  runId: RunId;
  outcome: InvocationStatus;
  revision: string;
}

/**
 * Version 1 keyed its records by issue, not by run, so nothing in it belongs to a run started
 * now: it is discarded, and the next update replaces it.
 */
const discardedVersionSchema = z.object({ version: z.literal(1) });

const receiptSchema = z.object({
  number: z.number().int().positive(),
  url: z.string(),
});

export type PullRequestReceipt = z.infer<typeof receiptSchema>;

const refusalSchema = z.object({
  runId: runIdSchema,
  revision: z.string(),
  paths: z.array(z.string()).min(1),
});

/** A revision held back from publication, with every path that made it ineligible. */
export type Refusal = z.infer<typeof refusalSchema>;

const leaseSchema = z.object({ token: z.string(), expiresAt: z.number() });

export type PublicationLease = z.infer<typeof leaseSchema>;

/** Every receipt, refusal and lease is keyed by the run it belongs to. */
export const orchestrationSchema = z.object({
  version: z.literal(2),
  receipts: z.record(receiptSchema),
  comments: z.record(z.string()),
  refusals: z.record(refusalSchema),
  refusalComments: z.record(z.string()),
  findingsComments: z.record(z.string()),
  owners: z.record(leaseSchema),
});

export type Orchestration = z.infer<typeof orchestrationSchema>;

/**
 * The orchestration a store holds, read in the current version, and whether the saved record is
 * a discarded version the store must replace even when an update leaves the state unchanged.
 */
export const savedOrchestrationSchema = z.preprocess(
  (saved) =>
    discardedVersionSchema.safeParse(saved).success
      ? { state: emptyOrchestration(), replaceSaved: true }
      : { state: saved, replaceSaved: false },
  z.object({ state: orchestrationSchema, replaceSaved: z.boolean() }),
);

export function emptyOrchestration(): Orchestration {
  return {
    version: 2,
    receipts: {},
    comments: {},
    refusals: {},
    refusalComments: {},
    findingsComments: {},
    owners: {},
  };
}

export function pullRequestReceipt(
  state: Orchestration,
  runId: RunId,
): PullRequestReceipt | undefined {
  return ownEntry(state.receipts, runId);
}

/** Only a record's own entries count: a valid run id such as `constructor` names an inherited one. */
function ownEntry<T>(records: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(records, key) ? records[key] : undefined;
}

export function withPullRequest(
  state: Orchestration,
  runId: RunId,
  receipt: { number: number; url: string },
): Orchestration {
  if (ownEntry(state.receipts, runId)) return state;
  return { ...state, receipts: { ...state.receipts, [runId]: receipt } };
}

export function withComment(
  state: Orchestration,
  identity: CommentIdentity,
  url: string,
): Orchestration {
  if (commentReceipt(state, identity)) return state;
  return { ...state, comments: { ...state.comments, [commentKey(identity)]: url } };
}

export function commentReceipt(
  state: Orchestration,
  identity: CommentIdentity,
): string | undefined {
  return ownEntry(state.comments, commentKey(identity));
}

function commentKey({ runId, outcome, revision }: CommentIdentity): string {
  return `${runId}:${outcome}:${revision}`;
}

/** The marker a status comment carries, so a comment whose receipt was lost can be found again. */
export function commentMarker(identity: CommentIdentity): string {
  return `<!-- jig:status:${commentKey(identity)} -->`;
}

export function withRefusal(state: Orchestration, refusal: Refusal): Orchestration {
  const id = refusalKey(refusal);
  if (ownEntry(state.refusals, id)) return state;
  return { ...state, refusals: { ...state.refusals, [id]: refusal } };
}

function refusalKey({ runId, revision }: RefusedRevision): string {
  return `${runId}@${revision}`;
}

export function refusalOf(state: Orchestration, refused: RefusedRevision): Refusal | undefined {
  return ownEntry(state.refusals, refusalKey(refused));
}

export function withRefusalComment(
  state: Orchestration,
  refused: RefusedRevision,
  url: string,
): Orchestration {
  const id = refusalKey(refused);
  if (ownEntry(state.refusalComments, id)) return state;
  return { ...state, refusalComments: { ...state.refusalComments, [id]: url } };
}

export function refusalCommentReceipt(
  state: Orchestration,
  refused: RefusedRevision,
): string | undefined {
  return ownEntry(state.refusalComments, refusalKey(refused));
}

/** The marker a refusal comment carries, so a comment whose receipt was lost can be found again. */
export function refusalMarker(refused: RefusedRevision): string {
  return `<!-- jig:refusal:${refusalKey(refused)} -->`;
}

export function withFindingsComment(
  state: Orchestration,
  identity: FindingsIdentity,
  url: string,
): Orchestration {
  if (findingsCommentReceipt(state, identity)) return state;
  return {
    ...state,
    findingsComments: { ...state.findingsComments, [findingsKey(identity)]: url },
  };
}

export function findingsCommentReceipt(
  state: Orchestration,
  identity: FindingsIdentity,
): string | undefined {
  return ownEntry(state.findingsComments, findingsKey(identity));
}

function findingsKey({ repository, pullRequest, ...comment }: FindingsIdentity): string {
  return `findings:${repository.owner}/${repository.repo}#${pullRequest}:${commentKey(comment)}`;
}

/** The marker a findings comment carries, so a comment whose receipt was lost can be found again. */
export function findingsMarker(identity: FindingsIdentity): string {
  return `<!-- jig:${findingsKey(identity)} -->`;
}

export function publicationLease(token: string, now: number): PublicationLease {
  return { token, expiresAt: now + OWNERSHIP_LEASE_MS };
}

/** How long a publication owner holds its lease unrenewed; a crashed job's lease lapses after this. */
export const OWNERSHIP_LEASE_MS = 15 * 60 * 1000;

/** Takes publication of run `runId` for `claim` unless another owner holds an unexpired lease. */
export function claimPublication(
  state: Orchestration,
  runId: RunId,
  claim: PublicationLease,
  now: number,
): Orchestration {
  const owner = ownEntry(state.owners, runId);
  if (owner && owner.token !== claim.token && owner.expiresAt > now) return state;
  return { ...state, owners: { ...state.owners, [runId]: claim } };
}

/** Extends the lease of `claim`'s owner; a lease another job has taken stays with that job. */
export function renewPublication(
  state: Orchestration,
  runId: RunId,
  claim: PublicationLease,
): Orchestration {
  if (!ownsPublication(state, runId, claim.token)) return state;
  return { ...state, owners: { ...state.owners, [runId]: claim } };
}

export function ownsPublication(state: Orchestration, runId: RunId, token: string): boolean {
  return ownEntry(state.owners, runId)?.token === token;
}

export function releasePublication(
  state: Orchestration,
  runId: RunId,
  token: string,
): Orchestration {
  if (!ownsPublication(state, runId, token)) return state;
  const { [runId]: _released, ...owners } = state.owners;
  return { ...state, owners };
}
