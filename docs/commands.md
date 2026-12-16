# Commands and run lifecycle

[Documentation](README.md) · [Project home](../README.md)

| Command                                              | Purpose                                                         |
| ---------------------------------------------------- | --------------------------------------------------------------- |
| `jig init [--no-agent]`                              | Create and check sandbox and configuration files.               |
| `jig build [--pull-agents]`                          | Prepare the sandbox image.                                      |
| `jig run [request.md \| -] [--id <id>] [--no-merge]` | Start or resume a run.                                          |
| `jig status <id>`                                    | Show the saved phase, branch, documents, feedback, and metrics. |
| `jig github implement --issue <number> [--id <id>]`  | Implement an issue and publish the outcome on GitHub.           |
| `jig presets`                                        | List available presets and their sources.                       |

| Option                  | Commands                                             | Behavior                                                                             |
| ----------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `--config <path>`       | `init`, `build`, `run`, `status`, `github implement` | Select a [configuration file](configuration.md).                                     |
| `--preset [name]`       | `build`, `run`, `github implement`                   | Apply a named [preset](presets.md). Omit its name to open the interactive picker.    |
| `--log-format <format>` | `init`, `build`, `run`, `github implement`           | Accepts `pretty` or `json`. Defaults to `pretty` in a terminal and `json` otherwise. |

Use `jig --version` to print the installed version and `jig <command> --help` for command help.

## Initialize and build

`jig init` writes `.sandcastle/Dockerfile`, `.sandcastle/.gitignore`, and a starter
`jig.config.json`. In a terminal it asks for missing agents, models, and credentials.
jig can propose and check the toolchain, setup command, and verification command in Docker.
Review and commit the generated files before starting a run.

With `--no-agent`, jig writes missing starter files and checks configured commands without
asking an agent to propose them. Set all four agent roles yourself. Without a
`verifyCommand`, it writes the files but cannot report a verified setup.

`jig build` builds when the Dockerfile or agent layer changes. `jig run` also builds
as needed. Use `jig build --pull-agents` to refresh unpinned agent CLIs even when
automatic updates are off. Both commands require all four agent roles, either in the
config or a preset.

## Start, inspect, and resume

```bash
jig run request.md
jig run request.md --id add-search
jig status add-search
jig run --id add-search
gh issue view 7 --json title,body -q '"# \(.title)\n\n\(.body)"' | jig run - --id issue-7
```

Without `--id`, jig names a new run after the request's first `# heading`, or its file
name, plus a random suffix. With a request and an existing id, it resumes only if the
request matches the saved one. An id without a request must identify a saved run.
Ids may contain lowercase letters, digits, and hyphens.
Use the same `--config` and `--preset` when resuming.

Pass `-` instead of a file to read the request from standard input. A piped request
without a `# heading` is named `stdin-<random>`. jig refuses empty input, and refuses
to read when standard input is a terminal. Resume a piped run with `--id` alone,
or pipe the same request again with that id.

A run that finishes its work ends `done`. Under the default `mergeMode: "manual"`, jig
describes the run and leaves its branch `jig/run/<id>` for you to review and merge. There
is nothing to resume. Under `mergeMode: "auto"`, jig merges the branch before the run
ends `done`.

`--no-merge` matters only under `mergeMode: "auto"`: the run finishes `done` without
merging and leaves its branch for you. The choice is saved with the run, so a resumed
run keeps it and the flag is ignored on resume.

Only one process can run a given id at a time. A run loses its lock if it could
not refresh the lock in time or if its lock file went away. Such a run saves
nothing more and fails with a message that says so. The step or save already under way
finishes first. Check that no other process is running
that id, then resume it. With `designGate: "checkpoint"`, read
the design and plan when the run pauses, then resume with `jig run --id <id>`.

## Outcomes and recovery

