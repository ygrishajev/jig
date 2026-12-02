## What

<!-- The result, in plain words: what someone running jig can do or see now. No code, paths or technical terms. -->

## Why

<!-- The motivation, in plain words. Reference the issue with `Refs #123`. Closing keywords such as `Closes #123` belong to whoever opens the pull request: a person opening it by hand adds one when it fully resolves the issue, and jig appends one when it publishes a run, so a generated description never writes one. -->

## How

<!-- For reviewers, from the actual diff and commits, in this order. -->

<!-- Where to look: the changed areas, grouped, each with the files or modules to read. -->

<!-- One subsection per idea: what happened before and what happens now, in a few lines, with a short real diff excerpt that shows the benefit, and the cost it adds. -->

<!-- Decisions and limits: alternatives considered and why this one won, non-goals, deferred work, assumptions, and an explanation of any inconsistency a reviewer will notice. -->

<!-- Deciding sources: the request, design, plan or code that settled each decision. -->

<!-- When this changes where something lives (a module owner, schema, default, failure class, port or wiring): name the owner from docs/ownership.md in one line, and link the issue. -->

<!-- Read .claude/skills/pr-dependency-diagram/SKILL.md and follow it to include a diagram when internal TypeScript imports change. -->

## Verification

<!-- The commands you ran and what they reported. Say what you could not run. -->

- [ ] `npm test`

- [ ] `npm run build`
- [ ] `npm run lint`
- [ ] `npm run format:check`

## Deletions and deviations

<!-- Dead code removed instead of tested, requirements not met or changed. Write "None" if none. -->

## Sandbox safety

- [ ] No agent call runs on the host, and no credential is written to a file, a log line or the image
