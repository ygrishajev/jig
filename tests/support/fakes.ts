import { faker } from '@faker-js/faker';
import { panic, Result } from 'better-result';
import { execa } from 'execa';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ZodType } from 'zod';

import {
  type ConfigContents,
  ConfigNotJson,
  type ConfigSource,
  ConfigUnreadable,
  ConfigUnwritable,
} from '../../src/config/config-source.js';
import {
  type PresetCandidate,
  type PresetLabel,
  PresetNotFindable,
  PresetNotJson,
  type PresetSource,
  PresetsUnlistable,
  PresetUnreadable,
} from '../../src/config/preset-source.js';
import type { PresetName } from '../../src/config/presets.js';
import type { AgentCall as RecordedAgentCall } from '../../src/domain/agent-call.js';
import { type OutputFileName, outputFileNameSchema } from '../../src/domain/diagnostics.js';
import type { RunEvent } from '../../src/domain/events.js';
import type { RunId } from '../../src/domain/run-id.js';
import type { RunState } from '../../src/domain/run-state.js';
import {
  AgentOutputInvalid,
  type AgentRole,
  type AgentRunFailed,
  type AgentRunInput,
  type AgentSession,
  type ExecResult,
  type FileNotStaged,
  SandboxUnavailable,
} from '../../src/ports/agent-session.js';
import { FailedOutputNotSaved, type FailedOutputs } from '../../src/ports/failed-outputs.js';
import type { GitCommandFailed } from '../../src/ports/git-failures.js';
import type { Clock, EventSink } from '../../src/ports/observability.js';
import type { PendingAgentCalls } from '../../src/ports/pending-agent-calls.js';
import type { RunLock } from '../../src/ports/run-lock.js';
import { RunLockLost } from '../../src/ports/run-state-failures.js';
import type { RunStore, RunStoreFailure } from '../../src/ports/run-store.js';
import { anAgentCall, aPresetLabel } from './builders.js';

/**
 * What the fake agent does for one call: write files into the worktree, return structured output,
 * fail the way a real agent does (a value), or crash the way a bug does (a throw). A turn may also
 * be the last its sandbox survives.
 */
export type AgentScript =
  | {
      files: Record<string, string>;
      deletes?: string[];
      output?: unknown;
      takesSandboxDown?: SandboxUnavailable;
    }
  | { output: unknown; takesSandboxDown?: SandboxUnavailable }
  | { fail: AgentRunFailed }
  | { crash: Error };

export interface AgentCall extends AgentRunInput {
  kind: 'run' | 'runForOutput';
}

/** Plays scripted turns per role, in order, the way a real agent working in `worktreePath` would. */
export class FakeAgentSession implements AgentSession {
  readonly calls: AgentCall[] = [];
  readonly commands: string[] = [];
  readonly recorded: RecordedAgentCall[] = [];
  private readonly queues = new Map<AgentRole, AgentScript[]>();
  private recording?: PendingAgentCalls;

  sandboxDown?: SandboxUnavailable;

  constructor(
    readonly sandboxPath: string,
    /**
     * A `SandboxUnavailable` plays a sandbox that could not run the command at all; the session is
     * handed back so a command can take its own container down as it ends.
     */
    private readonly execResult: (
      command: string,
      session: FakeAgentSession,
    ) => ExecResult | SandboxUnavailable | Promise<ExecResult | SandboxUnavailable> = () => ({
      exitCode: 0,
      output: '',
    }),
    /** The run's worktree on the host, which the real session reports and agents never touch. */
    readonly worktreePath: string = sandboxPath,
  ) {}

  script(role: AgentRole, ...turns: AgentScript[]) {
    this.queues.set(role, [...(this.queues.get(role) ?? []), ...turns]);
    return this;
  }

  /** Records each call it finishes in `calls`, the way the real session does for its run. */
  recordCallsTo(calls: PendingAgentCalls) {
    this.recording = calls;
    return this;
  }

  async run(input: AgentRunInput): Promise<Result<void, AgentRunFailed>> {
    this.calls.push({ ...input, kind: 'run' });
    const turn = this.nextTurn(input.role);
    if ('crash' in turn) throw turn.crash;
    if ('fail' in turn) return Result.err(turn.fail);
    if ('files' in turn) await this.work(turn);
    this.takeSandboxDownWith(turn);
    return Result.ok();
  }