`jig run` exits 0 for every reported run outcome. Read
[`.jig/<id>/state/result.json`](operations.md#ci-outcome-handling) to distinguish them.
Command errors, such as invalid configuration, exit nonzero.

| Status    | Meaning                                                                                                                                        | Next action                                                                          |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `done`    | The run finished its work, merged under automatic merging or left on `jig/run/<id>`.                                                           | Review and merge an unmerged branch yourself. Resuming returns the saved result.     |
| `halted`  | Paused at the design checkpoint.                                                                                                               | Read the design and plan, then resume.                                               |
| `blocked` | A step could not continue, for example because of unresolved design findings or a planning or design-review agent that changed the repository. | Inspect the reason and fix its cause before resuming.                                |
| `stuck`   | A slice hit a cap or the final check still failed after repair.                                                                                | Finish by hand on `jig/run/<id>`, or start a new run. Resuming does no further work. |

Before upgrading jig, finish or discard open runs. jig loads a saved run only in the
format of the installed version. It refuses a run saved in an
`awaitingMerge` or `completed` phase as not valid and does not resume it. It also refuses a
run without the agent-call records, `jigVersion` and `savedAt` that every run carries. Finish such a run by hand
on `jig/run/<id>`, or start a new run.

The planning and design review agents must not change the repository. Before each of their agent calls,
jig checks that the run branch and the sandbox clone have no uncommitted changes. After the call,
jig checks that both still have the same commit, the same content and no uncommitted changes. If
a check fails, jig blocks the run and the reason names the step. jig keeps the changes and does
not retry the step. Remove the changes before you resume. If uncommitted changes remain, the
resumed run blocks again before it starts an agent.

A design blocked after re-review has spent its automatic revision allowance. Resuming
alone does not grant another revision. Use its findings to clarify a new request.

Git is the record of whether a run merged: jig keeps no merge history. Before merging,
it checks whether the run branch is already in the base branch. The check finds a plain,
squash, or rebase merge, including one on the base branch's remote that you have not
pulled. If the branch is already in the base branch, the run finishes `done` without
merging again.

Automatic merging requires a clean operator working tree. Resolve conflicts or unrelated
local changes before resuming a blocked merge. A blocked merge resumed under
`mergeMode: "manual"` finishes `done` without merging.

## Implement a GitHub issue

```bash
jig github implement --issue 42
jig github implement --issue 42 --id fix-the-login-form-1a2b3c4d
```

Run from the default branch of a repository with an `origin` you can push to.
Set `GITHUB_TOKEN` (or `GH_TOKEN`) with permission to read issues, open pull requests
and comment on issues and pull requests. `GITHUB_REPOSITORY=owner/repo` overrides the identity inferred
from an HTTPS or SSH GitHub origin. Configure Git push authentication separately.

Each invocation fetches the issue and uses its current title and body as the request.
Without `--id`, it starts a fresh run with its own branch and pull request, and logs the run id
and the command that resumes it. `--id <id>` resumes that run when it exists and otherwise starts
a new run with that id. jig refuses to resume a run whose saved request differs from the issue as
it reads now, for example after someone edited the issue. It then publishes nothing.

Omit `--id` to start a fresh run from the current issue. See
[resuming issue runs](operations.md#github-issue-implementation) for repository requirements
after an interruption.

- A finished (`done`) run with changes opens a ready PR. Review and merge it on GitHub. The PR body is
  the run's [pull request description](operations.md#pull-request-description).
- A stuck run with commits opens a draft PR with a conversation comment containing the
  findings, including any outstanding verification failure.
- A finished run without changes, a stuck run without commits, or a halted or blocked run
  posts its outcome on the issue. The comment for a halted or blocked run includes the
  `jig github implement --issue <number> --id <id>` command that resumes it.
- Changes under `.github/workflows/` prevent publication of the run branch. The issue
  comment lists the affected paths.

The command prints the URL of the PR or issue comment. For draft PRs it also prints the
findings comment URL.
