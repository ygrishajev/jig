---
name: pr-dependency-diagram
description: Include changed internal TypeScript imports when drafting a pull request description for the jig repository.
---

When writing this repository's PR description, generate a diagram of the internal imports added or removed by the branch. The generator compares committed snapshots and includes only changed edges between files under `src/`.

Use the PR's actual target branch or supplied base commit. For the usual target, `main`, run from the repository root:

```sh
base=$(git merge-base main HEAD)
node --import tsx scripts/dependency-diff.ts "$base" HEAD --pr
```

With `--pr`, the diagram shows production imports only: an edge with a spec (`*.spec.ts`) or a `tests/` file at either end is left out. Below the diagram, one line counts the distinct specs whose internal imports were added or removed. Paste the output at the end of **How**, where the template asks for the diagram:

- A legend, a Mermaid block and the count line: paste all three.
- Only the count line: every changed import belongs to specs. Paste the line alone.
- Empty output: no internal import changed. Omit the diagram.

If the base cannot be determined or the generator fails, state briefly under **How** that the diagram could not be generated. Use the installed project dependencies and the sandbox's Node version.

To render a standalone SVG of every changed edge, specs included, locally with Graphviz installed, pass an output path in place of `--pr`.
