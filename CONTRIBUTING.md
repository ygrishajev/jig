# Contributing

[Project home](README.md) · [Documentation](docs/README.md)

Read [the house rules](AGENTS.md) and the applicable files in [.claude/rules/](.claude/rules/)
before making changes. Specs sit beside the code they cover.

## Setup

```bash
git clone https://github.com/ygrishajev/jig.git
cd jig
npm ci
npm run build
npx husky
```

Install scripts are disabled, so run `npx husky` to enable the Git hooks.
Use `npm run dev -- <command>` during development, or `npm run install:local` to install
a built package globally.

## Validation

Use the development Node version pinned in `package.json` through Volta. The STE check also
needs `python3` on your `PATH`.

`npm run validate` runs the default validation checks and fails when any check fails. Name
checks to run only those, or pass `--skip` to leave checks out. `npm run validate -- --help` lists
the checks you can name. Mutation testing is not a default check: name `test:mutation` to run it.

```bash
npm run validate
npm run validate -- lint typecheck
npm run validate -- --skip test:integration
npm run validate -- --skip test:coverage
npm run validate -- --help
```

```bash
npm test                 # unit specs
npm run test:integration # specs on real git and processes
npm run lint
npm run lint:duplication
npm run lint:dependencies
npm run lint:exports
npm run lint:docs        # relative links in tracked Markdown
npm run lint:ste         # STE prose in the public guides, needs python3
npm run test:coverage    # unit specs, fails below the coverage floors
npm run format:check
npm run test:mutation    # slow
npm run test:mutation -- --mutate src/steps/slice.ts # one file
npm run test:redundancy  # unit tests that add no kill on this branch's changed sources
npm run secretlint
```

When `npm run lint:exports` reports a value export that only specs or `tests/support/` import,
test it through its production caller, as the
[testing conventions](.claude/rules/testing-conventions.md#description) require.

A spec that starts a process or works on a real repository is named `*.integration.spec.ts`; lint
rejects a unit spec that imports what it needs to do so.

Every pull request must pass `npm run validate -- --skip test:integration`.

## Live E2E

The live E2E check requires Docker and makes real agent calls. `npm test`,
`npm run test:integration` and `npm run validate` do not run it. To run it, follow the
[live end-to-end guide](docs/testing.md).

## Code map

Download the [interactive architecture map](docs/architecture.html) and open it in a browser;
GitHub displays HTML as source. [Source ownership](docs/ownership.md) says which owner under
`src/` new code belongs to.

Changes to agent prompts and request files follow the
[write-request procedure](.claude/skills/write-request/SKILL.md). Changes to the user-facing guides
follow the [asd-ste100 skill](.claude/skills/asd-ste100/SKILL.md) in its STE-flavored mode. For
branches, commits, and pull requests, follow [commit-pr](.claude/skills/commit-pr/SKILL.md).

## Releases

Each push to `main` publishes the package to npm. The next version comes from the conventional
commits since the last release: a breaking change releases a major version, a feature a minor
version, and any other conventional commit a patch version. Do not bump the checked-in package
version or create release tags manually.
