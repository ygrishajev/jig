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
The default includes build, typecheck, lint, duplication, dependencies, formatting, unit specs with
coverage, integration specs, and secret scanning. Mutation testing is omitted and reported as such;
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
npm run test:coverage    # unit specs, Vitest V8, text + HTML + LCOV
npm run format:check
npm run test:mutation    # StrykerJS on unit specs, slow
npm run test:mutation -- --mutate src/steps/slice.ts # one file
npm run test:redundancy  # unit specs that may add nothing on this branch, slow
npm run secretlint
```

Lint checks production functions for cyclomatic complexity above 10 (errors) and
cognitive complexity above 15 (errors), using ESLint and SonarJS respectively.
Duplication checks fail when jscpd finds duplicated production code with its default clone
size settings; specs are excluded. Reports go to `reports/duplication/`, and coverage reports
go to `coverage/`. Stryker remains the mutation-testing tool.

`npm run test:redundancy` runs Stryker on the sources this branch changes since it left local
`main` — committed, uncommitted or untracked, plus the source beside each changed unit spec — as
far as `mutate` in `stryker.conf.json` selects them. It lists the covering tests that kill no
mutant and those whose every kill another test shares, each with its spec path and full name. The
lists are advisory and never fail the command; a branch that changes no such source runs nothing.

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
