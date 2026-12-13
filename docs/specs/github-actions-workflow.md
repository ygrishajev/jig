# GitHub Actions issue and PR workflow

Status: planned epic; not implemented.

Treat this specification as self-contained. It records the agreed product behavior;
it does not authorize implementation or assume access to the planning conversation.

## What

Let an operator mark GitHub issues as ready and have jig implement eligible work,
open pull requests, and address submitted review feedback. Run independent tasks
concurrently up to configurable limits. Preserve useful partial work as a draft
pull request when automatic attempts are exhausted.

Support a repository owned by a personal GitHub account. Setup must not require an
organization, a paid project-management feature, or an externally hosted service.

The same installation must work in other repositories without requiring jig's source
tree. Working on jig itself is the first deployment, not a special execution mode.

## Why

The operator should manage readiness, dependencies, and reviews in GitHub without
manually converting issues into requests, launching runs, or publishing results.
Automation must not start dependent work too early, overwrite another contributor's
work, or lose reviewer findings when a run cannot finish.

## Workflow at a glance

There are two ways to queue work: mark an issue ready, or request a change on an
existing PR. A jig-created PR that conflicts with the default branch also queues a
change on itself. Each way has its own queue and its own worker limit, so new issues
never hold back an existing PR, and PR work never holds back new issues. Waiting
for dependencies or human review does not occupy a worker.

```mermaid
flowchart TD
    issue["Issue labeled jig:ready"] --> eligible{"Ready and dependencies satisfied?"}
    eligible -->|No| wait["Wait and explain the blocker"]
    wait -->|Dependency or readiness changes| eligible
    eligible -->|Yes| queue["Queue work"]
    feedback["Eligible submitted review<br/>or one-off @jig request"] --> queue
    queue --> capacity{"Free worker for this kind of work<br/>and no writer on this PR branch?"}
    capacity -->|No| queued["Keep queued"]
    queued -->|Worker finishes| capacity
    capacity -->|Yes| worker["Run jig inside sandbox<br/>Implement → verify → review"]
    worker --> outcome{"Result?"}
    outcome -->|Passed| ready["Open or update PR<br/>for human review"]
    outcome -->|Cannot finish; changes exist| draft["Draft PR<br/>with unresolved findings"]
    outcome -->|No changes; failed| report["Report failure on issue or PR<br/>No empty PR"]
    ready --> human["Human reviews and merges"]
    human -->|Merged| unblock["Dependent issues can become eligible"]
    unblock --> eligible
```

Existing PRs are updated rather than replaced. A contributor's existing draft stays
draft after a successful revision. Every worker releases its capacity when finished;
a failed request requires explicit follow-up rather than an endless automatic retry.

### When review feedback becomes work

A submitted review is one batch: its summary and all its inline comments travel
together. A mention on someone else's PR authorizes only that batch or request.

```mermaid
flowchart TD
    pending["Reviewer writes pending comments"] --> submit["Reviewer submits review"]
    submit --> changes{"Changes requested?"}
    changes -->|No| stop["No automatic revision"]
    changes -->|Yes| owner{"PR created by jig?"}
    owner -->|Yes| batch["Queue one revision<br/>for the complete review"]
    owner -->|No| mention{"Authorized @jig command<br/>in this review?"}
    mention -->|Yes| batch
    mention -->|No| stop
    standalone["Authorized standalone<br/>@jig request"] --> one["Queue that request only"]
    batch --> serial["Process revisions one at a time per branch"]
    one --> serial
```

These paths apply only to open, same-repository PRs and permitted reviewers or
command authors. Pending comments never launch separate jobs. New feedback arriving
during a revision waits for the next pass; historical threads supply context only.

### Example: separate limits and one dependency

With `maxConcurrentImplementations: 2` and `maxConcurrentRevisions: 1`, independent
issues A and B can run together. Issue C depends on A, so it waits for A's PR to
merge, even after A's worker has finished. The revision of A does not wait for B.

| Moment                                | Implementation 1              | Implementation 2 | Revision | Issue C                |
| ------------------------------------- | ----------------------------- | ---------------- | -------- | ---------------------- |
| A and B are picked up                 | Implement A                   | Implement B      | Free     | Waiting for A to merge |
| A opens its PR                        | Free                          | Implement B      | Free     | Still waiting          |
| A receives a changes-requested review | Free                          | Implement B      | Revise A | Still waiting          |
| A's revision finishes                 | Free                          | Implement B      | Free     | Still waiting          |
| A's PR merges                         | Implement C if still eligible | Implement B      | Free     | Now running            |

## Current implementation and boundaries

jig is a CLI that plans, implements, verifies, and reviews slices inside a Docker
sandbox. One initial request produces one run branch. Read `README.md`,
`docs/architecture.html`, and the applicable `.claude/rules/` before implementation.

The layering is domain rules → flows and steps → ports → adapters, wired by the explicit
factories in `src/composition/`. Tests live beside their implementation as `*.spec.ts` and use ports
and fakes rather than module mocks.

Relevant existing behavior:

- `src/flow/run-flow.ts` defines planning, slice review, final checks, and finishing.
- `src/steps/slice.ts` currently represents review feedback as text rather than
  structured findings with code locations.
- `src/steps/finishing.ts` and `src/steps/pull-request-description.ts` prepare the
  result description; jig does not currently open a GitHub PR.
