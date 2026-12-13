import { Result } from 'better-result';

import { getCurrentBranch } from '../adapters/git/branch.js';
import { GitWorkspace } from '../adapters/git/git-workspace.js';
import { exactHead } from '../adapters/git/run-history.js';
import { LocalRunRecords } from '../adapters/local-store/local-run-records.js';
import { MetricsLog } from '../adapters/local-store/metrics-log.js';
import { lockRun } from '../adapters/local-store/run-lock.js';
import { runLogFile } from '../adapters/local-store/run-paths.js';
import { InMemoryPendingAgentCalls } from '../adapters/run-store/in-memory-pending-agent-calls.js';
import { RepositoryRunStores } from '../adapters/run-store/repository-run-stores.js';
import { stepCredentials } from '../adapters/sandcastle/open-session.js';
import type { LogDestination } from '../adapters/telemetry/log-destination.js';
import type { RunRuntime, RunSandbox, RuntimeRequest, StartingPoint } from '../app/api.js';
import { acquireRunScope, type RunReporting, type RunScopeParts } from '../app/run-scope.js';
import { ensureSandboxImage } from '../app/sandbox-image.js';
import type { RunIdentity } from '../domain/run-state.js';
import { LoggingObserver } from '../observers/logging-observer.js';
import { MetricsObserver } from '../observers/metrics.js';
import type { GitCommandFailed, RepositoryInvalid } from '../ports/git-failures.js';
import type { LogFormat, RunTracing } from '../ports/observability.js';
import { observedEvents } from './observed-events.js';
import {
  type ConsoleWiring,
  imageDependencies,
  type ImageWiring,
  type InvocationReporting,
  type InvocationTelemetry,
  openInvocation,
  productionConsole,
  productionImages,
  productionSessions,
  productionSettings,
  productionTelemetry,
  type SandboxSetting,
  sessionContext,
  type SessionWiring,
  type SettingsWiring,
  systemClock,
  type TelemetryWiring,
} from './runtime-wiring.js';

export type RunRuntimeWiring = ConsoleWiring &
  ImageWiring &
  SessionWiring &
  SettingsWiring &
  TelemetryWiring;

/** What a run's scope is opened with: the run's log, the session opener and the settings. */
type ScopeWiring = Pick<ConsoleWiring, 'logLevel' | 'runLog'> & SessionWiring & SettingsWiring;

/** How a run reports beyond the console: in which format, and to the invocation's telemetry. */
interface RunReportingSetting {
  logFormat: LogFormat;
  telemetry?: InvocationTelemetry;
}

/**
 * Opens what a run works with over `wiring`, as jig `jigVersion`. Opening it starts only the
 * invocation's telemetry, which disposing the runtime shuts down: the image, the sandbox and the
 * run's log are only made when the run asks for them.
 */
export function runRuntimeFactory(
  jigVersion: string,
  overrides: Partial<RunRuntimeWiring> = {},
): (request: RuntimeRequest) => Promise<RunRuntime> {
  const wiring: RunRuntimeWiring = {
    ...productionConsole,
    ...productionImages,
    ...productionSessions,
    ...productionSettings,
    ...productionTelemetry,
    ...overrides,
  };
  return (request) =>
    openInvocation(wiring, request, (reporting) =>
      runCapabilitiesOver(wiring, jigVersion, request, reporting),
    );
}

function runCapabilitiesOver(
  wiring: RunRuntimeWiring,
  jigVersion: string,
  { repoRoot, config, environment, logFormat }: RuntimeRequest,
  { log, telemetry }: InvocationReporting,
): Pick<RunRuntime, 'run'> {
  const setting: SandboxSetting = { repoRoot, config, environment, log };
  return {
    run: {
      config,
      jigVersion,
      clock: systemClock,
      log,
      lockRun: (runId) => lockRun(repoRoot, runId),
      runStores: new RepositoryRunStores(repoRoot, { jigVersion, clock: systemClock }),
      startingPoint: () => startingPointOf(repoRoot),
      records: new LocalRunRecords(repoRoot),
      sandbox: runSandbox(wiring, setting, { logFormat, telemetry }),
    },
  };
}

async function startingPointOf(
  repoRoot: string,
): Promise<Result<StartingPoint, RepositoryInvalid | GitCommandFailed>> {
  const baseBranch = await getCurrentBranch(repoRoot);
  if (baseBranch.isErr()) return Result.err(baseBranch.error);
  const startingCommit = await exactHead(repoRoot, 'HEAD');
  if (startingCommit.isErr()) return Result.err(startingCommit.error);
  return Result.ok({ baseBranch: baseBranch.value, startingCommit: startingCommit.value });
}

function runSandbox(
  wiring: ImageWiring & ScopeWiring,
  setting: SandboxSetting,
  reporting: RunReportingSetting,
): RunSandbox {
  const { config, environment } = setting;
  return {
    checkCredentials: () => stepCredentials(config, environment).map(() => undefined),
    ensureImage: async () =>
      (await ensureSandboxImage(imageDependencies(wiring, setting))).map(() => undefined),
    openScope: (run, store) =>
      acquireRunScope(runScopeParts(wiring, setting, reporting), run, store),
  };
}

/** The invocation's tracing hears the run's events and gives each agent call its step's context. */
function runScopeParts(
  { logLevel, runLog, openSession, runSettings }: ScopeWiring,
  setting: SandboxSetting,
  { logFormat, telemetry }: RunReportingSetting,
): RunScopeParts {
  const { repoRoot, config, log } = setting;
  return {
    settings: runSettings(config),
    clock: systemClock,
    log,
    reportingFor: (run) =>
      runReporting({ repoRoot, logFormat, logLevel, runLog }, run, {
        tracing: telemetry?.observer,
        exported: telemetry?.logDestination,
      }),
    pendingAgentCalls: () => new InMemoryPendingAgentCalls(),
    openSession: (run, events, calls) =>
      openSession(sessionContext(setting), {
        run,
        events,
        traceContext: telemetry?.observer,
        agentCalls: { calls, clock: systemClock },
      }),
    workspaceFor: (run, session) =>
      new GitWorkspace({
        repoRoot,
        worktreePath: session.worktreePath,
        sandbox: session,
        signing: config.commitSigning,
        ...run,
      }),
  };
}

/**
 * The run's own log file, which the console and any exported logs also hear, its metrics and its
 * events. The log file stays open for the life of the process, so a late line still reaches it.
 * Tracing hears each event first, so the records the other observers log for it join its span.
 */
function runReporting(
  {
    repoRoot,
    logFormat,
    logLevel,
    runLog,
  }: Pick<ConsoleWiring, 'logLevel' | 'runLog'> & { repoRoot: string; logFormat: LogFormat },
  { runId }: RunIdentity,
  { tracing, exported }: { tracing?: RunTracing; exported?: LogDestination },
): RunReporting {
  const runLogger = runLog(logFormat, runLogFile(repoRoot, runId), logLevel, exported).child({
    runId,
  });
  const metricsLog = new MetricsLog(repoRoot, runId);
  const events = observedEvents(runLogger, [
    ...(tracing ? [tracing] : []),
    new LoggingObserver(runLogger),
    new MetricsObserver((record) => metricsLog.append(record), systemClock),
  ]);
  return {
    events,
    log: runLogger,
    dispose: async () => {
      events.removeAllListeners();
      tracing?.forgetRun();
    },
  };
}