  async runForOutput<T>(
    input: AgentRunInput & { schema: ZodType<T> },
  ): Promise<Result<T, AgentRunFailed | AgentOutputInvalid>> {
    this.calls.push({ role: input.role, prompt: input.prompt, kind: 'runForOutput' });
    const turn = this.nextTurn(input.role);
    if ('crash' in turn) throw turn.crash;
    if ('fail' in turn) return Result.err(turn.fail);
    if ('files' in turn) {
      await this.work(turn);
      if (turn.output === undefined) {
        return Result.err(new AgentOutputInvalid({ message: 'The reply tagged no output' }));
      }
    }
    this.takeSandboxDownWith(turn);
    if (!('output' in turn)) throw new Error(`The ${input.role} turn has no output scripted`);
    const parsed = input.schema.safeParse(turn.output);
    return parsed.success
      ? Result.ok(parsed.data)
      : Result.err(new AgentOutputInvalid({ message: parsed.error.message }));
  }

  /** The sandbox this session stands in for is gone: a dead container runs neither git nor commands. */
  takeSandboxDown(failure: SandboxUnavailable): void {
    this.sandboxDown = failure;
  }

  /** A turn that ends its container: everything the sandbox is asked after it fails. */
  private takeSandboxDownWith(turn: { takesSandboxDown?: SandboxUnavailable }): void {
    if (turn.takesSandboxDown) this.takeSandboxDown(turn.takesSandboxDown);
  }

  async exec(command: string): Promise<Result<ExecResult, SandboxUnavailable>> {
    if (this.sandboxDown) return Result.err(this.sandboxDown);
    this.commands.push(command);
    const result = await this.execResult(command, this);
    return result instanceof SandboxUnavailable ? Result.err(result) : Result.ok(result);
  }

  /** Git in the fake's clone is real, the way it is in the real sandbox; only the agent is fake. */
  async execGit(args: string[]): Promise<Result<ExecResult, SandboxUnavailable>> {
    if (this.sandboxDown) return Result.err(this.sandboxDown);
    const { exitCode, stdout, stderr } = await execa('git', args, {
      cwd: this.sandboxPath,
      reject: false,
    });
    return Result.ok({
      exitCode: exitCode ?? 1,
      output: exitCode === 0 ? stdout : `${stdout}${stderr}`,
    });
  }

  async copyOut(sandboxPath: string, hostPath: string): Promise<Result<void, GitCommandFailed>> {
    await copyFile(path.join(this.sandboxPath, sandboxPath), hostPath);
    return Result.ok();
  }

  /** Makes every later copy into the sandbox fail. */
  stagingFailure?: FileNotStaged;

  /** Copies beside the clone, never into it, the way the real sandbox stages a file. */
  async stageFile(hostPath: string): Promise<Result<string, FileNotStaged>> {
    if (this.stagingFailure) return Result.err(this.stagingFailure);
    const directory = `${this.sandboxPath}-staged`;
    await mkdir(directory, { recursive: true });
    const staged = path.join(directory, path.basename(hostPath));
    await copyFile(hostPath, staged);
    return Result.ok(staged);
  }

  closed = false;
  failCloseWith?: SandboxUnavailable;

  async close(): Promise<Result<void, SandboxUnavailable>> {
    this.closed = true;
    return this.failCloseWith ? Result.err(this.failCloseWith) : Result.ok();
  }

  private nextTurn(role: AgentRole) {
    const turn = this.queues.get(role)?.shift();
    if (!turn) throw new Error(`The fake agent has no turn scripted for ${role}`);
    this.recordCall(role);
    return turn;
  }

  private recordCall(role: AgentRole) {
    if (!this.recording) return;
    const call = anAgentCall({ role });
    this.recorded.push(call);
    this.recording.record(call);
  }

  private async work(turn: { files: Record<string, string>; deletes?: string[] }) {
    await this.writeFiles(turn.files);
    await this.deleteFiles(turn.deletes ?? []);
  }

  private async writeFiles(files: Record<string, string>) {
    for (const [relativePath, contents] of Object.entries(files)) {
      const file = path.join(this.sandboxPath, relativePath);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, contents);
    }
  }

  private async deleteFiles(paths: readonly string[]) {
    for (const relativePath of paths) {
      await rm(path.join(this.sandboxPath, relativePath));
    }
  }
}

