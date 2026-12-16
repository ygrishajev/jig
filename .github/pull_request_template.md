## What

<!-- In plain words, with no code, paths or technical terms. Problem first: the problem and who meets it. Then the result for the people the change affects: what someone running jig can do or see now, or, for an internal change, what a maintainer, reviewer or contributor can do or see now. -->

## Why

<!-- In plain words. Problem first, in this order: the problem the change solves, then why solving it matters, then what a maintainer gains from it. When the change is one part of a larger effort, say what that effort is and what this part adds. Do not reference an issue here. -->

## How

<!-- For reviewers, from the actual diff and commits, in this order. -->

<!-- Where to look: the core files that carry the change, each with what to read in it; then the mechanical ripple (renames, call-site and fixture updates), summarized in a line with the reason it follows; then the docs and rules updates. -->

<!-- One subsection per idea: concise before/after pseudocode of what happened before and what happens now, a concrete example of the benefit, and the cost it adds. -->

<!-- Decisions and limits, for a reviewer who has read neither the design nor the code. For each decision: the problem it settles in plain words, then the choice, the alternatives rejected and what the choice costs. Then non-goals, deferred work, assumptions, and an explanation of any inconsistency a reviewer will notice. Explain each term where it first appears, and leave out a kind of entry that has nothing to report. Lift these from the design, rewritten this way: it stays collapsed, so a reviewer reads them here. -->

<!-- Deciding sources: the request, design, plan or code that settled each decision. When the change depends on a spec section, link it. -->

<!-- When this changes where something lives (a module owner, schema, default, failure class, port or wiring): name the owner from docs/ownership.md in one line. -->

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