- `docs/operations.md` describes remote run state under `refs/jig/<id>` and run
  branch publication through the `git-remote` store.
- `docs/commands.md` describes terminal `stuck` runs. Resuming one does not start
  another repair, and an existing run ID cannot accept a different request.
- Reported outcomes, including `blocked` and `stuck`, exit zero. Automation must
  inspect the outcome artifact as well as command exit status.

GitHub orchestration must reuse the existing sandbox pipeline. A new revision
operation is needed to process feedback on an existing PR, including PRs not
created by jig. It must not silently reopen terminal runs or replace their request.

## Terms

| Term                | Meaning                                                                                         |
| ------------------- | ----------------------------------------------------------------------------------------------- |
| Request             | One accepted unit of work with an immutable snapshot, the ID of its source event, and one run.  |
| Implementation      | The run that turns an issue request into a new PR.                                              |
| Revision            | The run that applies one feedback request to an existing PR.                                    |
| Claim               | The record that one worker owns one request and one capacity reservation.                       |
| Conflict revision   | A revision whose request is to merge the default branch into a PR branch and resolve conflicts. |
| Worker              | One Actions job that executes one claimed request.                                              |
| Orchestration state | The durable record of requests, claims, reservations, and publication receipts.                 |
| Trusted commit      | The default-branch commit that an execution records and takes its trusted inputs from.          |
| Command handle      | The mention that starts a command. This document writes it as `@jig`; the value is configured.  |
| Execution engine    | The jig core that runs one accepted request: plan, implement, verify, review.                   |
| Integration         | Jig-owned code that supplies work to the engine and publishes its results. GitHub is the first. |
| Execution request   | The engine's input: workspace, run ID, immutable request, starting commit, mode, settings.      |
| Execution mode      | Implementation or revision. It selects the flow the engine runs.                                |

## Architecture decisions

These decisions are accepted. Technical design must not change them.

### Execution engine and orchestration integrations

jig's execution engine is independent of the infrastructure that supplies work.
The GitHub integration is optional jig-owned code; GitHub Actions supplies its worker
environment. Neither GitHub nor Actions is a dependency of the execution domain.

```mermaid
flowchart TD
    github["GitHub integration<br/>Issues, reviews, queue, Actions jobs"] --> request["Execution request<br/>Repository, immutable input, starting commit"]
    files["Future filesystem integration<br/>Task files, queue, local workers"] --> request
    request --> engine["jig execution engine<br/>Plan, implement, verify, review"]
    engine --> sandbox["Sandboxed agents and project commands"]
    engine --> result["Execution result<br/>Commits, outcome, findings, evidence"]
    result --> publish["GitHub integration<br/>Publish PR and review comments"]
    result --> local["Future filesystem integration<br/>Write result files and expose commits"]
```

| Boundary                  | Owns                                                                                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Orchestration integration | Task discovery, dependency eligibility, authorization, immutable request snapshots, queueing, capacity, claims, worker dispatch/liveness, and external publication. |
| Execution engine          | One accepted request, internal planning and slice sequencing, implementation/revision flows, verification, review limits, checkpoints, and results.                 |
| Infrastructure adapters   | Sandbox lifecycle, workspace/Git operations, run persistence, evidence access, and external APIs behind ports.                                                      |

The execution contract accepts a repository/workspace, run ID, immutable request,
starting commit, execution mode, resolved settings, and configured ports. It returns
or durably exposes the resulting commits, outcome/stop reason, findings, and evidence.
It requires no issue number, PR number, Actions run ID, GitHub credential, remote named
`origin`, or Git-ref storage. Optional source metadata is opaque provenance; it never
controls execution policy. A revision is execution against existing work, not a PR
operation in the core. The integration translates submitted reviews into its input.

The host controller manages the sandbox. Agents and project commands run inside it;
the entire jig process need not. The engine imports resulting commits into its isolated
workspace and leaves external publication to its caller. Generic Git use does not imply
GitHub use. Existing standalone CLI merge behavior remains separate from this automated
execution contract; GitHub workers always select execution without automatic merge.

An execution without merge ends `done` when its result is described, like every
finished run. `done` does not say whether the branch is merged. The integration, not the engine,
tracks whether the published work merged. The outcome
artifact must separate this outcome from a checkpoint pause, `blocked`, and `stuck`.

Dependencies point from integrations and adapters toward core contracts, never from
the execution engine toward GitHub-specific modules. Integrations may ship in the same
package and expose commands, but core execution must initialize without them or their
credentials. Do not build a generic plugin framework or the filesystem orchestrator
as part of this feature; prove the boundary using local/fake ports.

The decisions below about refs, Actions liveness, default-branch trust, App permissions,
and publication apply to the GitHub integration. Other integrations choose their own
queue persistence and trusted-input policy while retaining jig's sandbox and credential
boundaries. They cannot opt into running agents or project commands on the host.

### Orchestration state and authority

- Orchestration state lives in one repository-wide Git ref under `refs/jig/` on
  `origin`. It is separate from the per-run state refs.
- One compare-and-swap update of that ref records a claim and its capacity
  reservation together. A refused update means another scheduler changed the state;
  the scheduler reads the state again and decides again.
- Orchestration state owns requests, claims, reservations, and publication receipts.
- GitHub owns whether an issue or PR is open or merged, current branch heads,
  permissions, and dependencies. jig reads these facts from GitHub when it decides
  and does not keep its own copy as an authority.
