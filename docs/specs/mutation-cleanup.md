# Mutation-testing cleanup

Status: planned epic; not implemented. Tracked in
[jig issue #137](https://github.com/ygrishajev/jig/issues/137) and its sub-issues, which hold the
history and rationale of this design.

Each `---` section below is the text of one GitHub issue. Sections name sub-issues by letter:

| Letter | Issue | Letter | Issue |
| ------ | ----- | ------ | ----- |
| A      | #126  | G      | #132  |
| B      | #127  | H      | #133  |
| C      | #128  | I      | #134  |
| D      | #129  | J      | #135  |
| E      | #130  | K      | #136  |
| F      | #131  | Epic   | #137  |

#112 (the redundant-test command) is part of the epic and keeps its own text. Baseline: the
mutation run of 2026-12-14. This document authorizes no implementation.

---

# EPIC: Make mutation results trustworthy, then answer every surviving mutant

## What

Mutation testing tells us which broken versions of the code the tests let through. Today the
report is noisy and partly blind, so the real gaps are hard to see. This epic first makes the
report trustworthy, then goes through every surviving mutant area by area, and finally makes
whole-suite reruns fast enough to run often.

## Why

A survivor is a question: either a test is missing, the code has a part nothing depends on, or the
change makes no observable difference. Answering each one, instead of raising a number, gives tests
that pin real behaviour and code with no dead parts.

## Baseline (2026-12-14)

| Measure       | Count |
| ------------- | ----: |
| Score         | 76.54 |
| Killed        |  5257 |
| Timeout       |   230 |
| Survived      |  1176 |
| No coverage   |   506 |
| Runtime error |     9 |

Of the survivors, 455 are prompt wording in `src/prompts/` and 381 of the no-coverage mutants sit
in four files that only integration specs exercise.

## Sub-issues

| #    | Sub-issue                                                  | Files                                                                                       | Survived | No coverage | Depends on |
| ---- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------- | -------: | ----------: | ---------- |
| A    | Register temp-directory cleanup before the test can finish | `tests/support/temp-directory.ts`                                                           |        — |   9 runtime | —          |
| B    | Stop mutating prompt wording; pin the prompt logic         | `src/prompts/**`                                                                            |      491 |           1 | —          |
| C    | Leave integration-only code out of unit mutation           | `stryker.conf.json`, 4 adapters, `CONTRIBUTING.md`, testing rule                            |       13 |         381 | —          |
| #112 | Manual command listing redundant unit tests                | `scripts/redundant-tests.ts`, `package.json`, `CONTRIBUTING.md`                             |        — |           — | —          |
| D    | Survivors: run state and starting runs                     | 5 files                                                                                     |       54 |           2 | A, #112    |
| E    | Survivors: the Sandcastle adapter                          | `src/adapters/sandcastle/**` except `private-clone-docker.ts`                               |      140 |          45 | C, #112    |
| F    | Survivors: plan, design and final checks, and the steps    | 4 domain files, `src/steps/**`                                                              |      135 |           5 | #112       |
| G    | Survivors: observers, composition, logging, telemetry      | `src/observers/**`, `src/composition/**`, 2 adapter folders                                 |       71 |          26 | #112       |
| H    | Survivors: the remaining adapters                          | `src/adapters/**` not covered by C, E, G                                                    |      113 |          33 | C, #112    |
| I    | Survivors: the application layer                           | `src/app/**` except 2 files in D                                                            |       82 |           4 | #112       |
| J    | Survivors: CLI, configuration, the rest of the domain      | `src/cli/**`, `src/config/**`, `src/domain/**`, `src/flow/**`, `src/failures/**` minus D, F |       77 |           9 | A, #112    |
| K    | Make whole-suite mutation reruns skip unchanged mutants    | `package.json`, `CONTRIBUTING.md`                                                           |        — |           — | B–J        |

A, B, C and #112 start at once. C and #112 both edit `CONTRIBUTING.md`, in different paragraphs
(the mutation sentence and the command list), so they merge without conflict. D–J own
disjoint files and run in parallel, each after the issues in its "Depends on" column: all of them
use #112's command, E and H work in folders where C adds files, and D and J own the files whose
runs A stops from crashing. K runs last.

## Done when

- [ ] every sub-issue above is closed
- [ ] this issue records the whole-suite score from the first `npm run test:mutation` after K

---

# A: Register temp-directory cleanup before the test can finish

One slice of a mutation-testing cleanup. **Treat this request as self-contained**: everything
needed is below. Don't assume access to any other issue.

## What

Some mutation runs crash instead of reporting whether the tests caught the change. Stop the crash.

## Why

A crashed run counts as neither caught nor missed, so those spots in the code go unmeasured.

## Context: read this first

jig is a Node CLI in TypeScript, tested with Vitest. Specs sit beside the code they cover. Shared
spec helpers live in `tests/support/`. Read `.claude/rules/testing-conventions.md` before changing
a spec or helper. Mutation testing is StrykerJS 8.7 (`stryker.conf.json`), run against the `unit`
Vitest project only.

## Target

`tests/support/temp-directory.ts`:

```ts
export async function tempDirectory(prefix = 'jig-test-') {
  const directory = await mkdtemp(path.join(tmpdir(), prefix));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
```

`onTestFinished` runs only after `mkdtemp` resolves. A caller that doesn't await the call
(`src/cli/commands/run.spec.ts:249`, `const directory = tempDirectory('jig-run-request-')`) can end
its test first. Vitest then rejects with "Hook onTestFinished() can only be called inside a test",
and Stryker records the mutant as a runtime error. The 2026-12-14 run has 9 of these, all from
`run.spec.ts`: `src/cli/commands/run.ts` lines 83, 130, 131; `src/cli/read-request.ts` lines 17,
35, 37, 53 (twice); `src/domain/run-state.ts` line 241.

## What must hold afterwards

`tempDirectory` registers its cleanup synchronously, while the calling test is still running, so
the order of awaits in the caller can't matter. The cleanup still removes the directory it created,
and does nothing when creating the directory failed. The signature and return value stay the same.

## How to work

```sh
npx stryker run --mutate "src/cli/commands/run.ts,src/cli/read-request.ts,src/domain/run-state.ts"
```

`--mutate` on the command line replaces the config's `mutate` list, exclusions included. Pass only
source files, never a spec.

## Don't undo these

- Don't change `src/cli/commands/run.spec.ts` or any other spec. Other work in parallel edits those
  areas, and with the helper fixed, callers don't need to change.

## Done when

- [ ] the Stryker run above reports 0 runtime errors
- [ ] `npm run validate` passes

---

# B: Stop mutating prompt wording; pin the prompt logic

One slice of a mutation-testing cleanup. **Treat this request as self-contained**: everything
needed is below. Don't assume access to any other issue.

## What

Mutation testing stops reporting changed prompt sentences, and the decisions the prompt builders
make, such as which sections appear and how long output is cut, get tests that catch a broken
version.

## Why

Prompt wording is deliberately untested, so its 455 survivors are noise that hides the real gaps.
The 36 survivors in prompt logic are real: a prompt could drop the reviewer's feedback and no test
would notice.

## Context: read this first

jig is a Node CLI in TypeScript, tested with Vitest. Specs sit beside the code (`slice.ts` →
`slice.spec.ts`). `src/prompts/` builds the text jig sends to its agents. `toolchain.ts` and
`planning.ts` have no spec yet. Read `.claude/rules/testing-conventions.md` first. It says: "Do not
assert that a hardcoded prompt sentence, label or log message is present", and "Test what the code
_decides_". Mutation testing is StrykerJS 8.7 (`stryker.conf.json`).

## Target

| File                           | Score | Survived | No coverage | Of them, wording |
| ------------------------------ | ----: | -------: | ----------: | ---------------: |
| `src/prompts/slice.ts`         |  28.3 |      162 |           0 |              145 |
| `src/prompts/design-review.ts` |  27.7 |      112 |           0 |              104 |
| `src/prompts/planning.ts`      |   9.9 |       91 |           0 |               87 |
| `src/prompts/pull-request.ts`  |  41.2 |       60 |           0 |               56 |
| `src/prompts/final-check.ts`   |  39.7 |       34 |           1 |               33 |
| `src/prompts/toolchain.ts`     |   8.6 |       32 |           0 |               31 |

## Decisions

1. **Wording.** Each of the six files opens with one Stryker directive that turns off the
   `StringLiteral` mutator for the whole file, with its reason:
   `// Stryker disable StringLiteral: prompt wording is not under test`. Other mutators stay on.
   Don't exclude `src/prompts/` from `mutate`: 134 logic mutants there are killed today and must
   keep counting. The directive also turns off mutants of string literals inside logic, such as
   `'operatorDecision'` in `design-review.ts:143`. That is accepted: the branch stays measured by
   its `ConditionalExpression` mutants.
2. **Logic.** These survivors get a spec that kills them, or the code is simplified so the
   mutant no longer exists:
   - the output tail cut, `text.length > limit ? `…${text.slice(-limit)}` : text`
     (`final-check.ts:77`, `slice.ts:76`): at the limit, below it and above it
   - optional sections that appear only when their input exists: `slice.ts` lines 43, 59, 119,
     137, 234; `design-review.ts` line 148; `pull-request.ts` lines 41, 96, 117;
     `planning.ts` line 112; `toolchain.ts` line 39
   - `design-review.ts:143`, the branch on `finding.resolution === 'operatorDecision'`
   - `slice.ts:157`, `output.trim()`
   - the `ArrayDeclaration` survivors that empty a whole list of lines (`design-review.ts` lines
     58, 84, 93, 100; `planning.ts` line 40; `slice.ts` lines 88, 100, 198, 204, 249, 258, 304):
     a spec shows that the input the list carries reaches the prompt
3. **How to assert.** Build the input with faker and assert that its values appear in the prompt,
   or don't, or are cut. Never assert a fixed sentence. A survivor that only changes fixed wording
   (a ternary between two labels, say) is left alone.

## How to work

```sh
npx stryker run --mutate "src/prompts/slice.ts,src/prompts/design-review.ts,src/prompts/planning.ts,src/prompts/pull-request.ts,src/prompts/final-check.ts,src/prompts/toolchain.ts"
```

`--mutate` replaces the config's `mutate` list, exclusions included. Never pass a spec file.

A survivor can mean code nothing depends on. Deleting it is a valid answer and better than a test
that pins it.

## Don't undo these

- Don't change `stryker.conf.json`; other work edits it in parallel.
- Don't assert prompt sentences, labels or headings.
- Don't touch `tests/support/`. If a spec needs a builder that doesn't exist, build it in the spec.

## Done when

- [ ] the Stryker run above reports 0 `StringLiteral` mutants in the six files
- [ ] every remaining survivor in the six files is a choice between fixed wording, nothing else
- [ ] `npm run validate` passes

---

# C: Leave integration-only code out of unit mutation

One slice of a mutation-testing cleanup. **Treat this request as self-contained**: everything
needed is below. Don't assume access to any other issue.

## What

Code that only works against real git, Docker or the real filesystem is left out of mutation
testing, the way `src/adapters/git/` already is. The decisions inside those files move out and stay
measured.

## Why

Mutation testing runs the unit specs only. Unit specs aren't allowed to start processes, so these
files can never be covered there. Their 381 no-coverage mutants hide the no-coverage mutants that
are real gaps.

## Context: read this first

jig is a Node CLI in TypeScript, tested with Vitest, with `unit` and `integration` projects in
`vitest.workspace.ts`. Mutation testing (StrykerJS 8.7, `stryker.conf.json`) runs only the `unit`
project, through `vitest.mutation.workspace.ts`. `.claude/rules/testing-conventions.md` says: "A
unit spec starts no process", and "Test a decision in a unit spec, with fakes for the ports; keep an
integration spec for what only the real thing can show". `stryker.conf.json` today:

```json
"mutate": ["src/**/*.ts", "!src/**/*.spec.ts", "!src/composition/main.ts", "!src/adapters/git/**"]
```

Ownership of each folder is in `docs/ownership.md`. A new file stays in the folder of the file it
came from.

## Target

| File                                              | Score | Survived | No coverage | Killed |
| ------------------------------------------------- | ----: | -------: | ----------: | -----: |
| `src/adapters/sandcastle/private-clone-docker.ts` |   5.6 |        8 |         194 |     12 |
| `src/adapters/run-store/git-remote-run-store.ts`  |   1.0 |        0 |          97 |      1 |
| `src/adapters/local-store/credentials-file.ts`    |   9.4 |        3 |          45 |      5 |
| `src/adapters/sandbox-image/docker-images.ts`     |  55.7 |        2 |          45 |     59 |

## Decisions

1. **A file is left out of `mutate` only when what remains in it needs the real process or
   filesystem.** Decisions a unit spec can test move first into a sibling file that stays in
   `mutate`.
2. **`docker-images.ts` is split.** `classifyInspect`, `parseLabels`, `dockerBuildArguments` and
   their helpers, plus the decision in `DockerImages.build` that turns an exit code and output into
   `ok` or `ImageBuildFailed` with the last `FAILED_BUILD_OUTPUT_LINES` lines, move to a sibling
   file that stays in `mutate`, with `docker-images.spec.ts` following them. What stays in
   `docker-images.ts` only starts `docker` and hands the outcome over. It is left out of `mutate`.
3. **The other three files.** The few mutants killed in them today (12, 1 and 5) come from unit
   specs reaching pure code. Move that code into a sibling file the same way, then leave the
   original file out of `mutate`.
4. **Docs.** The sentence in `CONTRIBUTING.md` ("mutation testing leaves out `src/adapters/git/`,
   which only integration specs cover") and the matching sentence in
   `.claude/rules/testing-conventions.md` name every excluded path, in the present tense.

## How to work

```sh
npm test
npx stryker run --mutate "src/adapters/sandbox-image/*.ts,!src/adapters/sandbox-image/*.spec.ts"
npm run test:integration
```

`--mutate` replaces the config's `mutate` list, exclusions included, so the second command needs
its own `!…spec.ts`.

## Don't undo these

- Don't run integration specs under mutation, and don't add a second mutation project. That choice
  is made: integration-only code stays out.
- Don't change behaviour. The existing integration specs for these four files must pass unchanged.
- Only this issue changes `stryker.conf.json`'s `mutate`. Leave `reporters` and `thresholds` alone.

## Done when

- [ ] `stryker.conf.json`'s `mutate` leaves out exactly the process- or filesystem-only files
- [ ] a Stryker run on the new sibling files reports 0 no-coverage mutants
- [ ] `npm run test:integration` and `npm run validate` pass
- [ ] `CONTRIBUTING.md` and `.claude/rules/testing-conventions.md` name every excluded path

---

# D–J: shared text

Sub-issues D to J differ only in their target, notable survivors and start condition. Each issue
body is the text below with that issue's **Target**, **Notable survivors** and **Starts after**
sections filled in. **Starts after** goes right after the opening line, and names the issues by
title, not number.

> One slice of a mutation-testing cleanup. **Treat this request as self-contained**: everything
> needed is below. Don't assume access to any other issue.
>
> ## What
>
> Every surviving mutant in the files below gets an answer: a test that catches it, simpler code
> where it can no longer exist, or a recorded reason it doesn't matter.
>
> ## Why
>
> A survivor is a broken version of the code that the tests let through. Answering each one gives
> tests that pin real behaviour and removes code nothing depends on.
>
> ## Context: read this first
>
> jig is a Node CLI in TypeScript, tested with Vitest. Specs sit beside the code they cover
> (`slice.ts` → `slice.spec.ts`). Code receives its ports as arguments, and specs pass fakes, never
> `vi.mock`. Before editing, read `.claude/rules/testing-conventions.md`,
> `.claude/rules/errors-as-values.md` and `.claude/rules/clean-code-over-comments.md`. Ownership
> and allowed imports are in `docs/ownership.md`.
>
> Mutation testing is StrykerJS 8.7 (`stryker.conf.json`, `"coverageAnalysis": "perTest"`), run
> against the `unit` Vitest project only. Stryker makes small changes to the source (mutants) and
> runs the covering tests. A mutant is killed if a test fails, survives if all pass, and has no
> coverage if no test reaches it.
>
> ## Target
>
> _(table: file, score, survived, no coverage, of them message text)_
>
> ## Notable survivors
>
> _(the expressions that decide something, with what must hold)_
>
> ## How to work
>
> ```sh
> npx stryker run --mutate "<the files in Target, comma-separated>"
> ```
>
> Open `reports/mutation/mutation.html` for the live list. For each survivor, in this order:
>
> 1. **The behaviour isn't pinned.** Write a spec that asserts what the code decides: a
>    transition, a branch, a computed value, a returned `Err` and its fields, a call made to a port.
> 2. **The mutant changes nothing because the code is redundant** (an optional chain on a value
>    that is always set, a fallback that never applies, a guard the types already guarantee).
>    Simplify or delete the code. This is preferred to a test that pins the redundancy.
> 3. **The mutant only changes message text** (an error message, log message or label). Leave it.
>    The testing rules say message text isn't worth a test.
> 4. **The mutant is equivalent and the code can't be made simpler.** Add
>    `// Stryker disable next-line <Mutator>: <reason>` on the line above.
>
> For a no-coverage mutant: a unit spec reaches the code, or the code is deleted if nothing uses
> it. The one exception is a line that only binds the real process (`process.stdin`,
> `process.stdout`, `process.exit`), which unit specs can't reach: it may stay without coverage,
> and the pull request names it.
>
> Then check that the new tests add something:
>
> ```sh
> npm run test:redundancy
> ```
>
> ## Don't undo these
>
> - `--mutate` on the command line replaces the config's `mutate` list, exclusions included. Pass
>   only source files, never a spec.
> - Don't change `stryker.conf.json`, `tests/support/**` or any file outside Target and its specs.
>   Other slices of this cleanup run in parallel. If a spec needs a builder that doesn't exist,
>   build it in the spec. The one exception: when you delete code, remove its imports and calls
>   wherever they are.
> - Don't assert message text, prompt sentences or log lines.
> - Don't write a test that a mutant can't fail, or one that repeats another test's catch.
>
> ## Done when
>
> - [ ] the Stryker run above leaves only message-text survivors and lines disabled with a reason
> - [ ] no-coverage is 0 for the files in Target, apart from process-binding lines named in the PR
> - [ ] `npm run test:redundancy` lists none of the tests this branch added or changed
> - [ ] `npm run validate` passes

---

# D: Survivors: run state and starting runs

## Starts after

- the fix that stops temp-directory cleanup from crashing mutation runs
- the redundant-test command (`npm run test:redundancy`)

## Target

| File                         | Score | Survived | No coverage | Message text |
| ---------------------------- | ----: | -------: | ----------: | -----------: |
| `src/domain/run-state.ts`    |  84.0 |       23 |           2 |            4 |
| `src/cli/commands/github.ts` |  68.6 |       11 |           0 |            9 |
| `src/app/run-jig.ts`         |  88.7 |        7 |           0 |            2 |
| `src/cli/commands/status.ts` |  83.3 |        7 |           0 |            4 |
| `src/app/run-summary.ts`     |  91.5 |        6 |           0 |            2 |

## Notable survivors

- **`runStateSchema`, `run-state.ts:172-199`.** Emptying any branch's `runPhaseSchema.extract([...])`
  survives, so no spec shows that a saved state with a given phase parses, or that one missing the
  fields its phase requires is rejected. One spec per rule, not one per phase.
- **`runStopReason`, `run-state.ts:266`.**
  `state.phase === 'stuck' && finalCheckFailed(state)` is never reached. A stuck run whose final
  check failed after repair reports that reason; a stuck run without a failed final check, and a run
  that isn't stuck, don't.
- **`adoptingCodePublication`, `run-jig.ts:238`.**
  `codePublication && !state.codePublication ? { ...state, codePublication } : state`. A saved run
  without a publication mode adopts the requested one; a run that already has one keeps it; with no
  request, the state is unchanged.
- **`run-jig.ts:202, 208`.** The `RunRequestInvalid` errors can be replaced with empty objects
  unnoticed: assert the error class on the returned `Err`.
- **`github.ts:46`.** The command can print nothing and no test notices.
  **`github.ts:64`.** `outcome.kind === 'draftPullRequest'` → `true` survives: a plain PR outcome
  must not be described as a draft.
- **`status.ts:25, 43, 49`.** The blocked-reason line appears only when the state has a reason.
- **`run-summary.ts:19`.** `totals.calls === 0` returns early; **`run-summary.ts:78`.**
  `minutes > 0`: below one minute the duration shows seconds only.

---

# E: Survivors: the Sandcastle adapter

## Starts after

- the split that leaves integration-only code out of unit mutation
- the redundant-test command (`npm run test:redundancy`)

## Target

| File                                              | Score | Survived | No coverage | Message text |
| ------------------------------------------------- | ----: | -------: | ----------: | -----------: |
| `src/adapters/sandcastle/sandcastle-session.ts`   |  71.1 |       52 |          22 |           24 |
| `src/adapters/sandcastle/codex-auth.ts`           |  66.0 |       34 |          18 |           12 |
| `src/adapters/sandcastle/structured-output.ts`    |  50.0 |       19 |           0 |            7 |
| `src/adapters/sandcastle/open-session.ts`         |  66.7 |       10 |           3 |            2 |
| `src/adapters/sandcastle/usage-accounting.ts`     |  91.5 |       10 |           0 |            2 |
| `src/adapters/sandcastle/agents.ts`               |  92.6 |        7 |           1 |            4 |
| `src/adapters/sandcastle/usage.ts`                |  95.1 |        4 |           0 |            0 |
| `src/adapters/sandcastle/agent-call-recording.ts` |  87.0 |        3 |           0 |            0 |
| `src/adapters/sandcastle/agent-credentials.ts`    |  66.7 |        0 |           1 |            0 |
| `src/adapters/sandcastle/sandcastle-env.ts`       |  95.5 |        1 |           0 |            1 |

`private-clone-docker.ts` is not in this issue: it is left out of unit mutation.

## Notable survivors

- **Closing, `sandcastle-session.ts:316-320`.**
  `(await this.codexAuth?.close()) ?? Result.ok()`, then `if (stopped.isOk()) return released` and
  `if (released.isErr())`. Pin what close returns, and what it logs, when stopping fails, releasing
  the Codex login fails, or both fail.
- **`ignoresEverything`, `sandcastle-session.ts:338, 350`.** A `.gitignore` that has a `*` line,
  possibly with surrounding spaces, counts as ignoring everything. One without it doesn't.
- **Setup timeout, `sandcastle-session.ts:450-459`.** `timeoutSeconds * 1000`, the timer's
  `finally` abort, and the output tail `.trim().slice(-SETUP_OUTPUT_TAIL)`.
- **Resume command, `sandcastle-session.ts:506`.** `/^codex exec\b/`: only a command that starts
  with `codex exec` is rewritten to resume.
- **Early returns on `Err`, `sandcastle-session.ts:131, 135, 271`, and the raw-event filter at 247.**
- **`execGit`, `sandcastle-session.ts:302-306`.** No coverage. On exit code 0 the output is stdout;
  otherwise it is stdout and stderr, trimmed.

---

# F: Survivors: plan, design and final checks, and the steps

## Starts after

- the redundant-test command (`npm run test:redundancy`)

## Target

| File                                    | Score | Survived | No coverage | Message text |
| --------------------------------------- | ----: | -------: | ----------: | -----------: |
| `src/steps/pull-request-description.ts` |  82.3 |       33 |           1 |           20 |
| `src/domain/design-review.ts`           |  87.6 |       30 |           1 |           14 |
| `src/domain/design-review-report.ts`    |  68.6 |       27 |           0 |           18 |
| `src/domain/plan-coverage.ts`           |  89.6 |       25 |           1 |            3 |
| `src/domain/final-check.ts`             |  89.6 |       13 |           0 |            5 |
| `src/steps/design-review.ts`            |  85.0 |        1 |           2 |            1 |
| `src/steps/finishing.ts`                |  94.0 |        3 |           0 |            0 |
| `src/steps/planning.ts`                 |  96.6 |        2 |           0 |            1 |
| `src/steps/final-check.ts`              |  96.0 |        1 |           0 |            0 |

## Notable survivors

- **Plan step ranges, `plan-coverage.ts:127-128`.**
  `!Number.isSafeInteger(start) || !Number.isSafeInteger(end)` and
  `start > end || end - start > MAX_RANGE_SPAN` reject a range. Pin a reversed range, a span of
  exactly `MAX_RANGE_SPAN`, one past it, and a non-integer bound.
- **`plan-coverage.ts:102`.** A list with an empty item is not a step list.
- **`plan-coverage.ts:26`.** Headings become distinct, positive, ascending steps.
- **`plan-coverage.ts:80-82`.** Only the steps the plan has are kept; the unknown ones are reported.
- **Design review, `design-review.ts:158, 174, 186, 200, 214`.** When a revision is owed, when a
  re-review needs a recorded revision, and when the review counts as settled
  (`progress !== undefined && outstandingFindings(progress).length === 0`).

---

# G: Survivors: observers, composition, logging, telemetry

## Starts after

- the redundant-test command (`npm run test:redundancy`)

## Target

| File                                        | Score | Survived | No coverage | Message text |
| ------------------------------------------- | ----: | -------: | ----------: | -----------: |
| `src/observers/logging-observer.ts`         |  41.2 |       22 |           8 |           19 |
| `src/observers/tracing-observer.ts`         |  84.7 |       17 |           0 |            2 |
| `src/composition/run-runtime.ts`            |  66.0 |        9 |           7 |            1 |
| `src/adapters/logging/create-logger.ts`     |  62.9 |       12 |           1 |            4 |
| `src/composition/runtime-wiring.ts`         |  71.4 |        5 |           7 |            1 |
| `src/adapters/telemetry/log-destination.ts` |  83.3 |        2 |           3 |            2 |
| `src/adapters/telemetry/open-telemetry.ts`  |  94.4 |        2 |           0 |            2 |
| `src/composition/observed-events.ts`        |  83.3 |        1 |           0 |            1 |
| `src/observers/metrics.ts`                  |  92.9 |        1 |           0 |            0 |

`src/composition/main.ts` stays out of mutation.

## Notable survivors

- **Span parents, `tracing-observer.ts:78, 107`.**
  `this.slice?.span ?? this.stage?.span ?? this.runSpan`: a record lands on the innermost open span.
- **`tracing-observer.ts:52-53`.** A `stepRetried` event adds a `retry` event to the run span.
- **Guards, `tracing-observer.ts:84, 103, 179`.** No stage, no slice or no open step span means no
  child span.
- **`tracing-observer.ts:187, 194`.** The slice attributes appear only when the record has a slice.
- **`create-logger.ts:33-34`.** The format branch, `format === 'json'`: JSON output versus the
  readable one.
- **`run-runtime.ts:105-110`.** `startingPointOf` has no coverage: each `Err` from the base branch
  or starting commit is returned, otherwise both values are.
- **Optional chains on values that are always set** (`tracing?.forgetRun()`,
  `run-runtime.ts:192`): simplify where the type allows it.

---

# H: Survivors: the remaining adapters

## Starts after

- the split that leaves integration-only code out of unit mutation
- the redundant-test command (`npm run test:redundancy`)

## Target

Every file below; `src/adapters/git/**`, `src/adapters/sandcastle/**`, `src/adapters/logging/**`,
`src/adapters/telemetry/**` and the integration-only files are not in this issue.

| File                                                    | Score | Survived | No coverage | Message text |
| ------------------------------------------------------- | ----: | -------: | ----------: | -----------: |
| `src/adapters/github/octokit-github.ts`                 |  84.5 |       10 |           3 |            6 |
| `src/adapters/local-store/run-lock.ts`                  |  55.2 |       11 |           2 |            3 |
| `src/adapters/sandbox-image/starter-files.ts`           |  62.9 |        9 |           4 |            4 |
| `src/adapters/terminal/terminal.ts`                     |  55.2 |        4 |           9 |            2 |
| `src/adapters/run-store/composite-run-store.ts`         |  86.5 |       12 |           0 |            5 |
| `src/adapters/sandbox-image/image-recipe.ts`            |  88.8 |       12 |           0 |            7 |
| `src/adapters/run-store/repository-run-stores.ts`       |  83.3 |       10 |           1 |            3 |
| `src/adapters/terminal/ask-for-agents.ts`               |  80.0 |       11 |           0 |            7 |
| `src/adapters/terminal/standard-input.ts`               |  33.3 |        0 |           8 |            1 |
| `src/adapters/local-store/metrics-log.ts`               |  85.7 |        8 |           0 |            1 |
| `src/adapters/terminal/ask-for-credential.ts`           |  77.8 |        8 |           0 |            2 |
| `src/adapters/find-symlink.ts`                          |  56.3 |        4 |           3 |            3 |
| `src/adapters/local-store/local-state.ts`               |  40.0 |        1 |           2 |            1 |
| `src/adapters/sandbox-image/repository-image-recipe.ts` |  88.0 |        3 |           0 |            0 |
| `src/adapters/filesystem/config-source.ts`              |  94.4 |        2 |           0 |            1 |
| `src/adapters/local-store/run-artefacts.ts`             |  90.5 |        2 |           0 |            0 |
| `src/adapters/local-store/run-paths.ts`                 |  93.1 |        2 |           0 |            0 |
| `src/adapters/terminal/ask-for-preset.ts`               |  85.7 |        2 |           0 |            2 |
| `src/adapters/local-store/local-run-records.ts`         |  75.0 |        0 |           1 |            0 |
| `src/adapters/filesystem/preset-source.ts`              |  98.9 |        1 |           0 |            1 |
| `src/adapters/local-store/local-run-store.ts`           |  94.7 |        1 |           0 |            1 |

C may add files under `src/adapters/`. Those files and their specs belong to C.

## Notable survivors

Run Stryker for the live list. The lowest scores are `standard-input.ts` (33.3), `local-state.ts`
(40.0), `run-lock.ts` and `terminal.ts` (55.2) and `find-symlink.ts` (56.3).

---

# I: Survivors: the application layer

## Starts after

- the redundant-test command (`npm run test:redundancy`)

## Target

Every file in `src/app/` with a survivor, except `run-jig.ts` and `run-summary.ts` (in D).

| File                               | Score | Survived | No coverage | Message text |
| ---------------------------------- | ----: | -------: | ----------: | -----------: |
| `src/app/findings-comment.ts`      |  68.5 |       15 |           2 |           11 |
| `src/app/sandbox-image.ts`         |  91.3 |       12 |           0 |            7 |
| `src/app/publication-content.ts`   |  63.0 |        9 |           1 |            7 |
| `src/app/init-sandbox.ts`          |  90.2 |        8 |           1 |            3 |
| `src/app/build-image.ts`           |  57.1 |        6 |           0 |            1 |
| `src/app/implement-issue.ts`       |  96.7 |        6 |           0 |            4 |
| `src/app/run-flow.ts`              |  95.9 |        6 |           0 |            0 |
| `src/app/lifecycle.ts`             |  90.0 |        4 |           0 |            3 |
| `src/app/publication-ownership.ts` |  77.8 |        4 |           0 |            2 |
| `src/app/preset-selection.ts`      |  89.7 |        3 |           0 |            1 |
| `src/app/run-scope.ts`             |  92.0 |        2 |           0 |            1 |
| `src/app/run-status.ts`            |  77.8 |        2 |           0 |            1 |
| `src/app/issue-request.ts`         |  75.0 |        1 |           0 |            0 |
| `src/app/report-cleanup.ts`        |  85.7 |        1 |           0 |            1 |
| `src/app/run-operation.ts`         |  92.3 |        1 |           0 |            1 |
| `src/app/run-stores.ts`            |  85.7 |        1 |           0 |            0 |
| `src/app/throwaway-sandbox.ts`     |  92.9 |        1 |           0 |            0 |

## Notable survivors

Run Stryker for the live list. The lowest scores are `build-image.ts` (57.1),
`publication-content.ts` (63.0) and `findings-comment.ts` (68.5).

---

# J: Survivors: CLI, configuration, the rest of the domain

## Starts after

- the fix that stops temp-directory cleanup from crashing mutation runs
- the redundant-test command (`npm run test:redundancy`)

## Target

Every file with a survivor in `src/cli/`, `src/config/`, `src/domain/`, `src/flow/` and
`src/failures/`, except the files in D (`run-state.ts`, `github.ts`, `status.ts`) and F
(`plan-coverage.ts`, `design-review.ts`, `design-review-report.ts`, `final-check.ts`).

| File                             | Score | Survived | No coverage | Message text |
| -------------------------------- | ----: | -------: | ----------: | -----------: |
| `src/domain/run-id.ts`           |  78.2 |       12 |           0 |            2 |
| `src/domain/completion-reuse.ts` |  93.8 |        9 |           0 |            1 |
| `src/flow/engine.ts`             |  94.6 |        9 |           0 |            3 |
| `src/cli/commands/sandbox.ts`    |  85.7 |        6 |           2 |            8 |
| `src/cli/commands/run.ts`        |  89.1 |        5 |           2 |            5 |
| `src/domain/diagnostics.ts`      |  79.2 |        5 |           0 |            1 |
| `src/cli/exit-when-done.ts`      |  57.1 |        1 |           2 |            1 |
| `src/cli/read-request.ts`        |  90.0 |        3 |           0 |            2 |
| `src/config/presets.ts`          |  96.3 |        3 |           0 |            0 |
| `src/domain/metrics.ts`          |  92.1 |        3 |           0 |            0 |
| `src/cli/commands/presets.ts`    |  85.7 |        1 |           1 |            1 |
| `src/cli/with-error-handling.ts` |  85.7 |        1 |           1 |            0 |
| `src/cli/with-input.ts`          |  89.5 |        1 |           1 |            1 |
| `src/cli/config-option.ts`       |  88.2 |        2 |           0 |            2 |
| `src/cli/log-format-option.ts`   |  60.0 |        2 |           0 |            1 |
| `src/cli/main.ts`                |  33.3 |        2 |           0 |            2 |
| `src/config/github-settings.ts`  |  92.0 |        2 |           0 |            2 |
| `src/config/load-config.ts`      |  97.6 |        2 |           0 |            2 |
| `src/domain/apply-outcome.ts`    |  98.2 |        2 |           0 |            1 |
| `src/domain/run-diagnostics.ts`  |  95.9 |        2 |           0 |            0 |
| `src/config/environment.ts`      |  98.0 |        1 |           0 |            1 |
| `src/domain/agent-call.ts`       |  98.0 |        1 |           0 |            0 |
| `src/domain/orchestration.ts`    |  98.9 |        1 |           0 |            0 |
| `src/failures/retry.ts`          |  94.7 |        1 |           0 |            0 |

## Notable survivors

Run Stryker for the live list. The lowest scores are `main.ts` (33.3), `exit-when-done.ts` (57.1),
`log-format-option.ts` (60.0) and `run-id.ts` (78.2).

---

# K: Make whole-suite mutation reruns skip unchanged mutants

One slice of a mutation-testing cleanup. **Treat this request as self-contained**: everything
needed is below. Don't assume access to any other issue.

## What

A second whole-suite mutation run tests only the mutants whose code or covering tests changed since
the last run, and reuses the earlier results for the rest.

## Why

A full run takes a long time, so it is rarely run. Reusing earlier results makes it cheap enough to
run after every larger change.

## Context: read this first

Mutation testing is StrykerJS 8.7. `stryker.conf.json` holds the shared settings, and
`npm run test:mutation` runs `stryker run`. `scripts/validate.ts` runs it only when named.
`CONTRIBUTING.md` documents `npm run test:mutation` for the whole suite and
`npm run test:mutation -- --mutate <file>` for one file. `npm run test:redundancy`
(`scripts/redundant-tests.ts`) runs `npx stryker run --mutate … --disableBail --reporters json,progress`
on its own.

Stryker's `--incremental` flag stores results in `reports/stryker-incremental.json` and reuses them
on the next `--incremental` run. A run with `--mutate` keeps the stored results of files outside its
scope (`node_modules/@stryker-mutator/core/dist/src/mutants/incremental-differ.js`), so a single-file
run doesn't drop the rest of the suite.

## Target

1. `package.json`: `test:mutation` becomes `stryker run --incremental`.
2. `CONTRIBUTING.md`: the line for `npm run test:mutation` says it reuses earlier results, and
   names `--force` for a full rerun (`npm run test:mutation -- --force`).

## Don't undo these

- **Incremental mode stays out of `stryker.conf.json`.** `test:redundancy` must run every covering
  test against every mutant (`--disableBail`). Reused results from a run that stopped at the first
  kill name only one killing test per mutant, and would make its lists wrong.
- **No break threshold.** Nothing runs mutation in CI, so a minimum score would only act on manual
  runs. Leave `thresholds` alone.
- `scripts/validate.ts` keeps `test:mutation` opt-in, and no workflow runs it.

## Done when

- [ ] a second `npm run test:mutation` with no changes reuses every earlier result
- [ ] `npm run test:mutation -- --mutate src/cli/main.ts` followed by `npm run test:mutation` still
      reuses the results for the other files
- [ ] `CONTRIBUTING.md` describes reuse and `--force`
- [ ] `npm run validate` passes

---

## Out of scope

- **A minimum mutation score.** Nothing runs mutation in CI, so a floor would only act on manual
  runs. Boundary: `stryker.conf.json` keeps no break threshold, and K records no floor. Adding one
  later needs a separate whole-suite config, because a threshold in the shared config also fails
  single-file runs and `test:redundancy`.
- **Mutation over integration specs.** Integration-only code is left out of unit mutation (C).
  Boundary: the existing integration specs cover it; mutation never starts git or Docker.

## Cleanup summary

**Strategic impact only**

- The D–J start conditions were too strict: every issue waited for A, C and #112. Each issue now
  waits only for what touches its files or what it runs. #112 no longer waits for C, because their
  `CONTRIBUTING.md` edits are in different paragraphs.
- The "no coverage is 0" condition in D–J could not be met for lines that only bind the real
  process. Those lines may stay uncovered if the PR names them.
- The D–J rule "change no file outside Target" blocked deleting code that other files import. It
  now allows removing imports and calls of deleted code.

**High change cost only**

- None

**Neither**

- A: the synchronously registered cleanup must also work when creating the directory failed. Added.
- B: the file-level `StringLiteral` directive also hides `'operatorDecision'` at
  `design-review.ts:143`. Accepted and stated, because its branch stays measured.
- K: whether a single-file incremental run drops other files' results. Stryker keeps them
  (`incremental-differ.js:118-129`), so the documented single-file command stays.
- The review notes' figure of "about 330" message-text survivors was wrong. Removed with the notes,
  which the decisions now cover.
- The epic's "Done when" referred to a break threshold. It now records the whole-suite score after K.
