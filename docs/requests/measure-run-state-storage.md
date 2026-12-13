# Measure how large saved run state grows and what saving it costs

Treat this request as self-contained. Everything needed is below; do not assume access to
a planning conversation, another request or an issue.

**Order:** this lands after the change that records each agent call in run state. If
`runStateSchema` in `src/domain/run-state.ts` has no agent-call records, stop and say so.

## What

A repeatable measurement shows how large a long run's saved state becomes and how much
each save costs when the run is pushed to the remote run store. It reports pass or fail
against fixed limits.

## Why

jig keeps a run's evidence in its saved state: every agent call now, and soon every review
finding and every verify attempt with an output tail. The whole state is written on every
save, and the `git-remote` store pushes it as a new commit each time. Before more evidence
is added, we need to know that a long run stays small enough to save and push quickly. If
it does not, the plan to keep evidence in run state is reviewed again.

## Context — read this first

jig is a Node/TypeScript CLI. Domain rules and zod schemas live in `src/domain/`, the
engine in `src/flow/engine.ts`, run stores in `src/adapters/run-store/` and
`src/adapters/local-store/`. Specs sit beside their code and use ports and fakes. Read the
rules in `.claude/rules/` that cover the files you change before editing.

- `runStateSchema` in `src/domain/run-state.ts` is the saved state. Slices
  (`src/domain/slice.ts`) carry counters, review feedback and the last verification with an
  output tail of up to `DIAGNOSTIC_OUTPUT_TAIL` (3000) characters
  (`src/domain/diagnostics.ts`).
- The engine saves after each step, when a step blocks the run, when a run leaves a pause,
  and once at the start of an invocation.
- The `git-remote` store (`src/adapters/run-store/git-remote-run-store.ts`) commits the whole
  state to `refs/jig/<runId>` and pushes it with a lease. The largest state saved in this
  repository so far is about 180 KB, at save 46.
- The limits on attempts are in `src/domain/settings.ts`: `reviewCycleCap` (default 3),
  `HOOK_FAILURE_CAP` 3, `VERIFICATION_FAILURE_CAP` 3, `EMPTY_ATTEMPT_CAP` 2, `RULE_FIX_CAP` 2.

## Target

Add a script under `scripts/` (run with `npx tsx`) that:

- builds a synthetic run state with 20 slices, each reaching every attempt limit, and
  payloads at their limits: each review round with 10 findings of 500 characters, each
  verify attempt with a 3000-character output tail, and one agent-call record per agent
  invocation those rounds imply;
- saves it through the real local store and through the real `git-remote` store into a
  temporary bare repository, once for every save the engine would make on such a run;
- reports the largest snapshot, the total bytes pushed for the run, and the slowest and
  median time of one remote save;
- exits nonzero when a pass limit is exceeded.

The pass limits are: largest snapshot 2 MB, total bytes pushed 50 MB, slowest remote save
2 seconds on a local bare repository. Put them in one place in the script with a JSDoc
naming them as the limits the evidence design must meet.

Findings and verify attempts are not structured in run state yet. Build them as the shapes
described above, in the script only; do not change domain schemas.

## Don't undo these

- The script changes no production code and adds no dependency.
- It never pushes to a real remote; use a temporary bare repository and remove it.

## How to work

```sh
npx tsx scripts/measure-run-state-storage.ts
npm run validate -- --skip test:mutation
```

Run both from the repository root. Do not run bare `npm run validate`; mutation testing
takes over 20 minutes.

## Done when

- [ ] the script prints the largest snapshot, total bytes pushed and remote save times,
      and pass or fail per limit
- [ ] the pull request states the measured values
- [ ] `npm run validate -- --skip test:mutation` passes from the repository root
