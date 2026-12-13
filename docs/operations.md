# Run artifacts, CI, and observability

[Documentation](README.md) · [Project home](../README.md)

## Run artifacts

Local artifacts live in `.jig/<id>/state/`. jig writes `result.json` and the available
documents each time `jig run` reports an outcome. `jig status <id>` lists the documents
available on the current machine.

| File                | Contents                                                                                                                                                        |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `result.json`       | Outcome fields: `status` (`done`, `halted`, `blocked`, `stuck`), `complete` (true for `done`), `blockedReason`, and `metrics`; see [run metrics](#run-metrics). |
| `design.md`         | Current design, including any revisions requested during design review.                                                                                         |
| `plan.md`           | Current implementation plan.                                                                                                                                    |
| `design-review.md`  | Review findings, evidence, uncertainty, planner responses, and unresolved decisions.                                                                            |
| `PR_DESCRIPTION.md` | Generated pull request description with a metrics summary; see [pull request description](#pull-request-description).                                           |
| `run.log`           | Run log.                                                                                                                                                        |
| `metrics.jsonl`     | One record per step and per step retry this machine ran, including planning and design review. It holds no agent-call records.                                  |

`design-review.md` preserves the documents as first reviewed and indicates how far
the review progressed. A pending review is never reported as approved. Unresolved
findings also appear in the saved run's `blockedReason`, which `jig status` can show
on a machine without the local report files.

## Run metrics

`metrics` in `result.json`, the summary line of `jig status` and the footer of
`PR_DESCRIPTION.md` report two scopes:

- **Whole run** (`wholeRun`): every agent call the run saved in its state, on any machine
  and in any invocation: `calls`, and `costUsd` and `tokens` with `costReported` and
  `tokensReported`, the number of calls each total covers. Cost and tokens are what the
  agents reported; jig does not estimate them. A total is absent, and shown as unknown,
  when no call reported it, so unknown usage never reads as zero; a total that only some
  calls reported names how many of them it covers.
- **This machine** (`thisMachine`): `steps`, `retries`, `reviewRounds`, `slicesCommitted`,
  `linesChanged` and `durationMs`, from `metrics.jsonl` on the machine that reports them.

Each agent call, a correction after unusable output and each retried attempt included, is
one record in the run's saved state. A record names the call's role, the agent and model
alias the config chose for it, when it started, how long it took, whether it completed, went
idle past `agentIdleTimeoutSeconds` or failed otherwise, and the usage the agent reported;
it holds no prompt or reply. The record schema is `agentCallSchema` in
[`src/domain/agent-call.ts`](../src/domain/agent-call.ts).

Call records reach the saved state with the saves the run already makes: after each step,
when a step blocks the run, and when a run leaves a pause. A call still running when the
process stops, and calls finished after the last save of a process that died or of a step
that failed fatally, are not recorded, so an interrupted run's whole-run totals are lower
bounds.

## Pull request description

`PR_DESCRIPTION.md` is written for every run that reaches the description step, merged or not.
A GitHub issue run uses the same text as its pull request body and adds the line that closes
the issue; see [GitHub issue implementation](#github-issue-implementation).

The description opens with the describer agent's narrative: the repository's pull request
template, or jig's default one, filled in from the run's commits and diff, explaining what
changed, why, where to look, and the decisions and limits behind it. When the describer fails, the repository's
template or a short summary of the plan takes its place. jig then appends sections it builds
from the recorded run state alone, which the narrative cannot replace:

- **Verification by jig**: the verify command each slice passed in the sandbox, or why it was
  not verified.
- **Whole-run final check**: what the final check decided, or the slice review evidence the run
  reused instead.
- **Deviations by jig**, when anything did not land: every slice that was not approved, with its
  status, its stop reason when it got stuck, and its last reviewer feedback in full, followed by
  any unresolved final-check findings. A slice that is not stuck has no recorded stop reason, and
  the description says so.
- **Design** and **Plan**, collapsed. Each plan step heading is marked `✅ done` when at least
  one slice claims it and every slice that claims it is approved, and `❌ not done` otherwise,
  with the same evidence for the unfinished slices repeated beneath it.

## CI outcome handling

`jig run` exits 0 for every reported run outcome, including `blocked` and `stuck`.
Command errors exit nonzero. Automation must inspect `result.json` as well as the
exit code; see [outcomes and recovery](commands.md#outcomes-and-recovery) for the
meaning of each status. A run that finishes its work writes `status: "done"` and
`complete: true`, whether jig merged its branch or left it for you; ask Git whether
`jig/run/<id>` is in the base branch when you must know.

Pass an explicit run id and preset name in CI, for example:

```bash
jig run request.md --id ci-example --preset claude-only --log-format json
```

Provision Docker and the [agent credentials](authentication.md) before invoking jig.
Use a new id for each new request; an existing id resumes its saved run.
Set `JIG_IMAGE_CACHE=gha` to use the GitHub Actions cache through buildx.

## Saved state and remote resume

`runStores` defaults to `["local"]`. Add `"git-remote"` to save state under
`refs/jig/<id>` and push the run branch to `origin`, allowing another machine to resume.

Use the same config and preset when resuming. `jig status` reads the saved state without
updating local branches.

Every copy of a run carries its run ID, its agent-call records, and, stamped by each save,
the save counter `revision`, the `jigVersion` that saved it and the save time `savedAt`.
One save writes the same values to every configured store. The schema of a saved run is
`runStateSchema` in [`src/domain/run-state.ts`](../src/domain/run-state.ts).

### Custom stores

A `runStores` entry can also name a module path. The module default-exports a factory
with this interface:

```text
({ repoRoot }) => ({ load(runId), save(state), peek?(runId) })
```

`status` uses `peek`, falling back to `load` when it is absent. Returned state is
validated as a run. `load` and `peek` return a run object, or `null`/`undefined` when
absent; `save` receives the run object. Methods may be asynchronous. See the
[module store adapter](../src/adapters/run-store/repository-run-stores.ts) for the module contract.

## Logs and tracing

`--log-format json` enables structured logs and is the default outside a terminal.
Each run also logs to `.jig/<id>/state/run.log`.

Set `OTEL_EXPORTER_OTLP_ENDPOINT` or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` to turn telemetry on:
jig exports the run as an OpenTelemetry trace, exports the records of its run log as OpenTelemetry
logs, and enables Claude Code's telemetry in the sandbox. Traces and logs share one service name,
`OTEL_SERVICE_NAME` or `jig`.

An exported record written during a step carries that step's trace id and span id. A record
written outside a step — when the invocation resumes the run, between steps, and when it halts,
blocks, fails or finishes — carries the span of the run's invocation. The record that reports how
the invocation ended is exported before jig exits. The run log file and JSON console lines carry
the same span as `trace_id`, `span_id` and `trace_flags`.

`OTEL_EXPORTER_OTLP_LOGS_PROTOCOL`, or else `OTEL_EXPORTER_OTLP_PROTOCOL`, chooses how run logs
are exported: `http/protobuf` (the default), `http/json` or `grpc`. Run logs go to
`OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` as given. Without it, over HTTP they go to
`OTEL_EXPORTER_OTLP_ENDPOINT` with `/v1/logs` appended, or else to `http://localhost:4318/v1/logs`;
over gRPC they go to `OTEL_EXPORTER_OTLP_ENDPOINT` as given, or else to `http://localhost:4317`.
Traces always use OTLP/HTTP. For every exporter setting, such as headers and timeouts, a
per-signal variable (`OTEL_EXPORTER_OTLP_LOGS_*`, `OTEL_EXPORTER_OTLP_TRACES_*`) takes precedence
over the common `OTEL_EXPORTER_OTLP_*` one;
[pino-opentelemetry-transport](https://github.com/pinojs/pino-opentelemetry-transport#configuration)
reads the log settings. With only `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` set, run logs still go to
the default endpoint of their protocol unless `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` names another; no
variable turns log export off while traces are on. A log export that fails is reported on the
console and the run carries on; one that cannot start leaves the run without telemetry.

Every `OTEL_*` variable is forwarded to the container, including `OTEL_EXPORTER_OTLP_HEADERS`.
Each Claude Code call's exported log records carry the trace id and span id of the jig step in
which it runs. The endpoint must be reachable from inside the container; `localhost` there refers
to the container itself.

## GitHub issue implementation

After an interruption, rerun `jig github implement --issue <number>` from the original
clone. A different clone can resume if it has access to the saved run commit, for
example after the run branch has been published to `origin`. Issue runs save state to
the remote during execution and publish the run branch when opening a PR.

Keep `refs/jig/<id>` and `refs/jig/_orchestration` on the remote to preserve run state
and publication records. Repeating the same outcome reuses the existing PR or comment.
See [GitHub command outcomes](commands.md#implement-a-github-issue).
