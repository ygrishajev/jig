---
paths:
  - '**/*.md'
  - '**/*.html'
---

## Docs Describe Current Behavior

## Description

- **The rule covers permanent Markdown and HTML documents.** These are the public guides, contributor guides, rules, skills, templates and the architecture map. It does not cover specs under `docs/specs/`, which are removed once implemented and may carry review history such as a "Cleanup summary"; the vendored `asd-ste100` skill, which changes only from upstream; pull request descriptions; or issues.
- **A document holds only what its reader must know or do.** Each sentence gives the reader a command, a step, a prerequisite, a constraint to respect, or a fact they act on. Delete a sentence when the reader acts the same without it, such as one that explains how a check, tool or module works inside.
- **Every document says what is true now, in the present tense.** Words such as "now", "no longer", "was moved", "legacy", "predates" or "before this change" describe a change, not the code.
- **History and rationale go in the issue.** A document leaves them out. It links the issue that records a reason only where a reader would otherwise undo the choice, and does not restate it. A PR description or a commit body says what changed; neither is where a reader looks for the reasoning.
- **Replace obsolete text in place.** When behaviour changes, rewrite the sentence that describes it and its examples. Do not append a note beside the old one.
- **Contributor documents link the authoritative source instead of copying it.** This covers contributor guides, rules, skills and the architecture map. An import allowlist, a rule list, a test list or a code map copied into prose drifts from the file that enforces it. When the reader needs it, link that file — `.dependency-cruiser.mjs` for owner imports — and say what it means for them. A link does not justify detail the reader does not need: when they act the same without the source, leave out both its content and the link.
- **Public guides link no source file.** `README.md`, `docs/README.md` and the guides it lists say what the reader runs, sets or sees, not where the code that does it lives.
- **Every relative link and fragment resolves.** `npm run lint:docs` checks the links in tracked Markdown; see [Validation](../../CONTRIBUTING.md#validation). Keep true by hand what it does not check: a link names a tracked file rather than an ignored or generated one, and links in HTML documents and fragments into them resolve.

## Examples

### Good

```markdown
Each owner imports only the owners `allowedOwners` in
[`.dependency-cruiser.mjs`](../.dependency-cruiser.mjs) lists for it. Step retry defaults live
in `src/config/load-config.ts`; see #48 before you make them operator settings.

When `npm run lint:exports` reports a helper that only specs import, test it through its
production caller.
```

### Bad

```markdown
The step retry defaults were moved from domain to config in the ownership refactor, because
domain should hold only business rules. Adapters may now import domain, ports, config and
failures (they no longer import observers).

Export checks run Knip in production mode on [`knip.json`](knip.json); its production entries
are the CLI and the tooling scripts, and Knip's plugins find the other configs.
```

The second bad paragraph explains how the check works inside, and its link does not make that
detail something the reader needs.