- Labels and comments display status. They cannot create, override, or release a claim.
- A claim records the Actions run and run attempt that hold it. A claim is released only when its
  worker records completion or GitHub reports that Actions run as concluded. Elapsed
  time alone never releases a claim.
- A replacement worker starts only after the claim is released. A worker's push to a
  PR branch is conditional on the expected head, so a worker that lost its claim
  cannot overwrite the replacement's result.
- Orchestration state references runs of its own repository by run ID. A reference
  that leaves the repository includes repository identity and run ID. Orchestration
  state does not copy run state.

### GitHub orchestration rules live in the integration

- Eligibility, scheduling, claims, request snapshots, and GitHub publication are
  jig-owned integration code behind ports, exposed as integration commands. They
  are not responsibilities of the execution engine.
- Workflow files only map triggers to those commands and pass credentials.
- The GitHub integration in the host process publishes execution results to GitHub.
  Neither the execution engine nor the sandbox publishes PRs or comments.
- jig writes workflow files to a target repository only through an explicit setup
  command, for the operator to review and commit.
- Workflow files are generated from versioned templates. Each generated file records
  its template version. The setup documentation gives the upgrade procedure, and jig
  reports a template version that it does not support.

### Trust boundary

- Trusted means the default branch. Each execution records one default-branch commit,
  the trusted commit, when its request is claimed. The worker takes the jig
  configuration and the sandbox Dockerfile from that commit for the whole execution.
  It does not read a later default-branch commit and never reads them from a PR head.
- Every job that holds the App key, a publishing token, or agent credentials runs a
  workflow definition from the default branch.
- Those jobs run a pinned jig version that the trusted workflow installs from the
  package registry. They never execute jig code from a PR checkout.
- A job that runs from a PR ref only requests a scheduling pass. The scheduler reads
  GitHub state again and trusts no event payload.
- jig does not publish changes under `.github/workflows/**`. This is a product
  restriction: this automation cannot implement workflow changes. jig checks the
  change set before publication and reports the refusal on the issue or PR. The App
  is also not granted the workflows permission, as a second protection.
- The image build on the host receives no credentials. Its build context contains
  only content from the trusted commit. PR-controlled files enter only the running
  sandbox, never the image build.

### Revision model

The first five items are engine rules. They hold for every integration. The rest are
GitHub integration rules.

- A revision is a run of a second flow, selected by the execution mode. It has its
  own run ID and an immutable request. The engine knows no PR: its input is a
  starting commit and feedback text.
- A revision starts from the given starting commit and produces commits in an isolated
  revision workspace: its own run branch. The engine publishes nothing.
- The revision flow is assembled from the existing slice loop (implement, verify,
  review) and final check, with the same caps. It adds no second implementation of them.
- A revision stores its run state through the existing run-store port. The current
  stores bind one run branch to one run ID. Several revisions of the same work
  therefore have separate run IDs and separate run branches. Technical design must
  confirm this against the stores before it relies on it.
- A revision request can name one more commit to integrate. The engine then starts a
  merge of that commit into the revision workspace. The agent resolves the conflicts
  inside the sandbox, and the result is a merge commit. The engine never rebases.
- The GitHub integration gives the captured PR head as the starting commit and the
  feedback snapshot as the request. It publishes the revision's commits to the
  existing PR branch only if the expected head of that branch still matches. Revisions
  of one PR share only the PR branch, and only at publication.
- For an implementation, the run branch `jig/run/<id>` is the PR head branch.
- An implementation and its revisions are linked through orchestration state. A
  revision never reopens the implementation run.
- Runs started by this automation never merge a PR into its target branch. The
  `mergeMode` setting does not apply. Integrating a captured target commit into a
  revision workspace for conflict resolution is permitted.
- Runs started by this automation always save state to the `git-remote` store, so
  that a new runner can resume them. The `runStores` setting can add stores.
- The GitHub integration deletes a revision's run branch from `origin` when all its commits are on the PR
  branch. Otherwise it keeps the branch and names it in the report.

## Agreed scope

- One implementation issue produces one PR; revisions update that PR.
- Intake uses `jig:ready` and native GitHub issue dependencies.
- Dependencies representing jig implementation work are satisfied by merged work,
  not merely by closing the issue.
- Implementation work and revision work have separate queues and separate
  repository-wide concurrency limits.
- Submitted reviews batch feedback. Only reviews requesting changes trigger
  automatic revision.
- jig-created PRs are eligible for automatic revision.
- A jig-created PR that conflicts with the default branch gets an automatic conflict
  revision. Other PRs get one only on an authorized `@jig` command.
- Other same-repository PRs require an authorized `@jig` mention in the submitted
  review. Authorization applies to that review only.
