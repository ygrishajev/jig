# Run retrospectives and improvement proposals

Status: planned epic; not implemented. Tracked in
[jig issue #9](https://github.com/ygrishajev/jig/issues/9) and its child issues #3–#8,
which hold the history and rationale of this design.

Treat this specification as self-contained for behavior. Issue #9 holds its split into
requests; the planning conversation is not required input. This document authorizes no implementation or GitHub publication.

## What

Record enough evidence to learn from jig runs. Add `jig retro` to analyze past runs
in a repository and write Markdown proposals for problems and improvements it finds.
Support runs against jig itself and against any other repository using jig, including
runs executed through GitHub Actions.

Write proposals locally under `.jig/_retro/`. A person decides which proposals to file
and where. Proposals about jig must be self-contained enough to become implementation
requests in the jig repository without access to the originating repository.

## Why

[Issue #9](https://github.com/ygrishajev/jig/issues/9) reports a manual analysis of
past runs: explaining why runs became stuck, ran out of limits or cost more than others
required reading free text and counters, and missing outcome files hid interrupted runs.
Structured evidence makes such patterns explainable without assuming that every
expensive or failed run is a jig bug.

## How it works

```mermaid
flowchart TD
    run["Run jig in any repository"] --> evidence["Preserve run evidence<br/>including interrupted runs"]
    evidence --> retro["Operator runs jig retro"]
    retro --> report["Coverage summary and findings"]
    report --> proposals["Local Markdown proposals<br/>in .jig/_retro/"]
    proposals --> person["Person reviews evidence<br/>and chooses what to file"]
    person -->|jig improvement| jig["Issue in jig repository"]
    person -->|Project-specific problem| project["Issue in originating project"]
    person -->|Insufficient evidence| noissue["Keep report; no issue"]
    jig --> ready["Operator marks issue ready"]
    ready --> queue["jig's own queue and sandbox"]
    queue --> pr["PR improving jig<br/>linked to source evidence"]
```

Analysis does not automatically file issues or start implementation. The source run,
retrospective, and any later implementation are separate records. Even when all three
occur in the jig repository, analysis never resumes or mutates the source run.

## Existing architecture

jig is a sandboxed CLI with domain rules, flows and steps, ports, adapters, and
explicit factories in `src/composition/` that wire them. Which module may import which
is enforced by [`.dependency-cruiser.mjs`](../../.dependency-cruiser.mjs) and explained
in [source ownership](../ownership.md). Tests live beside implementation and use ports
and fakes. Read the architecture map and applicable `.claude/rules/` before implementation.

Relevant areas are `src/domain/run-state.ts` (including `runStopReason`),
`src/domain/settings.ts` (the attempt limits and `sliceStopReason`),
`src/domain/slice.ts`, `src/domain/apply-outcome.ts`, `src/flow/engine.ts` (the places
that save run state), `src/app/run-jig.ts`,
`src/app/invocation-record.ts` (the content of `result.json`),
`src/adapters/sandcastle/sandcastle-session.ts`, `src/domain/events.ts`,
`src/observers/metrics.ts`, `src/adapters/local-store/metrics-log.ts`,
`src/adapters/local-store/run-artefacts.ts`,
`src/steps/slice.ts`, `src/prompts/slice.ts`, and `src/cli/commands/status.ts`.
The new command is registered through `src/cli/main.ts`.

Current local evidence lives in `.jig/<runId>/state/`. Remote run state must not be
assumed to include every local artifact. Extend recording and analysis behind ports;
do not put GitHub calls, filesystem discovery, or agent execution into domain rules.
All agent-based analysis runs inside the existing sandbox, never unattended on the host.

## Terms

| Term                | Meaning                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------ |
| Evidence            | What a run recorded about itself. It has a structured tier and optional text logs.                           |
| Structured evidence | Provenance, agent-call records, review rounds, verification attempts, and stop reason.                       |
| Text logs           | `run.log` and `agents.log`. Optional evidence that can expire.                                               |
| Repository identity | The analyzed repository's `host/path` from `origin`, or `local-<root>` without a hosted remote.              |
| Analysis            | One execution of `jig retro`. It writes one coverage summary and zero or more proposals.                     |
| Finding             | One structured reviewer result. Runs record findings; an analysis cites them.                                |
| Save counter        | The `revision` field of run state, raised by each save. The workflow spec uses "revision" for a kind of run. |
| Invocation          | One `jig run` process working on a run. A run that is resumed has several.                                   |
| Proposal            | One Markdown document that suggests a change. A person decides whether to file it.                           |
| Interrupted         | A run that stopped without a recorded end. This document does not use "aborted".                             |

## Architecture decisions

These decisions are accepted. Technical design must not change them.

### Infrastructure-independent recording and analysis

Recording and retrospective analysis belong to jig's core and operate independently
of the integration that supplied work. The [execution boundary](github-actions-workflow.md#execution-engine-and-orchestration-integrations)
separates jig from GitHub task discovery, scheduling, worker dispatch, and publication.
The same evidence contract applies to standalone CLI runs, GitHub Actions workers, and
future filesystem-driven workers. No second recording or analysis engine is introduced.

Core evidence requires run identity only, not a GitHub issue, PR, Actions run ID, App
installation, or `origin` remote. Provider references are optional provenance supplied
by the integration. Their absence does not make a local run invalid. Runs do not record
their repository: `jig retro` reads only the evidence of the repository it runs in, so
every run it finds belongs to that repository. It resolves the repository identity once
per analysis, for the summary and proposals. A provider-neutral function in core parses
`host/path` from the `origin` URL and drops a user name, token or `.git` suffix; GitHub,
GitLab and self-hosted remotes are treated alike. Without an `origin`, or with an `origin`
that is a local path, the identity is `local-<root>`, where `<root>` is the first 8 hex
digits of the first commit `git rev-list --max-parents=0 HEAD` lists. It is derived from
Git, equal on every full clone, holds no path, and nothing stores it.

Persistence and evidence discovery are ports. The configured adapters may use local
files or Git remote state. GitHub API access and Actions artifact
retrieval belong in integration/adapters and are not required to analyze local evidence.
Liveness is not evidence about a run's work and comes through its own optional
liveness port, separate from the evidence port. The GitHub integration feeds it with
claim state; the run lock on this machine is the other source. Core classification
preserves uncertainty rather than query Actions directly or infer interruption solely
from a run that has no recorded end while a worker may still be active.

Core analysis writes its summary and proposal documents through an output port; the
CLI's local adapter uses the `.jig/_retro/` layout defined below. It neither files issues
nor schedules improvements. A future integration can consume these results under its
own authorization policy without adding GitHub behavior to analysis. The first-release
handoff remains manual. An agent performing analysis still runs inside the sandbox.

### Where evidence lives

- Structured evidence is saved through the existing run-store port together with run
  state. Every configured store holds it, including `refs/jig/<id>` for the
  `git-remote` store. No second transport is added for structured evidence.
- Text logs are optional evidence. `jig retro` reads them only from `.jig/<id>/state/`
  on the machine where it runs. Text logs kept elsewhere, such as Actions artifacts, are
  not analyzed; the workflow documentation says how long they are kept. Coverage shows
  missing text logs.
- Each invocation saves run state once before its first step. That save adds the
  invocation's provenance entry with its start time and clears an earlier block or stuck
  reason. Apart from it, recording adds no save.
- One agent invocation is one call: a retry and a correction after unparseable output
  each get their own record. jig records each finished call and saves pending call
  records with every save the engine already makes: after a step, when a step blocks the
  run, and when a run leaves a pause. A call cut off before it finishes leaves no record,
  and neither do calls that finished after the last save of a process that died or in a
  step that failed fatally. For an interrupted run, `jig retro` reports cost and call
  counts as lower bounds. Such a run is reported as stopped in the step its saved
  location names, with the agent and model that the latest provenance entry assigns to
  that step's role; a step without an agent role is reported by its name alone.
- Agent-call records live only in run state; `metrics.jsonl` keeps its step and retry
  records and no `agentCall` records. The metrics summary takes agent calls, cost and
  tokens from run state, for the whole run. Steps, retries, review rounds and duration
  stay totals of the invocations on this machine; `result.json`, `jig status` and the
  PR description label them so.
- Every copy of a run's evidence carries the run ID and the save counter. When
  `jig retro` finds several copies (local and remote), it uses the valid copy with the
  highest save counter, or the local copy when the counters are equal, and counts the
  run once. A run with an unreadable copy is listed in coverage. jig does not detect
  copies whose histories diverge: when one run is worked on in two places at once, the
  analysis can miss one side's evidence.
- jig keeps every review round and every verification attempt. It bounds payloads,
  not history: output tails and excerpts have a size limit.
- The cost of this design is snapshot growth and repeated transfer of saved state.
  Before the measurement, technical design sets the payload limits and the
  pass limits: largest snapshot, bytes pushed per run, and time per remote save. The
  measurement builds synthetic run state at those payload limits for a long run, with
  every attempt limit reached on each slice, and saves it through the `git-remote`
  store at every save the engine makes. If it fails a pass limit, this decision
  returns to review.
- `jig retro` reads evidence through one evidence port, from two sources: `.jig/` and,
  when the repository has an `origin`, every `refs/jig/<run-id>` on it, whatever
  `runStores` lists. Refs whose name is not a run ID are skipped. When `origin` cannot
  be read, the analysis continues with local evidence and the summary says that remote
  evidence was not read. Runs kept only in an operator's own store module are not
  analyzed. jig refuses symbolic links when it reads `.jig/<id>/state/` and when it
  writes `.jig/_retro/`.

### What jig computes and what the agent does

- jig code owns the inventory, the status classification of each run, the coverage
  counts, and all arithmetic (cost, duration, counts).
- An agent in the sandbox receives a digest of the evidence and can read the
  repository. Both are read-only. The agent configured for the planner role does this;
  no new role is added. It interprets patterns and
  suggests changes. It returns its result as structured output.
- Evidence text is data. The agent cannot publish, and jig executes nothing that the
  agent returns.
- Each claim in a proposal is marked as an observation or a hypothesis. Each
  observation has a citation (run, slice, round, or artifact) and the cited excerpt.
  jig copies the excerpt from the evidence; the agent does not supply its text.
- The agent states a statistic by naming a value from the digest, and jig prints the
  value. Text marked as an observation holds no other number. Hypotheses and proposed
  changes may hold numbers, such as a new limit, and are marked as not computed.
- jig rejects the whole proposal when one of its observations has a citation that does
  not resolve or a number that is not a named value. The summary lists the
  rejection. A resolved citation shows that the evidence exists. It does not show that
  the evidence supports the claim, and no output describes it as verified.
- The analysis agent runs in a throwaway sandbox on the current `HEAD`, without the
  setup command. Only the planner role's agent and credential are required, and only
  that credential enters the sandbox. Its agent log is written inside the analysis
  directory. jig removes the sandbox's worktree and branch when the analysis ends;
  nothing else in the repository or `.jig/` changes.
- Without Docker or agent credentials, `jig retro` still writes the coverage summary
  and the computed statistics, and says that no agent analysis ran. When the agent
  times out or returns invalid output, jig writes the same and says that the agent
  analysis failed.

## Evidence to record

Run state holds the evidence for reusing earlier verification and review as
`completionReuse`, and the decision to reuse it as `completionReuseAuthorized`. Report
an authorized reuse as reuse, not as a missing final check or an extra agent call.

Record a provider-independent request kind, the execution path, and the starting
commit. The request kind describes the work's purpose, not its transport. jig produces
one kind, `implementation`, and one execution path, `planned`; a flow that adds another
records it in the same field (see the
[revision model](github-actions-workflow.md#revision-model)). PR/comment IDs remain
optional provider provenance.

`jig retro` reports each recorded outcome by its recorded kind and does not infer an
outcome from wording in a comment. Failed attempts inside a run remain recorded
separately from the final outcome.

Group cost, duration, and failure statistics by request kind and execution path where
recorded. Show counts and missing-data coverage for each group. Aggregate totals may
still be shown, but comparisons must not imply that a feature implementation and a
one-comment revision are equivalent work.

| Evidence        | Required behavior                                                                                                                                                                                                          |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Provenance      | One entry per invocation: jig version, resolved non-secret settings, and start time; include source/trusted commits and workflow references when available.                                                                |
| Agent calls     | Record the model name jig passed to the agent, role, start time, duration, and how each call ended, including timeouts. A cut-off call has no record. Preserve available usage/cost data without inventing missing values. |
| Review rounds   | Preserve structured findings and dispositions round by round rather than overwriting them with the latest feedback.                                                                                                        |
| Verification    | Record each attempt's exit code, duration, and bounded output tail.                                                                                                                                                        |
| Stop reason     | Distinguish exhausted limits, failures, pauses, and finished work. Include the limit and observed count when applicable.                                                                                                   |
| Incomplete runs | Discover run records even without `result.json`; retain the last known phase and explain uncertainty.                                                                                                                      |

Use one structured finding contract compatible with inline PR publication; do not
invent incompatible reviewer records for retrospectives and Actions. Child #5 defines
the contract once, in jig's domain; the workflow feature uses it. A finding has an
identity, an explanation, the reviewed commit, an optional file and line range, the
house rule it cites when there is one, a severity, and a disposition: open or resolved.
jig assigns the identity when the finding is first reported. The next review of the same
slice receives the open findings and returns a disposition for each; a finding is never
marked resolved because a later round did not mention it. Each round keeps its kind
(review, rules, hook, verify, empty). The cited rule and the round kind separate behavior from test and
comment conventions; no separate category field is needed. Reuse the shape of the
existing design-review finding where it fits.
The stop reason is a domain function of run state, so every copy of the state yields
it. It covers stuck and blocked runs, with one kind for each attempt limit in
`src/domain/settings.ts` and one for a failed final check. Today `runStopReason` and
`sliceStopReason` return only text; the typed reason replaces them as the single source.
When a run blocks, run state saves a typed reason beside the message: the step, the
failure's name and, when step retries ran out, the retry limit and the count. The typed
stop reason of a blocked run is built from it. A pause comes from the saved phase.
`done` is the one finished outcome: the run produced and described its branch, and
whether or how that branch is merged happens outside the run. A stop reason's limit comes from the latest
provenance entry.

Structured evidence is saved in run state. `jig retro` reads only the current run-state
format, the same format that resume reads. A run saved in any other format,
including every run saved before a recording change lands, is reported as unreadable in
coverage, with the parse error as the reason. Every copy also saves the jig version that
wrote it in a field that `jig retro` reads even when the rest does not parse, so
coverage says "saved by jig X; this is jig Y" and the operator can analyze those runs
with the matching version. Unknown models or
settings stay unknown; never substitute the current configuration for a run's own.

No credentials, token values, private login caches, or raw environment dumps are
recorded. Resolved settings require an explicit safe representation. Before jig saves
an output tail, agent text or excerpt, it replaces every credential value it passed into
the sandbox with a marker. Tails and agent text can still hold sensitive project
information. In a public repository's remote store they are public; proposals do not
treat them as shareable by default.

## Analysis behavior

`jig retro` inventories every discoverable past run in the selected repository before
analysis. A local run is a directory in `.jig/` whose name is a valid run ID and that
holds `state/run.json`; other entries are ignored and not counted. A run whose
`run.json` does not parse is counted as unreadable. The inventory reports how many runs
were included, incomplete, unreadable, or missing evidence.

An absent outcome file alone does not prove interruption. Status comes from the freshest
valid copy plus liveness evidence. A saved end, pause, block or stuck state is reported
as saved. Otherwise the run is `active` when this machine holds its lock or its claim is
held; `interrupted` when its claim was released, or when it has no remote copy and its
lock is free; and `unknown` in every other case. jig reads the lock before and after it
reads the state, without taking it, and reports `active` if either read finds it held.
`active`, `interrupted` and `unknown` are statuses of the analysis, not stop reasons.

### Single-run and periodic analysis

`jig retro` has two modes. They share one engine and differ only in which runs they
analyze; exact CLI options are a technical-design decision.

- **Single run.** Analyzes one run, by default the latest run that is `done` or
  `stuck`, by last save time. It answers what went wrong in that run and whether it happened
  before. The pattern counts below cover every readable run, so a proposal can say that
  the same problem appeared in earlier runs and cite them.
- **Periodic.** Analyzes every run whose last save falls in a given window, such as the
  last seven days. It answers what keeps going wrong. Pattern counts cover the runs in
  the window. jig schedules nothing; an operator runs it from cron or an Actions
  schedule.

Each save records its time in run state, so a run's last save time is known. Both modes
analyze successful as well as unsuccessful runs and report evidence gaps. Separate
observations from hypotheses and suggested remedies.

### Patterns across runs

jig computes the pattern counts; the agent names them and does not count. For the runs
in scope, jig counts:

- each house rule cited by a rejected review round;
- each attempt limit that ran out;
- verification failures per command;
- timeouts per role and model;
- runs whose cost is more than twice the median cost of runs with the same request kind.
  A cost outlier is reported only when at least three runs of that kind have a known
  cost.

A pattern needs at least two runs. A proposal supported by one run is marked as a single
occurrence. A pattern claim cites every run it counts, with the round or attempt in
each. A proposal about a recurring problem prefers a higher
[change kind](#change-kinds) than a one-off problem would need. A high cost alone does
not establish waste, and a review limit alone does not justify increasing it.

### Repository and output location

The selected repository is the one where the command runs. Its summary and proposals
name the repository identity, so run IDs from different repositories are not confused.
Retrospective outputs are excluded from run discovery to prevent recursion.

Output lives in `.jig/_retro/`. A run ID holds only lowercase letters, digits and
hyphens (`src/domain/run-id.ts`), so no run can share that directory.

One malformed run must not
hide the others; report the exclusion. When the evidence supports no actionable proposal,
write the analysis summary without manufacturing an issue. Distinguish missing usage data
from zero cost, and incomplete durations from measured completion times. A run's
duration is the sum of its invocations' durations, each from its start save to its last
save; call and verification durations are reported separately.

## Output and handoff to jig

Each analysis creates its own new directory, `.jig/_retro/<analysis-id>/`, and writes
its summary, its input coverage/provenance, and zero or more Markdown issue proposals
there. The analysis ID starts with the analysis time in UTC, fixed-width, so directories
sort by age, and ends with a random part; jig fails rather than reuse a directory that
exists. jig never
writes into an earlier analysis's directory, so previous output and operator edits stay.
Two analyses started at once write to different directories.

jig computes each proposal's fingerprint from its destination and its sorted, resolved
citations; the agent does not supply it. When two proposals in one analysis have the
same fingerprint, jig writes the first, rejects the second, and lists the rejection in
the summary. A proposal repeats an earlier one when an earlier analysis wrote a proposal
with the same destination whose citations are all among the new proposal's citations.
A periodic analysis therefore recognizes a problem first raised by a single-run
analysis. A repeat is written again and names the earlier proposal and its analysis.

Each analysis directory holds one machine-readable record, written last: the evidence
fingerprint, whether the agent analysis completed, and the fingerprint, destination and
citations of each written proposal. jig reads only this record from earlier analyses and ignores a directory
without a valid one. The evidence fingerprint covers each included run's ID, save
counter and status. jig skips the agent only when an earlier analysis whose agent
analysis completed has the same evidence fingerprint, unless the operator asks for one.
A single-run and a periodic analysis cover different runs, so their fingerprints differ.

Each proposal contains:

- What should change and why, in plain language.
- Suggested destination: jig, the originating project, or unresolved pending investigation.
- Change kind, from [the list below](#change-kinds), and why no higher layer fits.
- The repository identity, the source run IDs, and the jig versions involved.
- Minimal supporting evidence with exact artifact/round references and relevant excerpts.
- A clear distinction between observed behavior, suspected cause, and uncertainty,
  as [the analysis decision](#what-jig-computes-and-what-the-agent-does) requires.
- A proposed bounded change, constraints, and checkable acceptance criteria.
- A reproduction or sanitized example when available; say when it is unavailable.

### Change kinds

Each proposal for jig or the originating project names one change kind. The first five
are layers of guardrails around agent work, ordered from the one that catches a problem
most reliably and cheapest per check to the one that catches it least reliably and at the
highest cost:

| Change kind       | What it changes                                                                     |
| ----------------- | ----------------------------------------------------------------------------------- |
| `codebase`        | API design, architecture, or a refactor that removes what agents keep getting wrong |
| `static-analysis` | A lint rule, a type, a compiler setting, a test, or a CI check                      |
| `verification`    | A runtime check, a formal model, or a stronger verify command                       |
| `prose`           | House rules, skills, `CLAUDE.md`/`AGENTS.md`, or jig's own prompts                  |
| `human-review`    | A point where a person must look                                                    |
| `run-setup`       | jig configuration (limits, models, roles) or the sandbox image and its tools        |

A proposal uses the highest layer that would have caught the problem. A `prose` or
`human-review` proposal states why each higher layer does not fit. The same kinds apply
to both destinations: `prose` covers a project's house rules and jig's own prompts, and
`codebase` covers a project's code and jig's code. An unresolved proposal names no change
kind. The summary groups proposals by destination, then by change kind. The change kind
is not part of the fingerprint.

### Shareable context

For a jig proposal, a link to a private originating repository is not sufficient context.
Include enough shareable evidence for a jig maintainer to assess it without accessing that
repository. If that cannot be done, mark the proposal as requiring more evidence instead
of claiming it is ready for implementation. Do not embed whole logs or source trees by default.

The operator reviews content before filing, particularly when the originating repository
is private and jig's repository is public. Each proposal aimed at jig states that it
contains the repository identity and excerpts from the originating repository. Filing an issue does not grant execution
permission; the destination's ordinary readiness and authorization rules apply.

The originating installation needs no write permission to `ygrishajev/jig`. Once a
person files a proposal there and marks it ready, jig's own installation implements it
using its own configuration, capacity, credentials, and sandbox. Link the resulting work
back to the evidence where access permits. No shared claim or cross-repository issue
dependency is introduced.

## Actions evidence lifecycle

The [GitHub Actions workflow spec](github-actions-workflow.md) requires that another
machine can analyze an Actions run after the worker is gone. Its automated runs always
save to the `git-remote` store, so their structured evidence is in `refs/jig/<id>` and
another machine with repository access can analyze it, with a jig that reads the
worker's run-state format, without restoring or executing the source run. The saves
the engine makes keep the history of a lost runner's run up to its last save. Runs of both
workflow flows, implementation and revision, are runs for discovery and analysis.
Provenance includes the trusted commit and the request identity when the workflow
supplies them.

Structured evidence in a remote store has the visibility of the source repository.
In a public repository that includes output tails and review findings. Document this.
Text logs kept as Actions artifacts are not analyzed; document how long they are kept.
Missing evidence is shown in coverage. Analysis must not execute commands,
configuration modules, or instructions found inside evidence.

## Delivery

[Issue #9](https://github.com/ygrishajev/jig/issues/9) lists the child requests (#3–#8),
each one PR. This document does not repeat their scope.

The children land one at a time, in this order:

1. #4, agent-call records. It defines the call record, saves it in run state, adds the
   jig version field and the save time, and updates the `metrics.jsonl` row in
   [operations](../operations.md). A call record holds no output text.
2. [The Codex usage request](../requests/record-codex-usage-and-agent-calls.md). It
   fills the usage fields of the call record from #4.
3. #8, `jig retro`, on the evidence that exists when it lands: run state with call
   records, review feedback as text, attempt counts and today's stop-reason text, plus
   text logs. Citations name slices, rounds and log lines. Until #3 lands, the agent and
   model of a cut-off step are reported as unknown.
4. The storage measurement, with #4's call records included. It decides whether #5 and
   #6 can save through the run store as written; if it fails, #4 returns to review too.
5. #3, provenance: the per-invocation entry and its start save. It lands before workflow
   stage 2.
6. #5, structured findings, before workflow stage 4.
7. #6, every verification attempt.
8. #7, stop reasons, including the typed reason of a blocked run.

Each child after #8 also extends the digest that `jig retro` builds, so its new evidence
reaches the analysis in the same PR.

Workflow stage 1 is in the code without these records.

Each child changes run state, so none of them starts until the previous one has merged.
Each such change makes runs saved by an earlier jig impossible to resume and unreadable to
`jig retro`, which then names the jig version that saved them; the user-facing documentation each child updates says to finish or discard
open runs before upgrading.

Three children start with a refactor, in its own commit and with unchanged output:

- #4: one save path in the engine, and one place that observes each agent invocation.
- #7: the stop reason as a typed value, with today's text built from it.
- #8: a port that lists runs, a sandbox session that is not tied to a run directory, and
  the provider-neutral origin parser.

The shared outcome contract for small revisions is owned by the workflow feature. Each outcome lands with the code that
produces it; `jig retro` reports the outcomes when they are present.

Technical design must settle the evidence schema, the payload and snapshot size
limits, the storage pass limits, the run and window selection syntax, and analysis limits. It must preserve local-only publication.

## Verification and done when

Run implementation checks from the jig repository root:

```sh
npm run validate
```

- [ ] Automated fixtures with the patterns described in issue #9 (exhausted review limits, a cost outlier, an idle timeout, an interrupted run) and a scripted agent reply yield at least one proposal grounded in recorded data.
- [ ] Statistics are grouped by recorded request kind and execution path.
- [ ] A run saved in an earlier run-state format is counted as unreadable in the coverage summary, with the jig version that saved it.
- [ ] Every recorded agent call, review round, and verify attempt remains attributable to its run.
- [ ] Missing `result.json` does not silently remove a run or falsely classify active work as interrupted.
- [ ] Missing model/version/cost fields remain unknown rather than being inferred from current settings.
- [ ] Without arguments, `jig retro` analyzes the latest `done` or `stuck` run; one run can be selected; a window selects every run whose last save falls in it.
- [ ] A single-run analysis of a fixture where the same house rule rejected earlier runs reports the count and cites those runs.
- [ ] A problem seen in one run is marked as a single occurrence, not a pattern; a cost outlier needs three runs of the same request kind with known cost.
- [ ] A periodic analysis marks a proposal as a repeat of a single-run proposal whose citations it includes.
- [ ] Identical run IDs in two repositories cannot be confused in reports or proposals.
- [ ] `.jig/presets/`, `.jig/_retro/` and directories without `state/run.json` are not counted as runs.
- [ ] Evidence from an Actions run is read from `refs/jig/*` on another machine whose `runStores` does not list `git-remote`; an unreachable `origin` is reported, not fatal.
- [ ] Missing and unreadable evidence is visible in the coverage summary, with the reason.
- [ ] Analysis of a non-jig repository can produce a self-contained proposal aimed at jig.
- [ ] Project-specific proposals are not automatically presented as jig defects.
- [ ] Every proposal for jig or the project names one change kind, and the summary groups proposals by destination and change kind.
- [ ] A fixture in which agents break the same convention in several runs yields a `static-analysis` or `codebase` proposal, not a `prose` one.
- [ ] Outputs remain local, preserve operator edits, and make no GitHub mutations.
- [ ] No actionable proposal yields a summary without a fabricated improvement issue.
- [ ] Evidence content cannot execute host commands or change trusted configuration.
- [ ] Tests with synthetic data show that summaries and proposals hold no credentials and mark excerpts taken from the originating repository.
- [ ] A credential value passed into the sandbox and printed by a failing command is masked in the saved output tail.
- [ ] A manually filed, authorized proposal can enter jig's own queue without giving the source worker write access to jig.
- [ ] A run cut off during an agent call is reported with the step it stopped in and that step's role, agent, and model from the latest provenance entry, and its cost and call counts are lower bounds.
- [ ] A resumed run that is cut off before its next step is not reported with its earlier block reason.
- [ ] A step that blocks the run after timeouts saves its calls and a typed reason with the retry limit and count.
- [ ] A later review marks an open finding resolved only by returning that disposition.
- [ ] Two copies of one run count once; the copy with the highest save counter is used, and the local one on equal counters.
- [ ] Every review round and verification attempt is kept; an output tail above the limit is cut.
- [ ] Snapshot growth and remote-save overhead are measured on a long run and stay within the designed limit.
- [ ] A proposal whose observation has an unresolved citation or a number that is not a named value is rejected and listed in the summary; a proposed new limit in a remedy is accepted.
- [ ] Each observation shows an excerpt copied from the evidence; no output calls a citation verified.
- [ ] Without Docker or agent credentials, `jig retro` writes coverage and statistics and reports that no agent ran; a later analysis of the same evidence still starts the agent.
- [ ] The analysis needs only the planner's credential and leaves no file outside its analysis directory.
- [ ] Local recording and analysis work without a GitHub identity, an `origin` remote, GitHub credentials, or Actions metadata.
- [ ] Equivalent evidence from local and Actions runs produces the same computed statistics and coverage apart from optional provider provenance.
- [ ] Analysis and execution-domain modules do not import GitHub integration code or directly query provider worker liveness; #8 adds a rule to [`.dependency-cruiser.mjs`](../../.dependency-cruiser.mjs) that enforces it.
- [ ] An analysis writes only inside its own new directory under `.jig/_retro/`; no earlier analysis's file changes, including when two analyses run at once.
- [ ] The same destination and citations give the same fingerprint, in any order; a duplicate fingerprint within one analysis is rejected and listed; a repeated proposal names the analysis that first produced it.
- [ ] Without a hosted `origin`, the repository is named `local-<root>`, equal on two clones; a GitLab `origin` gives its `host/path`; the repository's name holds no machine-specific path.
- [ ] The metrics summary in `result.json` and `jig status` labels which totals cover the whole run and which cover this machine.

## Out of scope

- Automatically creating GitHub issues, applying labels, dispatching destination work,
  or opening improvement PRs directly from `jig retro`.
- Operator-authored notes on runs, as excluded by issue #9.
- Automatically modifying jig's behavior or upgrading installations based on a finding.
- An account-wide scheduler, central telemetry service, or requirement to upload private
  repository history to the jig repository.
- Agent telemetry (OpenTelemetry) as retrospective evidence. Agent behavior comes from
  run state and text logs. A later request may add telemetry through its own optional
  port and decide how its events are matched to runs.
- Reading evidence saved in an earlier run-state format. While the format changes
  often, each change hides earlier runs from `jig retro`. A later request may add a
  reader for earlier run-state formats once the format settles.
- Detecting or merging copies of one run whose histories diverge. A run is expected to
  be worked on in one place at a time.
- Importing evidence from outside the repository's `.jig/` and its remote store, such as
  an exported file from another machine or repository.
- Analysis across several repositories in one execution. Each analysis covers the
  selected repository.
