# Run artifacts, CI, and observability

[Documentation](README.md) · [Project home](../README.md)

## Run artifacts

Local artifacts live in `.jig/<id>/state/`. jig writes `result.json` and the available
documents each time `jig run` reports an outcome. `jig status <id>` lists the documents
available on the current machine. The full output of failed verifications is in
`.jig/<id>/output/`. See [failed verification output](#failed-verification-output).

| File                | Contents                                                                                                                                                        |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `result.json`       | Outcome fields: `status` (`done`, `halted`, `blocked`, `stuck`), `complete` (true for `done`), `blockedReason`, and `metrics`. See [run metrics](#run-metrics). |
| `design.md`         | Current design, including any revisions requested during design review.                                                                                         |
| `plan.md`           | Current implementation plan.                                                                                                                                    |
| `design-review.md`  | Review findings, evidence, uncertainty, planner responses, and unresolved decisions.                                                                            |
| `PR_DESCRIPTION.md` | Generated pull request description with a metrics summary. See [pull request description](#pull-request-description).                                           |
| `run.log`           | Run log.                                                                                                                                                        |
| `metrics.jsonl`     | One record per step and per step retry this machine ran, including planning and design review. It holds no agent-call records.                                  |

### Failed verification output

When a slice verification fails, jig shows an excerpt of its output in the slice feedback, the
implementer prompt and the findings comment. An excerpt holds the beginning and the end of the
output, up to 3,000 characters. A marker between them gives the number of characters that the
excerpt leaves out. jig uses the same excerpt for a failed final check, a failed setup command
and a failed `jig init` check.

When the output is longer than its excerpt, jig saves all of it in `.jig/<id>/output/`, in a new
file for each failure. jig never changes or removes these files. jig copies the file of the
unresolved failure into the sandbox before each implementer attempt, a resumed run included. The
copy is outside the repository clone, so it adds no change and no commit. The implementer prompt
gives the path of the copy. When the file is not on this machine, or the copy fails, the prompt
tells the implementer to use the excerpt.

The saved output stays on this machine. jig does not push it, save it in the run state, or put
it in a pull request or a comment. The findings comment gives only the file name.
`jig status <id>` lists the saved files. It also shows the file of the current failure, or says
that this machine does not have it. A later passed verification removes the current failure.

`design-review.md` preserves the documents as first reviewed and indicates how far
the review progressed. A pending review is never reported as approved. Unresolved
findings also appear in the saved run's `blockedReason`, which `jig status` can show
on a machine without the local report files.

## Run metrics

`metrics` in `result.json`, the summary line of `jig status` and the footer of
`PR_DESCRIPTION.md` report two scopes:

- **Whole run** (`wholeRun`): every agent call the run saved in its state, on any machine
  and in any invocation. It reports `calls`, `costUsd` and `tokens`. `costReported` and
  `tokensReported` give the number of calls that the `costUsd` and `tokens` totals cover.
  `tokensIncomplete` gives how many of the calls in `tokens` hold an incomplete subtotal.

  Cost and tokens are what the agents reported. jig does not estimate them. A total is absent,
  and shown as unknown, when no call reported it, so unknown usage never reads as zero. A total
  that only some calls reported names how many of them it covers. A total that holds incomplete
  subtotals says how many calls are incomplete. `tokens` counts cached input once, as cache
  reads.

- **This machine** (`thisMachine`): `steps`, `retries`, `reviewRounds`, `slicesCommitted`,
  `linesChanged` and `durationMs`, from `metrics.jsonl` on the machine that reports them.

Each agent call, a correction after unusable output and each retried attempt included, is
one record in the run's saved state. A record names:

- the call's role
- the agent and model alias the config chose for it
- when it started
- how long it took
- whether it completed, went idle past `agentIdleTimeoutSeconds` or failed otherwise
- the usage jig accepted for it

A record holds no prompt or reply.

### Codex usage

Codex reports no cost, so a Codex call's cost is unknown. jig does not price it from the model
or the login. Each `turn.completed` event in the stream of `codex exec --json` carries the
running total of its Codex session, not one turn's usage. jig therefore records each verified
increase of that total:

- uncached input (`input_tokens` minus `cached_input_tokens`) as `input`
- `cached_input_tokens` as `cacheRead`
- `output_tokens` as `output`

Cache writes and reasoning tokens stay unknown. A fresh call counts from zero. A correction
resumes the last Codex session with `codex exec resume --last`. The correction counts only what
it adds to the total the call before it ended on, provided both name the same `thread.started`
thread. A repeated total within a call counts once.

A call loses its accounting at the first of these gaps:

- a line that is not JSON
- a completion or thread event without valid counts
- a thread it cannot match
- a total that falls
- a first completion that adds nothing to the total it starts from
- a failure or idle timeout

A call that ends without a valid completion has no accounting to lose. When a call loses its
accounting, its record keeps what was accepted before the gap, marked `tokensIncomplete: true`.
A call with nothing accepted has no usage at all. The resume after such a call cannot split the
session total between the two calls, so its usage is unknown too. A gap retracts no usage
already reported and adds no usage event of its own. Claude and opencode report what
each event used, so their usage events add up.

Call records reach the saved state with the saves the run already makes. The run saves after
each step, when a step blocks the run, and when a run leaves a pause. These calls are not
recorded:

- a call still running when the process stops
- calls finished after the last save of a process that died or of a step that failed fatally

An interrupted run's whole-run totals are therefore lower bounds.

## Pull request description

`PR_DESCRIPTION.md` is written for every run that reaches the description step, merged or not.
A GitHub issue run uses the same text as its pull request body and adds the line that closes
the issue. See [GitHub issue implementation](#github-issue-implementation).

When a pull request template exists but jig cannot read it, the run stops at the description
step. The error names the file and the cause. Repair or remove the file, then resume the run
with `jig run --id <run-id>`.

The description opens with the describer agent's narrative. The describer completes the
repository's pull request template, or jig's default one. It takes the problem and why it
matters from the run's request, and the change from the run's commits and diff. The narrative
starts with the problem. Then it explains the change, where to look, and the decisions and limits
behind it. It leaves out what the request does not say. The narrative contains no issue
reference, even when the template asks for one.
When the describer fails, the repository's template or a short summary of the plan takes its place. jig then appends sections it builds
from the recorded run state alone, which the narrative cannot replace:

- **Verification by jig**: the verify command each slice passed in the sandbox, or why it was
  not verified.
- **Whole-run final check**: what the final check decided, or the slice review evidence the run
  reused instead.
- **Deviations by jig**, when anything did not land. Every slice that was not approved appears
  with its status, its stop reason when it got stuck, and its last reviewer feedback in full.
  Any unresolved final-check findings follow. A slice that is not stuck has no recorded stop reason, and
  the description says so.
- **Design** and **Plan**, collapsed. Each plan step heading is marked `✅ done` when at least
  one slice claims it and every slice that claims it is approved. Otherwise the heading is
  marked `❌ not done`, with the same evidence for the unfinished slices repeated beneath it.

## CI outcome handling

`jig run` exits 0 for every reported run outcome, including `blocked` and `stuck`.
Command errors exit nonzero. A run that loses its lock is one, and its `result.json` may
describe an earlier invocation. Automation must inspect `result.json` as well as the
exit code. See [outcomes and recovery](commands.md#outcomes-and-recovery) for the
meaning of each status.

A run that finishes its work writes `status: "done"` and
`complete: true`, whether jig merged its branch or left it for you. Ask Git whether
`jig/run/<id>` is in the base branch when you must know.

Pass an explicit run id and preset name in CI, for example:

```bash
jig run request.md --id ci-example --preset claude-only --log-format json
```

Provision Docker and the [agent credentials](authentication.md) before invoking jig.
Use a new id for each new request. An existing id resumes its saved run.
Set `JIG_IMAGE_CACHE=gha` to use the GitHub Actions cache through buildx.

## Saved state and remote resume

`runStores` defaults to `["local"]`. Add `"git-remote"` to save state under
`refs/jig/<id>` and push the run branch to `origin`, allowing another machine to resume.

Use the same config and preset when resuming. `jig status` reads the saved state without
updating local branches.

Every copy of a run carries its run ID and its agent-call records. Each save also stamps the
copy with the save counter `revision`, the `jigVersion` that saved it and the save time `savedAt`.
One save writes the same values to every configured store.

### Custom stores

A `runStores` entry can also name a module path. The module default-exports a factory
with this interface:

```text
({ repoRoot }) => ({ load(runId), save(state), peek?(runId) })
```

`status` uses `peek`, falling back to `load` when it is absent. Returned state is
validated as a run. `load` and `peek` return a run object, or `null`/`undefined` when
absent. `save` receives the run object. Methods may be asynchronous.

## Logs and tracing

`--log-format json` enables structured logs and is the default outside a terminal.
Each run also logs to `.jig/<id>/state/run.log`.

Set `OTEL_EXPORTER_OTLP_ENDPOINT` or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` to export the
run as an OpenTelemetry trace and enable Claude Code's telemetry in the sandbox. Telemetry covers
the whole command, including cleanup and, for `jig github implement`, the GitHub publication.
Each invocation's `jig.run` span contains `jig.stage planning`, `jig.stage implementing` and
`jig.stage delivering`, with a `jig.slice <id>` span per slice inside implementing. Each step
is a `jig.step <phase/action>` span beneath its stage or slice, carrying the slice's attempt.

While telemetry is on, jig also exports its own log records when `OTEL_EXPORTER_OTLP_ENDPOINT` or
`OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` is set. A record written during a run carries the trace id and
span id of the innermost step, slice, stage or run it was written in. Records written outside a
run, such as configuration warnings and publication progress, carry no trace context.

- With only `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, jig exports traces and no log records.
- `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` alone starts no telemetry: nothing is exported and no
  `OTEL_*` variable reaches the sandbox.
- `OTEL_LOGS_EXPORTER=none` turns off log export for jig and, since it is forwarded, for the
  agents in the sandbox. Traces are still exported.

Each Claude Code call's exported log records carry the trace id and span id of the jig step
in which it runs. Every `OTEL_*` variable is forwarded to the container, including
`OTEL_EXPORTER_OTLP_HEADERS`. The endpoint must be reachable from inside the container.
Inside the container, `localhost` refers to the container itself.

## GitHub issue implementation

After an interruption, rerun `jig github implement --issue <number> --id <id>` from the
original clone, with the run id the interrupted invocation logged or its issue comment
names. Without `--id` the command starts a fresh run instead. A different clone can resume
if it has access to the saved run commit, for example after the run branch has been
published to `origin`. Issue runs save state to the remote during execution and publish
the run branch when opening a PR.

Keep `refs/jig/<id>` and `refs/jig/_orchestration` on the remote to preserve run state
and publication records. Repeating the same outcome of a run reuses its existing PR or
comment. Separate runs of the same issue publish separately. Publication records saved by an
earlier jig version are discarded.
See [GitHub command outcomes](commands.md#implement-a-github-issue).
