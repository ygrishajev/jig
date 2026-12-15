import { Result } from 'better-result';
import type { Logger } from 'pino';

import { throwawayBranches } from '../adapters/git/throwaway-branches.js';
import { createConsoleLogger, createRunLogger } from '../adapters/logging/create-logger.js';
import { DockerCommandImages } from '../adapters/sandbox-image/docker-command-images.js';
import { dockerExecutable } from '../adapters/sandbox-image/docker-images.js';
import { latestAgentVersions } from '../adapters/sandbox-image/latest-agent-versions.js';
import {
  RepositoryImageRecipe,
  sandboxImageName,
} from '../adapters/sandbox-image/repository-image-recipe.js';
import {
  openSandcastleSession,
  type OpenSessionInput,
  type SandcastleContext,
} from '../adapters/sandcastle/open-session.js';
import type { LogDestination } from '../adapters/telemetry/log-destination.js';
import { startTelemetry, type Telemetry } from '../adapters/telemetry/open-telemetry.js';
import type {
  EnsureImageDependencies,
  SandboxCapabilities,
  SandboxOpenFailure,
  ThrowawaySandboxes,
} from '../app/api.js';
import { type DisposableResource, releasingOnPanic } from '../app/lifecycle.js';
import type { JigEnvironment, TelemetrySettings } from '../config/environment.js';
import { type JigConfig, runSettingsFrom } from '../config/load-config.js';
import type { RunSettings } from '../domain/settings.js';
import { LoggingObserver } from '../observers/logging-observer.js';
import type { Clock, LogFormat, RunTracing, WarningLog } from '../ports/observability.js';
import type { RunSession } from '../ports/run-session.js';
import type { SandboxImages } from '../ports/sandbox-images.js';
import { observedEvents } from './observed-events.js';

/** The console log a runtime shares with every sandbox and run it opens. */
export interface ConsoleWiring {
  /** The level the console and every run's log write at, exported records included. */
  readonly logLevel: string;
  /** `exported` also hears every record, when the invocation's logs are exported. */
  consoleLog(format: LogFormat, level: string, exported?: LogDestination): Logger;
  /** A run's log: the console, its log file and `exported`, when given. */
  runLog(format: LogFormat, logFile: string, level: string, exported?: LogDestination): Logger;
}

/** How an invocation's telemetry starts: `undefined` when none is configured. */
export interface TelemetryWiring {
  startTelemetry(settings: TelemetrySettings | undefined): Promise<InvocationTelemetry | undefined>;
}

/** The telemetry one command runs with, from before its first log record until its runtime is disposed. */
export type InvocationTelemetry = Telemetry<RunTracing>;

/** What a runtime is built over: the invocation's console log and its telemetry, if any. */
export interface InvocationReporting {
  readonly log: Logger;
  readonly telemetry?: InvocationTelemetry;
}

/** What a sandbox image is built and checked with. */
export interface ImageWiring {
  images(log: Logger, environment: JigEnvironment): SandboxImages;
  latestVersions(npmPackages: string[]): Promise<Record<string, string | undefined>>;
}

/** How a sandbox session is opened. */
export interface SessionWiring {
  openSession(
    context: SessionContext,
    input: OpenSessionInput,
  ): Promise<Result<RunSession, SandboxOpenFailure>>;
}

export type SessionContext = SandcastleContext & { logger: Logger };

/** The settings, retries included, a run's engine works under. */
export interface SettingsWiring {
  runSettings(config: JigConfig): RunSettings;
}

/** The repository, and the config and environment one sandbox is started with. */
export interface SandboxSetting {
  repoRoot: string;
  config: JigConfig;
  environment: JigEnvironment;
  log: Logger;
}

export const systemClock: Clock = { now: () => Date.now() };

export const productionConsole: ConsoleWiring = {
  logLevel: 'info',
  consoleLog: (format, level, exported) => createConsoleLogger(format, level, { exported }),
  runLog: (format, logFile, level, exported) =>
    createRunLogger(format, logFile, level, { exported }),
};

/** The tracing observer is loaded only once telemetry starts, so OpenTelemetry is never loaded without it. */
export const productionTelemetry: TelemetryWiring = {
  startTelemetry: (settings) =>
    startTelemetry(settings, async (tracer) => {
      const { TracingObserver } = await import('../observers/tracing-observer.js');
      return new TracingObserver(tracer);
    }),
};

/**
 * Starts the invocation's telemetry before its console log, so the log is exported from its first
 * record, and builds the runtime over both. Disposing the runtime waits for telemetry to shut
 * down; a panic while building it shuts telemetry down before the panic propagates.
 */
export async function openInvocation<R>(
  wiring: TelemetryWiring & ConsoleWiring,
  { environment, logFormat }: { environment: JigEnvironment; logFormat: LogFormat },
  build: (reporting: InvocationReporting) => R,
): Promise<R & DisposableResource> {
  const telemetry = await wiring.startTelemetry(environment.telemetry);
  const shutdown = async (): Promise<void> => {
    await telemetry?.shutdown();
  };
  return releasingOnPanic(
    async () => {
      const log = wiring.consoleLog(logFormat, wiring.logLevel, telemetry?.logDestination);
      return { ...build({ log, telemetry }), dispose: shutdown };
    },
    [
      async () => {
        await shutdown();
        return Result.ok();
      },
    ],
    consoleWarnings(wiring, logFormat),
  );
}

/** Where a failed shutdown after a panic is reported: a console log built only if it is needed. */
function consoleWarnings(wiring: ConsoleWiring, logFormat: LogFormat): WarningLog {
  return {
    warn: (details, message) =>
      wiring.consoleLog(logFormat, wiring.logLevel).warn(details, message),
  };
}

export const productionImages: ImageWiring = {
  images: (log, environment) =>
    new DockerCommandImages(dockerExecutable, {
      cache: environment.imageCache,
      onOutput: (line) => log.debug(line.trimEnd()),
    }),
  latestVersions: latestAgentVersions,
};

export const productionSessions: SessionWiring = { openSession: openSandcastleSession };

export const productionSettings: SettingsWiring = { runSettings: runSettingsFrom };

export function sandboxCapabilities(
  wiring: ImageWiring & SessionWiring,
  setting: SandboxSetting,
): SandboxCapabilities {
  return {
    image: imageDependencies(wiring, setting),
    throwaway: throwawaySandboxes(wiring, setting),
  };
}

export function imageDependencies(
  { images, latestVersions }: ImageWiring,
  { repoRoot, config, environment, log }: SandboxSetting,
): EnsureImageDependencies {
  return {
    config,
    images: images(log, environment),
    recipe: new RepositoryImageRecipe(repoRoot, config),
    latestVersions,
    log,
  };
}

/** A throwaway sandbox's events are logged to the console. */
function throwawaySandboxes(
  { openSession }: SessionWiring,
  setting: SandboxSetting,
): ThrowawaySandboxes {
  const { repoRoot, log } = setting;
  return {
    ...throwawayBranches(repoRoot),
    log,
    open: (run, setupCommand) =>
      openSession(sessionContext(setting), {
        run,
        events: observedEvents(log, [new LoggingObserver(log)]),
        setupCommand,
      }),
  };
}

export function sessionContext({
  repoRoot,
  config,
  environment,
  log,
}: SandboxSetting): SessionContext {
  return {
    repoRoot,
    config,
    environment,
    logger: log,
    imageName: sandboxImageName(repoRoot, config),
  };
}
