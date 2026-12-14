# Contributing

[Project home](README.md) · [Documentation](docs/README.md)

Read [the house rules](AGENTS.md) and the applicable files in [.claude/rules/](.claude/rules/)
before making changes. Specs sit beside the code they cover. Unit specs use fakes; integration
specs use real Git and processes.

## Setup

```bash
git clone https://github.com/ygrishajev/jig.git
cd jig
npm ci
npm run build
npx husky
```

The repository `.npmrc` disables install scripts, so enable hooks explicitly with `npx husky`.
Use `npm run dev -- <command>` during development, or `npm run install:local` to install
a built package globally.

## Validation

Use the development Node version pinned in `package.json` through Volta.

Run routine validations concurrently, and integration specs alone after them, with each check's
stdout and stderr printed together when it finishes. Failed checks do not cancel the others; any failure makes the command fail.
The default includes build, typecheck, lint, duplication, dependencies, exports, document links,
formatting, unit specs with coverage, integration specs, and secret scanning. Mutation testing is omitted and reported as such;
name it to run it. `--skip test:mutation` is accepted and changes nothing, since the default
already omits mutation testing.

```bash
npm run validate
npm run validate -- lint typecheck
npm run validate -- --skip test:integration
npm run validate -- --skip test:coverage
npm run validate -- --help
```

```bash
npm test                 # unit specs, starts no process
npm run test:integration # specs on real git and processes
npm run lint
npm run lint:duplication # jscpd, production source only
npm run lint:dependencies # dependency-cruiser, owner imports in production source and specs
npm run lint:exports     # Knip, production value exports that only tests use
npm run lint:docs        # remark-validate-links, relative links in tracked Markdown
npm run test:coverage    # unit specs, Vitest V8, text + HTML + LCOV, fails below the floors
npm run format:check
npm run test:mutation    # StrykerJS on unit specs, slow
npm run test:mutation -- --mutate src/steps/slice.ts # one file
npm run test:redundancy  # unit tests that add no kill on this branch's changed sources
npm run secretlint
```

Lint checks production functions for cyclomatic complexity above 10 (errors) and
cognitive complexity above 15 (errors), using ESLint and SonarJS respectively.
It rejects any comment in `src/`, `scripts/` and `tests/` other than a JSDoc block, as
[clean code over comments](.claude/rules/clean-code-over-comments.md) requires, and ignores inline
`eslint-disable` and other configuration comments, so a failing check is fixed, not suppressed.
Duplication checks fail when jscpd finds duplicated production code with its default clone
size settings; specs are excluded. Reports go to `reports/duplication/`, and coverage reports
go to `coverage/`. Stryker is the mutation-testing tool.

Coverage checks fail when a unit-spec run falls below a floor in the `coverage.thresholds` of
[`vitest.config.ts`](vitest.config.ts): global floors for statements, branches, functions and
lines across `src/`, and 100% line coverage in `src/app/`, `src/config/`,
`src/flow/`, `src/ports/`, `src/prompts/` and `src/steps/`. A change that drops coverage adds the
specs that restore it; a floor is not lowered to make a change pass.

Export checks run Knip in production mode on [`knip.json`](knip.json). Its production entries are
the CLI, the tooling scripts in `scripts/` and the custom ESLint rules in `scripts/eslint-rules/`,
specs excluded, and a value export they reach fails the check when only unit specs, integration
specs or `tests/support/` import it: cover such a helper through its caller instead, as the
[testing conventions](.claude/rules/testing-conventions.md#description) require. Knip's plugins
find the ESLint, Vitest and dependency-cruiser configs.

Document checks ([`scripts/lint-docs.ts`](scripts/lint-docs.ts)) run remark with [`remark-validate-links`](https://github.com/remarkjs/remark-validate-links)
on every Markdown file Git tracks, hidden paths and fixtures included, and fail on any warning: a
relative link to a missing file, or a fragment that matches no heading in the linked Markdown file.
The plugin's options are the `remarkConfig` in [`package.json`](package.json). It does not check
links in HTML files, fragments into HTML files, or whether a link target is tracked.

CI requires `npm run validate -- --skip test:integration` on every pull request. Integration specs
run beside it in their own workflow, which reports a failure without blocking the merge, and again
before a release, which waits for them.

A jig run on this repository verifies every slice with `npm run validate`, integration specs
included.

A spec that starts a process or works on a real repository is named `*.integration.spec.ts`; lint
rejects a unit spec that imports what it needs to do so. `vitest.workspace.ts` defines the named
`unit`, `integration` and `e2e` projects. The root config loads `vitest.specs.workspace.ts`, the
unit and integration projects, by default. `npm test`, coverage, watch and mutation testing
select `unit`; mutation testing leaves out `src/adapters/git/`, which only integration specs cover. The E2E script selects the full workspace with `--workspace vitest.workspace.ts --project e2e`.

## Live E2E

The [live end-to-end guide](docs/testing.md) covers credentials, role assignment,
assertions, and failure diagnosis. This opt-in check requires Docker and makes real
agent calls; it is excluded from `npm test`, `npm run test:integration` and `npm run validate`.

## Code map

Explore the [interactive architecture map](docs/architecture.html) for module relationships
and run flows. Download and open it in a browser; GitHub displays HTML as source.
[Source ownership](docs/ownership.md) lists the twelve production owners under `src/`, links the
import rules dependency lint enforces, and says where operations, lifetimes, defaults, failure
classes and borderline code live.

Use the current guides and code for supported behavior. Changes to agent prompts and request files
follow the [write-request procedure](.claude/skills/write-request/SKILL.md). For branches,
commits, and pull requests, follow [commit-pr](.claude/skills/commit-pr/SKILL.md).

## Releases

The [publish workflow](.github/workflows/publish.yml) runs the integration specs and then
validates each push to `main`; once both pass, semantic-release calculates the next version from conventional commits since the last release.
Breaking changes release a major version, features release a minor version, and other conventional
commits release a patch version. The workflow publishes to npmjs.org with provenance and creates
the release tag and GitHub Release. The checked-in package version is a development placeholder;
do not bump it or create release tags manually.
