---
paths:
  - '**/*.md'
  - '**/*.html'
---

## Docs Describe Current Behavior

## Description

- **The rule covers permanent documents.** Specs under `docs/specs/` are temporary working documents: they are removed once implemented, and they may carry review history such as a "Cleanup summary".
- **Every document says what is true now, in the present tense.** Public guides, contributor guides, rules, skills, templates and the architecture map all describe how jig works today. Words such as "now", "no longer", "was moved", "legacy", "predates" or "before this change" describe a change, not the code.
- **History and rationale go in the issue.** A document links the issue that records why or how something changed instead of restating it. A PR description or a commit body says what changed; neither is where a reader looks for the reasoning.
- **Replace obsolete text in place.** When behaviour changes, rewrite the sentence that describes it and its examples. Do not append a note beside the old one.
- **Link the authoritative source instead of copying it.** An import allowlist, a rule list, a test list or a code map copied into prose drifts from the file that enforces it. Link that file — `.dependency-cruiser.mjs` for owner imports — and say what it means for the reader.
- **Every relative link and fragment resolves.** `npm run lint:docs` checks the links in tracked Markdown; see [Validation](../../CONTRIBUTING.md#validation). Keep true by hand what it does not check: a link names a tracked file rather than an ignored or generated one, and links in HTML documents and fragments into them resolve.

## Examples

### Good

```markdown
Each owner imports only the owners `allowedOwners` in
[`.dependency-cruiser.mjs`](../.dependency-cruiser.mjs) lists for it. Step retry defaults live
in `src/config/load-config.ts`; see #48 for why they are not operator settings.
```

### Bad

```markdown
The step retry defaults were moved from domain to config in the ownership refactor, because
domain should hold only business rules. Adapters may now import domain, ports, config and
failures (they no longer import observers).
```