- Standalone `@jig` comments remain one-off requests on either kind of PR.
- Fork PRs are excluded from the first release.
- GitHub Actions runs the orchestration. A GitHub App supplies identity and access.
- Human merge remains the default; this feature does not introduce automatic merge.
- This automation does not publish workflow changes. See [trust boundary](#trust-boundary).

## Issue readiness and dependencies

An issue is eligible only when it is open, has the ready label, has no unmet
dependencies, and has no active implementation attempt or existing implementation
PR requiring attention. Failed work is not automatically rediscovered as new work.

The scheduler reads native `blocked by` relationships. Dependency history may
remain attached after completion. A dependency is jig-managed when it has the ready
label or orchestration state holds an implementation request for it. Implementation
PRs target the repository default branch. For jig-managed dependencies, the
implementation PR must have merged into the default branch before downstream work starts.
A closed but unmerged issue does not qualify. A dependency closed as not planned
must be explicitly waived by removing the relationship; do not silently treat it
as completed. Cycles and inaccessible dependencies prevent pickup and produce a
clear explanation.

For a dependency not managed by jig, an issue closed as completed satisfies the
dependency. Document this distinction. A dependency in another repository is not
supported in the first release; it blocks pickup with an explanation and is never ignored.

Each `jig github implement` invocation fetches the issue and formats its current title
and body as the request. Do not assume linked issues or conversations are available to the
agent. Explicitly fetched context must be included in that request. Later edits do not
silently change active work: resuming a run with `--id` compares the issue as it reads now
with the request the run saved, and refuses the run without publishing anything when they
differ. Recheck readiness and dependencies before a queued implementation starts.

Removing the ready label prevents future pickup. It does not implicitly cancel an
already running task. Closing an issue or PR prevents new work against it.

## Scheduling and execution

Provide two positive integers: `maxConcurrentImplementations` and
`maxConcurrentRevisions`. Implementation requests and PR requests (revisions and
one-off requests on a PR) wait in separate queues. An active implementation consumes
one implementation slot. An active PR request consumes one revision slot. Neither
kind uses the other's slots, including when they are free. The largest number of
concurrent workers is the sum of the two limits. Waiting for human review consumes
no slot.
Never run two writers against the same PR branch, including different PRs sharing
that branch.

Use a short scheduler and separate workers. Serialize capacity allocation and
persist a claim before dispatching a worker. Labels are presentation, not locks.
Each concurrency limit applies across all workflow invocations, not just one matrix.

Persist pending requests, claims, source event IDs, run IDs, branches, PR links,
starting commits, trusted commits, and publication outcomes in orchestration state,
so that a new runner can recover. See
[orchestration state and authority](#orchestration-state-and-authority).

Duplicate event deliveries and workflow reruns must not create duplicate work. Without
`--id`, `jig github implement` starts a fresh run with its own PR and publication records, so
the workflow assigns each accepted request a stable run ID when it records the claim and passes
it explicitly on every delivery and rerun of that request:

```bash
jig github implement --issue 42 --id issue-42-attempt-1
```

A repeated invocation with that ID resumes the same run and reuses its PR, comments and
lease. If the issue was edited after the run started, the current request no longer matches
the saved one and jig refuses the run; the edit reaches the agent only through a new request
with a new run ID. Completion should prompt another scheduling pass. Scheduled reconciliation must
recover missed wakeups, failed dispatches, and abandoned claims. Do not free a claim
and start a replacement while its previous worker may still be writing.

Ordering: within each queue, the oldest accepted request starts first. A request
that cannot start because its PR branch has a writer does not block later requests
in that queue. Reducing a limit below its active count starts no additional work of
that kind until the count falls below the new limit; it does not kill active workers.

## Review and mention semantics

| Input                                | jig-created PR            | Other same-repository PR                                        |
| ------------------------------------ | ------------------------- | --------------------------------------------------------------- |
| Submitted changes-requested review   | Queue the complete review | Queue only if that review contains an authorized `@jig` command |
| Pending inline review comment        | Wait for submission       | Wait for submission                                             |
| Approved or comment-only review      | No automatic revision     | No automatic revision                                           |
| Standalone `@jig <request>` comment  | Queue that request        | Queue that request                                              |
| Ordinary comment or jig's own output | No work                   | No work                                                         |

A review request includes its body and all inline comments belonging to that review.
A command in the review body or one of its submitted comments authorizes that review
as a batch. Pending review comments never bypass the submission boundary.
`@jig fix this review` is the intended explicit form for requesting the whole review.

Historical unresolved threads are context, not automatically new instructions.
One mention never enrolls a human-created PR in ongoing automatic revision.
Only actual commands count; quoted examples or incidental references must not create
work. Define the precise command grammar during technical design.

A command in a submitted review that does not request changes is a standalone
command. It queues that request only, never the whole review as an automatic batch.
A standalone command in an already submitted inline thread includes that thread's
context. Replies and commands are deduplicated so the same source cannot launch both
an individual revision and the submitted-review batch that already contains it.

Snapshot each accepted request and source IDs. Feedback arriving during a revision is
queued for a later pass. Recheck that a queued review remains applicable before
execution; dismissed reviews and closed PRs must not start stale work.

Authorization default: the repository owner and users with write or greater
repository permission. Review bots require an explicit allowlist; jig's own identity
can never recursively trigger itself. Revalidate permissions before execution.

`@jig` in this document is a placeholder for the command handle. The handle is
configured and defaults to the App's name. Setup documentation must warn when the
handle is also the login of an unrelated GitHub account, because a mention notifies it.

## Revision behavior

### Bounded requests and execution scope

Whole-request completion can reuse equivalent verification and review evidence instead
of a redundant final check (`completionReuse` in `src/domain/run-state.ts`). It is a
core optimization, not a prerequisite for small-task support.

A one-off comment does not require a new issue or a full feature-planning cycle.
For a bounded request, the revision flow creates one slice with the supplied objective,
constraints, and checkable completion criteria, then reuses implementation, verification,
review, and the final check. Short tasks retain the same sandbox, retry caps, evidence,
and publication safeguards as larger work; they do not acquire a second execution engine.

Record whether the revision used this single-slice path or required planning. A request
with several independent changes may use planning and multiple slices. If the objective
is ambiguous or the work requires a material scope expansion, stop with a focused
clarification rather than inventing requirements. The integration reports the question;
a new authorized request supplies the answer under the existing immutable-request rules.

For example, `@jig add a regression test for this case` includes the comment/thread
context and can become one slice. `@jig resolve conflicts` selects a conflict revision
and supplies the two captured commits described below. Neither command enrolls another
person's PR in ongoing automation. A request already satisfied at the starting commit
reports no change with evidence; it creates no empty commit and is not an implementation
failure. Capture enough completion evidence to distinguish this from an empty failed attempt.

### Executing and publishing revisions

Start from the captured PR head and preserve the contributor's existing commits.
Give each revision its own identity linked to the PR and source feedback. Apply the
request inside the sandbox, then verify and internally review the resulting changes.
Bound automatic attempts using documented limits; exhaustion requires a new explicit
request or operator action, not an endless scheduler retry.

Before publishing, verify that the remote head still matches the expected starting
point. A contributor's concurrent push must never be overwritten or force-pushed
away. Reconcile safely and reverify, or stop with a clear conflict report.

Report addressed, outstanding, and inapplicable feedback with reasons and relevant
commits. Reply in existing human threads instead of duplicating findings. Leave human
review threads unresolved by default so their authors retain the final decision.

## Conflict resolution

An authorized `@jig resolve conflicts` request works on any open same-repository PR
and is available with the one-off revision path. Automatic conflict detection remains
the separate later delivery stage described below; it is not required to use the command.
For explicit commands the commit to integrate comes from the PR's actual target branch,
which may differ from the default branch. Trusted execution configuration still comes
from the default branch. Automatic detection below is limited to default-target PRs.

GitHub has no event for a PR that becomes conflicted, and workflows triggered by
`pull_request` do not run while a PR has a conflict. Detection therefore belongs to
the scheduling pass, which runs from the default branch.

- A push to the default branch requests a scheduling pass. Scheduled reconciliation
  covers a missed push.
- The pass reads the mergeable state of each open same-repository PR that targets the
  default branch. GitHub computes this state in the background. An unknown state is
  neither a conflict nor a clean result; the pass asks again later.
- A conflicted jig-created PR queues one conflict revision. A conflicted PR that jig
  did not create queues nothing; an authorized `@jig` command can request a conflict
  revision for it, as a one-off request.
- A conflict revision is a PR request. It waits in the revision queue, uses a revision
  slot, and obeys the one-writer rule.
- Its request is fixed when it is claimed: the captured PR head, target branch identity,
  and captured target commit to integrate. Before start, the scheduler checks the PR
  again. A closed PR is skipped; an explicit command with no conflict reports no action
  needed, and a stale automatic request is dropped.
- jig merges; it never rebases and never force-pushes. The merge result passes
  verification and internal review like any revision, and is published only if the
  expected PR head still matches. Immediately before publication, also re-read the PR's
  target branch and its head. If either captured side or the target branch selection has
  changed, do not publish the stale resolution; report that a fresh request is needed.
  The branch push remains conditional on the expected PR head. A target change after
  that check is a new event, not proof the earlier verification covered newer commits.
- Review checks that the resolution preserves intended behavior from both sides;
  removing conflict markers alone is insufficient. If intent cannot be established,
  report the unresolved decision and publish nothing. If the sandbox merge discovers
  that the captured target is already integrated, report no change rather than creating
  an empty merge commit. A clean merge still requires verification and review.
- The workflow-file restriction applies to the merge result: each file under
  `.github/workflows/**` must be identical to that file in one of the two merged
  commits. jig does not resolve a conflict inside a workflow file; it reports it.
- A failed conflict revision publishes nothing and leaves the PR branch and its draft
  state unchanged. jig reports the files it could not resolve on the PR.
- After a failed conflict revision, no automatic conflict revision starts for that PR
  until its head changes or an authorized person sends a command. A later push to the
  default branch alone does not retry it.
- After a successful one, a later conflict is a new request with a new allowance.
- `resolveConflicts` switches automatic conflict revisions off. The default is on.
  Commands still work when it is off.

## Retry and attempt allowance

- Each accepted request has one bounded allowance of automatic attempts.
- Only a new accepted request grants a fresh allowance. A new request has a new
  source event: a newly submitted review, a new command, a ready label applied again,
  or a conflict detected under the [conflict resolution](#conflict-resolution) rules.
- A workflow rerun, a duplicate event delivery, and a reconciliation pass belong to
  the existing request. They continue from its recorded state, for example to retry
  publication, and pass its run ID with `--id`. They grant no allowance.
- A retry is a new request. It takes the current issue or feedback as its request and a
  new run ID. It never reuses the earlier run.
- Only a person who passes the authorization rule can cause a retry. The scheduler
  checks the actor of the label event the same way as a command author.
- An issue with an open implementation PR is never implemented again. Follow-up goes
  through that PR as a review or a command.
- When no implementation PR is open (a failure without changes, or a PR closed
  without merge), removing the ready label and applying it again requests a new
  implementation.

## Publication and partial failure

| Result                                                         | Required publication                                                                 |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Initial implementation passes internal verification and review | Open a PR ready for human review                                                     |
| Attempts exhausted with publishable changes                    | Open a draft PR with remaining findings                                              |
| Existing PR revision fails                                     | Retain any safely published work, mark the PR draft, and report outstanding findings |
| Conflict revision fails                                        | Publish nothing, leave the PR unchanged, and report the unresolved files             |
| Initial run fails without changes                              | Report on the issue; do not open an empty PR                                         |
| Agent succeeds but GitHub publication fails                    | Retry publication without rerunning the agent                                        |
| Worker disappears                                              | Reconcile from the last durable checkpoint and report any recovery limitation        |

Do not promote a contributor's pre-existing draft PR automatically after a successful
revision. Distinguish that intent from a draft state introduced by jig after failure.

Preserve unresolved internal reviewer findings as structured records with stable
identity, explanation, reviewed commit, and optional file and line range. Publish
inline only when the location is valid in the PR diff. Otherwise publish a PR-level
comment retaining the available location and explanation. Do not fabricate anchors.
Include remaining final-check gaps and verification failures in the handoff.

Publication must be repeatable without duplicate PRs or duplicate findings, including
failure after a push or comment succeeds but before the result is recorded locally.
Checkpoint implementation commits and run state at safe boundaries. Do not claim
recovery of changes that existed only in a lost container. A checkpoint pause must
be reported as awaiting operator action, not successful implementation. The outcome
artifact reports status `halted` for a checkpoint pause, and its `phase` field says
`paused`; automation reads both. An automated execution never waits for merge. After the
operator reads the documents, a rerun of the same request resumes the paused run.

## Personal-account setup and sandbox rules

Provide documented setup for a GitHub App installed on selected personal repositories,
Actions configuration, Docker-capable runners, and agent credentials. No organization
features or webhook server may be required. Explain runner and provider costs separately
from the lack of a paid account prerequisite.

Use installation tokens scoped to the repository and required operations. Generate
fresh tokens when necessary, including publication after long agent runs. App-backed
pushes and PR updates must allow the repository's ordinary CI to run. Verify that
behavior during integration testing rather than assuming PR creation implies CI ran.

Setup documentation must state how a workflow in a target repository authenticates
to the package registry to install the pinned jig version. It must also state which
agent authentication modes work on a runner that keeps no files between jobs. Codex
uses a login cache that jig writes back; document whether that mode is supported.

Never run unattended agents on the host. Keep App private keys and publishing tokens
outside the agent sandbox. Retain jig's existing credential handling, ignored scratch,
private clone, and target-worktree boundaries. Issue text, comments, and PR code are
untrusted input and cannot select privileged host commands or workflow definitions.
Execute PR code only in the sandbox. The [trust boundary](#trust-boundary) defines
which code and configuration are trusted.

## Installation in other repositories

Each target repository owns its configuration, trusted sandbox Dockerfile, generated
workflow files, orchestration ref, run state, and concurrency limits. Installing jig in
two repositories creates two independent queues; this feature introduces no global
account-wide scheduler. Repository identity must qualify any run reference exported
outside its originating repository, even when two repositories use the same run ID.

The explicit setup command installs versioned thin workflows for operator review and
commit. They invoke a pinned released jig package; target repositories do not need a
checkout of jig's source. Document package access as well as App installation, agent
credentials, Docker setup, template upgrades, and upgrading the pinned jig version.
Installing the App alone does not initialize repository files or secrets.

When the target is jig itself, the orchestrator still runs the pinned released package.
Proposed jig source changes are tested inside the sandbox; they never become the host
orchestrator for that execution. Merging a jig fix does not automatically upgrade other
installations. Operators adopt a later release explicitly.

## Retrospective integration boundary

The separate [run retrospective specification](run-retrospectives.md) covers analysis
of runs in any repository and Markdown improvement proposals for jig. This workflow
must save its evidence to the `git-remote` store so a different machine can analyze an
Actions run after the worker has disappeared. Record the jig
version, trusted commit, request/run identities, relevant resolved settings, outcomes,
and available agent, review, and verification history. Runs saved in an earlier run-state
format are reported as unreadable. Credentials are never part of the evidence.

The retrospective specification decides
[where evidence lives](run-retrospectives.md#where-evidence-lives): structured evidence
is saved through the run-store port with run state, so the `git-remote` store that
automated runs always use holds it. This workflow adds no second evidence transport.
Text logs are optional evidence; a workflow may keep them as an Actions artifact that
can expire. Expired or unavailable evidence is reported, never silently omitted.
Repository identity has the format that specification defines. Structured evidence in
`refs/jig/<id>` has the visibility of the repository.

Three contracts are owned by the retrospective children and used here, not redefined:
the structured finding contract (child #5), the stop reasons of stuck and blocked runs
(child #7), and provenance (child #3). Runs of both flows,
implementation and revision, record the same evidence. A revision records its request
kind (`reviewRevision`, `oneOffRevision` or `conflictResolution`) in the provenance field
from child #3, with the commit to integrate for a conflict revision. Its outcomes, such
as already satisfied, clarification required, stale publication refused and unresolved
conflict, come from the shared outcome contract; a verified no-change result is not an
empty failed attempt. Each kind and outcome lands with the stage that produces it.

The orchestration ref name is reserved and is not a valid run ID.
The GitHub integration supplies the claim state of a run as liveness evidence through
an adapter. Retrospective analysis never queries Actions itself.
Preservation must include interrupted runs without a final outcome artifact.

`jig retro` writes local Markdown under `.jig/_retro/`. It does not automatically create
GitHub issues, apply ready labels, dispatch implementation, or write to another repo.
A person may file a self-contained proposal in `ygrishajev/jig` and mark it ready there.
That creates a new request in jig's own queue, with its own credentials and sandbox;
the originating worker receives no write access to jig. This handoff is not an issue
dependency across repositories and does not change the dependency restriction above.

## Delivery plan

This is an epic, not a single `jig run` request. Write self-contained child requests
before implementation. The following order is deliberately sequential because core
run state and publication behavior may overlap between changes.

| Stage | Deliverable                                                                    | Depends on |
| ----- | ------------------------------------------------------------------------------ | ---------- |
| 1     | Manual issue dispatch, App setup, result publication, partial-work draft PR    | None       |
| 2     | Ready-label discovery, dependencies, durable claims, capacity, reconciliation  | 1          |
| 3     | Existing-PR revisions, submitted-review batching, one-off commands             | 2          |
| 4     | Structured inline findings and full interruption/publication recovery coverage | 3          |
| 5     | Conflict detection and conflict revisions                                      | 3          |

Stage 1 must preserve findings at PR level; stage 4 adds accurate inline placement.
Every stage retains idempotency and sandbox boundaries. Split independent child work
by file ownership; when files overlap, state the landing dependency in both requests.

Technical design must settle the layout of the orchestration ref, the revision
command/API, configuration location and defaults, command grammar, the remaining App
permissions, and retry/timeout limit values. Those choices must satisfy this behavior
and the [architecture decisions](#architecture-decisions) without adding a hosted backend.
Stage 1 already stores publication receipts in orchestration state.
Stage 1 must also demonstrate installation in a repository without jig source. Stage 1
is in the code without the retrospective provenance and evidence records; child #3 and the evidence storage decision land before stage 2, and
child #5 before stage 4. Retrospective
analysis and proposal generation are delivered separately; they are not prerequisites
for picking up implementation issues.

Optional follow-ups, not first-release acceptance requirements: status/retry/cancel
commands, repository pause control, cost budgets, project-board integration, and fork
PR support. Cancellation and failure recovery at the Actions level are still required.

## Verification and done when

Small-work acceptance cases supplement the full workflow checks below:

- [ ] A bounded one-off comment executes as one revision slice without full feature planning or a new issue.
- [ ] Both short and planned revisions use the same verification, review, final-check, and attempt-limit behavior.
- [ ] Ambiguous scope produces a clarification outcome; already satisfied requests report no change without empty commits.
- [ ] An explicit conflict command works before automatic conflict detection is installed, including on a human-created same-repository PR.
- [ ] A conflict command integrates the actual captured target branch while using trusted default-branch execution configuration.
- [ ] Conflict review checks both sides' intended behavior; an uncertain resolution publishes nothing.
- [ ] A changed PR head, target head, or target branch detected before publication rejects the stale conflict result without force-pushing.

Implementation checks run from the repository root:

```sh
npm run validate
```

Add behavior tests at ports and real temporary Git repositories. Live GitHub checks
must be opt-in and use a disposable personal-account repository with the App installed.

- [ ] An eligible labeled issue produces exactly one implementation PR.
- [ ] Unmet, inaccessible, and cyclic dependencies block pickup with an explanation.
- [ ] Closing a jig issue without merging does not unblock dependent work; merging does.
- [ ] Concurrent scheduling attempts never exceed configured capacity or duplicate a claim.
- [ ] Implementations and revisions have separate limits: a full implementation queue does not delay a revision, and the reverse; waiting PRs consume no slot.
- [ ] Duplicate events and reruns produce no duplicate runs, PRs, or finding comments.
- [ ] A submitted changes-requested review produces one batch with all its feedback.
- [ ] Pending comments, approvals, and comment-only reviews do not trigger revisions.
- [ ] A human-created PR requires authorization for each review or standalone request.
- [ ] A previous mention never authorizes a subsequent review on that PR.
- [ ] Unauthorized commands, jig output, and fork PRs do not launch work.
- [ ] Feedback received during a revision waits for a subsequent pass.
- [ ] A concurrent contributor push is preserved and never force-overwritten.
- [ ] Exhausted work becomes a draft with outstanding findings; no-change failure creates no empty PR.
- [ ] Invalid inline locations fall back to PR comments without losing findings.
- [ ] Publication failure can recover without repeating implementation.
- [ ] Crashes around claim, dispatch, push, and publication recover without concurrent writers.
- [ ] Outcome handling distinguishes checkpoint pauses, success, blocked, and stuck despite zero exit codes.
- [ ] A personal-account installation runs end to end and ordinary PR CI is triggered.
- [ ] A second repository without jig source runs the same workflow using a pinned package.
- [ ] Two repositories retain independent queues, capacity, and run state, including when run IDs match.
- [ ] A self-hosted jig change never substitutes PR code for the pinned host orchestrator.
- [ ] An Actions run's evidence can be retrieved on another machine for retrospective analysis; missing evidence is explicit.
- [ ] Retrospective handoff requires no originating-worker write access to jig and does not automatically queue improvements.
- [ ] Tests and documentation cover setup, configuration, permissions, outcomes, and recovery.
- [ ] A push to the default branch that conflicts a jig-created PR queues exactly one conflict revision; an unknown mergeable state queues none.
- [ ] A conflict revision publishes a merge commit without a force-push, and only when the PR head is unchanged.
- [ ] A failed conflict revision leaves the PR branch unchanged and is not retried by later default-branch pushes.
- [ ] A conflicted PR that jig did not create gets a conflict revision only on an authorized command.
- [ ] Live check: GitHub accepts a push of a merge commit that carries default-branch workflow changes from an App without the workflows permission.
- [ ] Two schedulers that race for the last slot of one kind produce one claim; the loser starts no worker.
- [ ] A claim is not released while its Actions run is still active, whatever its age.
- [ ] A worker that lost its claim cannot change the PR branch after the replacement published.
- [ ] A run that changes `.github/workflows/**` publishes nothing and reports the restriction.
- [ ] A privileged job uses configuration, Dockerfile, and jig version from the trusted side when the PR head changes them.
- [ ] A rerun or duplicate event grants no new attempts; a newly applied label or new review does.
- [ ] Several revisions of one PR keep separate run IDs and run state.
- [ ] Core implementation and revision execution work with a local repository and local/fake ports, without GitHub metadata, credentials, an `origin` remote, or an Actions environment.
- [ ] Core execution returns commits, outcomes, findings, and evidence without creating PRs, comments, or external task state.
- [ ] GitHub claim, capacity, authorization, and publication decisions are tested in the integration; execution modules do not import that integration.
- [ ] Live check: a push to the orchestration ref starts no workflow, and GitHub refuses a workflow-file push from the App.

## Platform references

- [Native issue dependencies](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/creating-issue-dependencies)
- [Workflow events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)
- [Matrix concurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/run-job-variations)
- [App installation authentication](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation)
- [Triggering workflows from automation](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)

## Out of scope

- Implementing a filesystem orchestrator or a general orchestration plugin framework.
  Core execution independence from GitHub is in scope.
- Fork PRs. Events from fork PRs launch no work. No in-scope behavior depends on fork support.
- Dependencies in another repository. They block pickup with an explanation.
- Publishing workflow changes through this automation. Such a run is refused at publication.
- Automatic merge.
- Status, retry, and cancel commands; repository pause control; cost budgets;
  project-board integration. The label and review paths in
  [retry and attempt allowance](#retry-and-attempt-allowance) are the first-release retry path.

## Cleanup summary

- Three defaults marked "Proposed" (non-jig dependencies, ordering, authorization) are now first-release defaults.
- "Repair" and "revision" named one concept. The document now uses "revision"; "repair" remains only for jig's existing final-check repair.
- Added a Terms table. The repository has no `GLOSSARY.md`, `CONTEXT.md`, or ADR directory, and the feature is not implemented, so the terms and decisions stay in this document.
- "Jig-managed dependency" and "relevant target branch" were undefined. Defined: ready label or recorded implementation request; the default branch.
- Cross-repository dependencies were an open design decision. Resolved: not supported in the first release.
- `@jig` may be the login of an unrelated account. The handle is now a configured value with a setup warning.
- Retry had no first-release path, actor rule, snapshot rule, or allowance rule. Added the retry and attempt allowance section.
- `halted` covers both a checkpoint pause and a wait for merge. The existing `phase` field in the outcome artifact tells them apart; added the resume path.
- `mergeMode: auto` conflicted with "no automatic merge". Runs started by this automation never merge.
- "Choose the storage mechanism during technical design" conflicted with the accepted state decision. Replaced; the technical-design list now names only what remains open.
- Added acceptance checks for the accepted decisions and the two platform assumptions.
- Second review pass found no new load-bearing issue. It resolved these:
  - A request has exactly one run; a claim records the run attempt as well as the run.
  - The run store for automated runs was unstated. They always use `git-remote`.
  - Revision run branches would accumulate on `origin`. Added the deletion rule.
  - A command inside a review that does not request changes was ambiguous. It is a standalone command.
  - "Current PR head" and "captured PR head" named one thing. Now "captured".
  - Registry authentication for the pinned jig install and agent login caches on runners are unknown facts. Setup documentation must state them.
- Third pass covered "Installation in other repositories" and "Retrospective integration boundary". No new load-bearing issue. Corrected the `halted` statement and the landing order of the retrospective children.
- The retry rules were accepted by the author's instruction to apply the recommended behavior (2026-11-14).
- Fourth pass covered the new execution-engine boundary:
  - A run without merge had no end state. Superseded by the user (2026-12-12): every finished run ends `done`, merged or not.
  - The revision model mixed engine rules and GitHub rules. Split; the engine rules use "starting commit", not "PR head".
  - "Execution engine", "integration", "execution request", and "execution mode" were used without definition. Added to Terms.
  - "It does not copy run state" had an unclear subject. Reworded.
  - Liveness for retrospectives: the integration supplies claim state through an adapter.
- Fifth pass, on the author's question (2026-11-14): one shared worker limit let long implementations delay a revision that a reviewer waits for. Replaced with separate queues and separate limits (`maxConcurrentImplementations`, `maxConcurrentRevisions`). The priority-with-aging rule is removed; each queue starts its oldest request first.
- Sixth pass, on the author's request (2026-11-14): added conflict resolution. GitHub has no conflict event, so the scheduling pass detects conflicts after a push to the default branch. jig merges and never rebases. A failed conflict revision is not retried automatically. One platform fact is unverified and listed as a live check: whether an App without the workflows permission can push a merge commit that carries workflow changes already on the default branch.
