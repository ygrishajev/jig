---
name: write-request
description: How to write text an agent reads cold in jig — a request file for `jig run`, a GitHub issue a workflow turns into one, an epic split into sub-requests, or a prompt jig sends from `src/prompts/`. Use when writing or editing any of these, or when the user asks for an issue, a request, or to split work into requests.
---

# Writing requests for agents

Applies to three kinds of text: a request file passed to `jig run`, a GitHub issue that a workflow
turns into one, and the prompts jig itself sends to its agents (`src/prompts/`).

A request states the outcome and the reason for it, and leaves the route to the agent. The agent
reads the code in depth and finds what the author missed while speccing. Every constraint in the
request binds the agent even where the code shows a better way, and the reviewer judges the work
against the same text — so each constraint has to earn its place.

## What a request carries

- **The text is the agent's entire input.** jig builds the planner's prompt from the request file alone; a workflow that runs jig on an issue typically passes `gh issue view --json title,body` — title plus body, nothing else. No comments, no linked issues, no conversation. The same holds for each prompt jig sends: an agent sees that prompt, the repository, and nothing from earlier steps unless the prompt carries it.
- **Every request is self-contained, the repository included.** Never "see #3", "as discussed" or "same as the last one". Say so in the opening line — _"Treat this request as self-contained; don't assume access to #3"_. A file in the repository is part of the agent's input: a committed spec can be linked by path instead of copied.
- **`What` and `Why` first, in plain words.** A product description for a human — no paths, code or technical terms.
- **The behaviour that must hold, not the code that delivers it.** "A slice at the review cap stops and asks for a person" is a requirement; "add a check in `engine.ts` after line 80" is a guess at the solution the agent will follow even when it is wrong. The same goes for tests: name the behaviour to protect, not a grid of cases the agent will write one per test. Name a case only when it can fail for a reason the others cannot.
- **What carries the decisions; Why carries their reasons.** A product choice is part of the behaviour, so it is in What. Its reason, and an alternative the agent would reach for that was rejected, are in Why: the agent cannot ask, and a choice without its reason is one it may reverse. Where a function lives, which file changes and what a type is called are not product choices; leave them to the agent.
- **A checkable "Done when".** Counts that reached zero, a grep that finds nothing, a behaviour an operator can observe. Not "tests are better". When the check needs a tool the repository's `verifyCommand` does not run, give the exact command and its trap — a CLI `--mutate` replaces the config's `mutate` array, spec exclusions included.
- **Public references, when the request changes an interface.** For jig, name the affected existing guide in `README.md` or `docs/` and the commands, arguments, configuration, outputs or recovery behaviour it must show afterwards; [`docs-describe-current-behavior.md`](../../rules/docs-describe-current-behavior.md) says how. Use the target repository's conventions for other projects. Internal-only work needs no public-documentation task.

## The route is a sketch

- **The agent finds the code.** jig's planner reads the repository and follows the words in What to the code they name. Point at a place only when those words do not lead there — the concept has another name in the code — and label the pointer as a starting point, not a boundary.
- **Mechanical work names its file.** For a mutation cleanup or a pinned bug, the file is the target, so the request names it. The tool that measures the work reports the rest — scores, survivors, the expressions involved — when the agent runs it.

## Constraints

- **A "don't" names a consequence someone outside the code would see.** An operator's tracked files get modified, a credential lands in a log, a documented flag stops working. State it as the invariant that must hold, not as a fence around files. A prohibition without such a consequence stays out of the request.
- **The checks enforce themselves.** House rules, lint, the ownership matrix, types and the test suite fail on their own, and the agent meets them during the run; the request leaves them out. It names a gotcha only when it looks like a mistake, nothing catches it, and an agent being helpful would undo it, and gives the reason.
- **Say when a task is allowed to delete instead of build.** An agent asked to make a check pass will make it pass. If deleting dead code is the better answer, grant it explicitly.

## Splitting an epic

- **One request, one PR.** If the text cannot be satisfied in a single reviewable change, it is an epic and needs splitting.
- **Split by outcome; sequence what overlaps.** Each child delivers something reviewable on its own. When two children are likely to touch the same code, both say which lands first and that the second works on top of it; each child stays free to change any file its outcome needs.
- **The epic keeps the tracking table; the children carry the context.** A table of sub-requests, the baseline, and a `Done when` that closes once the children do. Nothing in the epic is load-bearing for a child.
- **Never ask the agent for a pull-request table or an argument for a choice.** The request made the choice, and the issue keeps the history. Don't ask for a list of deletions in the commit message: the diff shows them.

## Examples

### Good — behaviour change

````markdown
## What

When the sandbox image fails to build, the run stops and shows the last 50 lines of the
builder's output instead of a generic "sandbox failed" message. The full output stays in the
run's log file.

## Why

Operators currently rerun with debug logging to learn that a package name in their Dockerfile is
wrong. The builder already said so; jig drops it. Fifty lines hold the error without burying it
under the whole build. The run stops rather than retrying: a broken Dockerfile fails the same way
every time.

## Done when

- [ ] a run against a Dockerfile with a misspelled package stops and prints the builder's error
- [ ] `docs/sandbox.md` describes the message an operator now sees
````

### Good — mechanical work

````markdown
One slice of the mutation-testing cleanup tracked in #3. **Treat this request as
self-contained** — everything needed is below; don't assume access to #3 or its siblings.

## What

Every rule in the run engine has a test that fails when the rule breaks. Code no rule needs is
deleted rather than pinned by a test.

## Why

Mutation testing shows broken versions of these rules passing the suite unnoticed. A surviving
mutant can mean dead code, and a test for it pins nothing.

## Done when

- [ ] `npx stryker run --mutate "src/flow/engine.ts"` reports no surviving mutant
````

### Bad — fenced

```markdown
## Constraints

- Only edit `src/config/load.ts`; do not touch `src/composition/`.
- Keep `loadConfig` exported from `src/config/index.ts`.
- Do not change `RunStore`.
```

Each line is a guess at the solution. When the loader belongs in `src/composition/`, an agent
that obeys them copies the logic there, keeps a re-export at the old path and routes around
`RunStore`. None of the three protects anything a user would see.

### Bad — missing context

```markdown
Sub-task of #3. Fix the transitions mutants — see the table in the parent issue, and follow
the same approach we used for the engine. Make sure tests pass.
```

The parent issue is not in the prompt, "the same approach" is not in the prompt, and "make sure
tests pass" is true of the suite that let those mutants live.