/** Keeps each saved output as a file in `directory`, the way the run's own output directory does. */
export class FakeFailedOutputs implements FailedOutputs {
  /** Makes every later save fail, as a full disk does. */
  failure?: FailedOutputNotSaved;

  constructor(readonly directory: string) {}

  async save(label: string, output: string): Promise<Result<OutputFileName, FailedOutputNotSaved>> {
    if (this.failure) return Result.err(this.failure);
    const name = outputFileNameSchema.parse(`${label}-${faker.string.uuid()}.log`);
    await mkdir(this.directory, { recursive: true });
    await writeFile(path.join(this.directory, name), output, { flag: 'wx' });
    return Result.ok(name);
  }

  locate(name: OutputFileName): string | undefined {
    const file = path.join(this.directory, name);
    return existsSync(file) ? file : undefined;
  }

  /** The output of every file saved so far. */
  async contents(): Promise<string[]> {
    if (!existsSync(this.directory)) return [];
    const names = await readdir(this.directory);
    return Promise.all(names.map((name) => readFile(path.join(this.directory, name), 'utf8')));
  }

  /** Removes a saved file, as an operator cleaning up, or a run resumed on another machine, does. */
  async lose(name: OutputFileName): Promise<void> {
    await rm(path.join(this.directory, name));
  }
}

/** A save that fails the way a full disk does. */
export function outputNotSaved(): FailedOutputNotSaved {
  return new FailedOutputNotSaved({ message: faker.lorem.sentence() });
}

export class InMemoryRunStore implements RunStore {
  readonly saved: RunState[] = [];
  /** Makes every read fail, as a store that cannot restore the run does. */
  failure?: RunStoreFailure;

  async load(runId: RunId): Promise<Result<RunState | undefined, RunStoreFailure>> {
    if (this.failure) return Result.err(this.failure);
    return Result.ok([...this.saved].reverse().find((state) => state.runId === runId));
  }

  peek(runId: RunId) {
    return this.load(runId);
  }

  async save(state: RunState) {
    this.saved.push(structuredClone(state));
    return Result.ok();
  }
}

/** A run lock this process holds until `lose` is called, as a lock that went stale is lost. */
export class FakeRunLock implements RunLock {
  released = false;
  private lost = false;

  constructor(private readonly onRelease: () => void = () => undefined) {}

  lose() {
    this.lost = true;
  }

  checkHeld() {
    return this.lost
      ? Result.err(new RunLockLost({ message: faker.lorem.sentence() }))
      : Result.ok();
  }

  async release() {
    this.released = true;
    this.onRelease();
    return Result.ok();
  }
}

export class RecordingEventSink implements EventSink {
  readonly events: RunEvent[] = [];

  publish(event: RunEvent) {
    this.events.push(event);
  }

  ofType<T extends RunEvent['type']>(type: T) {
    return this.events.filter(
      (event): event is Extract<RunEvent, { type: T }> => event.type === type,
    );
  }
}

export class SteppingClock implements Clock {
  private current = 0;

  constructor(private readonly stepMs = 10) {}

  now() {
    this.current += this.stepMs;
    return this.current;
  }
}

/**
 * Presets held in memory in places of precedence order, failing where a real source can. Records
 * each place it looked in for a name, each listing and each candidate read, so a spec can tell
 * what policy touched.
 */
export class InMemoryPresetSource implements PresetSource {
  readonly places: string[];
  readonly lookedIn: string[] = [];
  readonly readLocations: string[] = [];
  listings = 0;
  private readonly held = new Map<string, HeldPreset[]>();
  private readonly unfindable = new Set<string>();
  private readonly unlistable = new Set<string>();

  constructor(placeCount = 4) {
    this.places = faker.helpers.uniqueArray(() => faker.system.directoryPath(), placeCount);
  }

  *candidatesNamed(name: PresetName) {
    for (const place of this.places) {
      this.lookedIn.push(place);
      if (this.unfindable.has(place)) {
        yield Result.err(this.failure(PresetNotFindable, place));
        return;
      }
      const found = this.heldIn(place).find((held) => held.name === name);
      if (found) yield Result.ok(this.candidateFor(found));
    }
  }

