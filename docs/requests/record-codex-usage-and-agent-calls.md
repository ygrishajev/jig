# Record Codex token usage and count agent calls accurately

Treat this request as self-contained. It is one metrics change for one PR. Do not
assume access to a planning conversation or another request.

Start only after [issue #4](https://github.com/ygrishajev/jig/issues/4) has merged. #4
saves one call record per agent invocation in run state, and the metrics summary reads
agent calls, cost and tokens from those records; `metrics.jsonl` holds no agent-call
records. This request fills the usage fields of that call record.

## What

Show token usage for Codex agents in jig run results. Count every agent invocation
even when its provider reports no usage, and avoid presenting unknown cost as zero.

## Why

Recent runs used Codex for planning and review, but their saved metrics contained
only Claude implementer usage. A run could report zero agent calls or zero cost even
after Codex agents worked. That makes comparisons between runs misleading.

## Context and targets

jig is a TypeScript CLI. Agent calls run inside a sandbox. External event parsing
belongs in `src/adapters/sandcastle/`; metrics aggregation belongs in
`src/observers/`; call records are saved in run state (`src/domain/run-state.ts`). Specs are
colocated and use ports and fakes. Read `docs/architecture.html` and applicable
`.claude/rules/` before changing code.

Current behavior to inspect:

- `src/adapters/sandcastle/agents.ts` configures Codex through
  `@ai-hero/sandcastle` with session capture disabled.
- Sandcastle runs `codex exec --json`. Its raw `turn.completed` line carries a
  `usage` object with `input_tokens`, `cached_input_tokens`, and `output_tokens`.
  The installed Sandcastle version also parses that event internally, but jig's
  `SandcastleSession.publishAgentEvent` currently reads raw lines for usage.
- Codex's JSONL processor copies `usage.total` into `turn.completed.usage`, so
  that event reports a cumulative session total, not one turn's usage. On
  `codex exec resume`, Codex restores the latest recorded token snapshot when
  one exists. `thread.started.thread_id` identifies the session in the stream.
  If the processor has no token snapshot, it emits a default, all-zero usage
  object; zeros alone do not prove that no tokens were used. See the
  [JSONL processor](https://github.com/openai/codex/blob/61f59108263da04deaacd51f12991b454d6b6b52/codex-rs/exec/src/event_processor_with_jsonl_output.rs#L119-L130),
  [resume restoration](https://github.com/openai/codex/blob/61f59108263da04deaacd51f12991b454d6b6b52/codex-rs/core/src/session/mod.rs#L1802-L1844),
  and [stream event definition](https://github.com/openai/codex/blob/61f59108263da04deaacd51f12991b454d6b6b52/codex-rs/exec/src/exec_events.rs#L40-L43).
- A correction after unparseable output uses `codex exec resume --last` in
  `sandcastle-session.ts`. It follows the call being corrected immediately,
  but `--last` selects the most recent Codex session in the sandbox regardless
  of role. Do not change this resume behavior in this request.
- `src/adapters/sandcastle/usage.ts` recognizes Claude `result` and OpenCode
  `step_finish`, but not Codex `turn.completed`.
- OpenCode may report multiple usage events within an invocation; Codex or another
  provider may report none. Usage-event count is therefore not invocation count.
- `formatSummary` always renders a dollar amount, even when all recorded costs are
  unknown.

## Required behavior

### Codex usage

- Parse validated Codex `turn.completed` usage from the raw agent stream, without
  reading private login files, enabling session capture, or writing raw stream
  payloads into metrics. Ignore malformed or incomplete usage safely.
- Record uncached input as `input_tokens - cached_input_tokens`, cache read as
  `cached_input_tokens`, and output as `output_tokens`. Validate that counts are
  nonnegative and cached input does not exceed total input. Do not double-count
  cached input in summary totals.
- Treat cache writes, reasoning tokens, and dollar cost as unknown when Codex does
  not report them. Do not infer an API price from the model name or a ChatGPT login.
  Preserve the meaning of existing Claude and OpenCode records. If a shared
  numeric token shape requires zero for unavailable categories, expose their
  availability separately so zero is not mistaken for an observed value.
- Account for every usage event a provider actually reports, including multiple
  events within one agent invocation, without counting the same event twice.
  For Codex, account for each increase in the cumulative total, not the sum of
  the completion values.

### Codex resume accounting

- Keep one trustworthy `{ threadId, lastTotal }` baseline for the immediately
  resumable Codex session. Clear it when every fresh, non-resumed Codex call
  starts, including calls after another role ran. Read `thread_id` from that
  call's `thread.started` event; do not read Codex session files.
- For a fresh call, start from a zero baseline and record each complete, valid
  increase in its cumulative total, saving that total with the thread ID. For
  a resumed call, record the field-by-field difference only when its thread ID
  matches the saved baseline and no field decreased. Replace the baseline with
  each accepted total.
- If the completion is absent, malformed, incomplete, or all zero, or its
  thread ID is absent, record tokens as unknown and invalidate the baseline.
  A different thread ID on resume, a decreasing field, or a zero difference
  on resume is also unknown: never treat the new total as this call's usage.
  If a call lacks trustworthy usage, a later resume cannot reliably split the
  cumulative total between those calls, even when the later total is larger
  than an older baseline. Both calls still count as invocations. Unknown tokens
  must never appear as measured zero.

### Invocation and reporting

- Write usage into the call record of the invocation that reported it. Several usage
  events in one invocation add up in that one record; an invocation without usage
  keeps its record with usage unknown.
- In `result.json`, CLI status, and description summaries, distinguish known cost
  from incomplete or unavailable cost. Never render an all-unknown run as `$0.00`.
  Keep existing result fields usable by old consumers where practical.
- Do not fabricate historical Codex usage from `agents.log`, estimate tokens from
  visible text, or expose credentials in logs or result files.

## Tests

- Parse representative Codex completion lines, including cached and uncached
  input, malformed counts, missing usage, and unrelated events. Keep Claude and
  OpenCode parsing tests passing.
- Exercise a fake Sandcastle agent stream so Codex usage reaches the call record in run state.
  Assert one invocation with no usage still counts, and multiple usage events in
  one invocation do not create multiple calls.
- Pin the Codex baseline lifecycle: a fresh total followed by a larger total
  on resume with the same thread ID counts only the difference; successive
  valid totals count each increase once; a fresh call clears an older baseline.
- Cover a fresh call with no completion total followed by resume, and a fresh
  call with malformed, incomplete, or all-zero usage followed by resume. Usage
  stays unknown rather than subtracting an older total. Also cover a resumed
  call with a missing or different thread ID, a decreasing field, a zero
  difference, or no valid completion; it invalidates the baseline while the
  invocation still counts.
- Verify reporting for known cost, partially known cost, and no known cost.
- Assert observable events, persisted records, and totals; do not assert exact
  prompt wording or hand-count tokens from agent prose.

## Verify

From the repository root, run exactly:

```sh
npm run validate -- --skip test:mutation
```

Do not run bare `npm run validate` or mutation testing for this request. Run focused
specs while working.

## Done when

- [ ] Codex token usage appears in new run metrics with correct cache accounting.
- [ ] Resumed Codex calls count only verified session-total increases; calls
      without a trustworthy baseline report unknown token usage.
- [ ] Agent-call count reflects invocations, including calls with missing usage.
- [ ] Unknown Codex cost is distinguishable from a measured zero cost.
- [ ] No credentials or raw Codex stream payloads enter saved run state.
- [ ] The exact verification command above passes.
