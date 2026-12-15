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

Use the development Node version pinned in `package.json` through Volta. The STE check also
needs `python3` on your `PATH`.

Run routine validations concurrently, and integration specs alone after them, with each check's
stdout and stderr printed together when it finishes. Failed checks do not cancel the others; any failure makes the command fail.
The default includes build, typecheck, lint, duplication, dependencies, exports, document links,
STE prose in the public guides, formatting, unit specs with coverage, integration specs, and secret scanning. Mutation testing is omitted and reported as such;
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
npm run lint:ste         # STE linter, structural rules in the public guides, needs python3
npm run test:coverage    # unit specs, Vitest V8, text + HTML + LCOV, fails below the floors
npm run format:check
npm run test:mutation    # StrykerJS on unit specs, slow
npm run test:mutation -- --mutate src/steps/slice.ts # one file
npm run test:redundancy  # unit tests that add no kill on this branch's changed sources
npm run secretlint
```

Lint checks production functions for cyclomatic complexity above 10 (errors) and
cognitive complexity above 15 (errors), using ESLint and SonarJS respectively.
Duplication checks fail when jscpd finds duplicated production code with its default clone
size settings; specs are excluded. Reports go to `reports/duplication/`, and coverage reports
go to `coverage/`. Stryker is the mutation-testing tool.

Coverage floors are the `coverage.thresholds` in [`vitest.config.ts`](vitest.config.ts).

STE checks run the vendored [STE linter](.claude/skills/asd-ste100/scripts/ste-lint.py) on the
public guides: `README.md`, `docs/README.md` and the guides it lists. The `lint:ste` script in
[`package.json`](package.json) names each path, and other Markdown is out of scope. A hard
finding, such as a semicolon or a sentence over the length cap, fails the check. Advisory
findings, such as passive voice or a compound tense, are printed and never fail it. The script
disables only the synonym-rotation rule, which the STE-flavored mode of the
[asd-ste100 skill](.claude/skills/asd-ste100/SKILL.md) treats as advisory. It allows no baseline
of hard findings.

Export checks run Knip in production mode on [`knip.json`](knip.json). Its production entries are
the CLI, the tooling scripts in `scripts/` and the custom ESLint rules in `scripts/eslint-rules/`,
specs excluded, and a value export they reach fails the check when only unit specs, integration
specs or `tests/support/` import it: cover such a helper through its caller instead, as the
[testing conventions](.claude/rules/testing-conventions.md#description) require. Knip's plugins
find the ESLint, Vitest and dependency-cruiser configs.

CI requires `npm run validate -- --skip test:integration` on every pull request. Integration specs
run beside it in their own workflow, which reports a failure without blocking the merge, and again
before a release, which waits for them.

A jig run on this repository verifies every slice with `npm run validate`, integration specs
included.

A spec that starts a process or works on a real repository is named `*.integration.spec.ts`; lint
rejects a unit spec that imports what it needs to do so. `vitest.workspace.ts` defines the named
`unit`, `integration` and `e2e` projects. The root config loads `vitest.specs.workspace.ts`, the
unit and integration projects, by default. `npm test`, coverage, watch and mutation testing
select `unit`; mutation testing leaves out the code only integration specs cover, as `mutate` in
[`stryker.conf.json`](stryker.conf.json) lists. The E2E script selects the full workspace with `--workspace vitest.workspace.ts --project e2e`.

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
follow the [write-request procedure](.claude/skills/write-request/SKILL.md). Changes to the
user-facing guides follow the [asd-ste100 skill](.claude/skills/asd-ste100/SKILL.md) in its
STE-flavored mode. For branches,
commits, and pull requests, follow [commit-pr](.claude/skills/commit-pr/SKILL.md).

## Releases

The [publish workflow](.github/workflows/publish.yml) runs the integration specs and then
validates each push to `main`; once both pass, semantic-release calculates the next version from conventional commits since the last release.
Breaking changes release a major version, features release a minor version, and other conventional
commits release a patch version. The workflow publishes to npmjs.org with provenance and creates
the release tag and GitHub Release. The checked-in package version is a development placeholder;
do not bump it or create release tags manually.