  candidates() {
    this.listings += 1;
    const unavailable = this.places.find(
      (place) => this.unfindable.has(place) || this.unlistable.has(place),
    );
    if (unavailable !== undefined) {
      return Result.err(
        this.unfindable.has(unavailable)
          ? this.failure(PresetNotFindable, unavailable)
          : this.failure(PresetsUnlistable, unavailable),
      );
    }
    return Result.ok(
      this.places.flatMap((place) =>
        [...this.heldIn(place)]
          .sort((first, second) => (first.name < second.name ? -1 : 1))
          .map((held) => this.candidateFor(held)),
      ),
    );
  }

  /** Puts a preset in the place at `rank`, under any name, valid or not; returns where it says it is. */
  put(rank: number, name: string, json: unknown): PresetLabel {
    return this.hold(rank, { name, label: aLabel(this.placeAt(rank), name), json });
  }

  /** A candidate that is present but cannot be read, like a dangling link. */
  putUnreadable(rank: number, name: string): PresetLabel {
    const label = aLabel(this.placeAt(rank), name);
    return this.hold(rank, {
      name,
      label,
      failure: this.failure(PresetUnreadable, label.location),
    });
  }

  /** A candidate that can be read but does not hold JSON, failing with `detail`. */
  putNotJson(rank: number, name: string, detail: string): PresetLabel {
    const label = aLabel(this.placeAt(rank), name);
    const failure = new PresetNotJson({ location: label.location, detail });
    return this.hold(rank, { name, label, failure });
  }

  /** Nothing in the place can be looked at, like a directory under a file. */
  makeUnfindable(rank: number) {
    this.unfindable.add(this.placeAt(rank));
  }

  makeUnlistable(rank: number) {
    this.unlistable.add(this.placeAt(rank));
  }

  placeAt(rank: number): string {
    return this.places[rank] ?? panic(`No preset place ranked ${rank}`);
  }

  private hold(rank: number, preset: HeldPreset) {
    const place = this.placeAt(rank);
    this.held.set(place, [...this.heldIn(place), preset]);
    return preset.label;
  }

  private heldIn(place: string) {
    return this.held.get(place) ?? [];
  }

  private candidateFor(held: HeldPreset): PresetCandidate {
    return {
      name: held.name,
      label: held.label,
      read: () => {
        this.readLocations.push(held.label.location);
        return held.failure ? Result.err(held.failure) : Result.ok(held.json);
      },
    };
  }

  private failure<Failure>(
    Kind: new (fields: { location: string; detail: string }) => Failure,
    location: string,
  ) {
    return new Kind({ location, detail: faker.lorem.sentence() });
  }
}

interface HeldPreset {
  name: string;
  label: PresetLabel;
  json?: unknown;
  failure?: PresetUnreadable | PresetNotJson;
}

function aLabel(place: string, name: string): PresetLabel {
  return aPresetLabel({ location: path.join(place, `${name}.${faker.system.fileExt()}`) });
}

/**
 * Settings kept in memory, so config's policy is checked without a filesystem. `stored` is what
 * the last write left; `failure` makes reads or writes fail as a real destination can.
 */
export class InMemoryConfigSource implements ConfigSource {
  readonly name: string;
  readonly custom: boolean;
  stored: ConfigContents;
  private readonly failure?: 'unreadable' | 'not-json' | 'unwritable';
  readonly location = faker.system.filePath();
  readonly detail = faker.lorem.sentence();

  constructor({
    name = `${faker.word.noun()}.json`,
    custom = faker.datatype.boolean(),
    json,
    failure,
  }: {
    name?: string;
    custom?: boolean;
    json?: unknown;
    failure?: 'unreadable' | 'not-json' | 'unwritable';
  } = {}) {
    this.name = name;
    this.custom = custom;
    this.failure = failure;
    this.stored =
      json === undefined ? { kind: 'absent', detail: this.detail } : { kind: 'present', json };
  }

  read(): Result<ConfigContents, ConfigUnreadable | ConfigNotJson> {
    if (this.failure === 'unreadable') {
      return Result.err(new ConfigUnreadable({ location: this.location, detail: this.detail }));
    }
    if (this.failure === 'not-json') return Result.err(new ConfigNotJson({ detail: this.detail }));
    return Result.ok(this.stored);
  }

  async write(settings: Record<string, unknown>): Promise<Result<void, ConfigUnwritable>> {
    if (this.failure === 'unwritable') {
      return Result.err(new ConfigUnwritable({ location: this.location, detail: this.detail }));
    }
    this.stored = { kind: 'present', json: structuredClone(settings) };
    return Result.ok();
  }
}
