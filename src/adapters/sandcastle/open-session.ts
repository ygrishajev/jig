import { Result } from 'better-result';
import type { Logger } from 'pino';

import { resolvedModel } from '../../config/agent-policy.js';
import type { JigEnvironment } from '../../config/environment.js';
import type { ConfigInvalid } from '../../config/errors.js';
import { configuredSteps, type JigConfig, type StepConfig } from '../../config/load-config.js';
import { type AgentRole, byRole } from '../../domain/agent-role.js';
import type { RunIdentity } from '../../domain/run-state.js';
import type { SandboxCredentialsInvalid } from '../../ports/agent-session.js';
import type { Clock, CurrentTraceContext, EventSink } from '../../ports/observability.js';
import type { PendingAgentCalls } from '../../ports/pending-agent-calls.js';
import type { RunSession } from '../../ports/run-session.js';
import { agentLogFile } from '../local-store/run-paths.js';
import { sandboxTelemetryEnvironment } from '../telemetry/open-telemetry.js';
import { type AgentLauncher, agentLauncher, collectCredentials } from './agents.js';
import { sandcastleEnvKeys, sandcastleEnvValues } from './sandcastle-env.js';
import {
  SandcastleSession,
  type SandcastleSessionOptions,
  type SessionOpenFailure,
} from './sandcastle-session.js';

export interface OpenSessionInput {
  run: RunIdentity;
  events: EventSink;
  /** The run's step context, asked at each agent call; absent when telemetry is off. */
  traceContext?: CurrentTraceContext;
  /** Overrides the configured setup command; `null` starts the sandbox without one. */
  setupCommand?: string | null;
  /** Where a run's sandbox records each agent call it finishes, timed by `clock`. */
  agentCalls?: { calls: PendingAgentCalls; clock: Clock };
}

/** What every sandbox of this repository is started from; `imageName` is the one to run. */
export interface SandcastleContext {
  repoRoot: string;
  config: JigConfig;
  environment: JigEnvironment;
  imageName: string;
}

/** Starts the sandbox a run's agents and commands run in, from the options jig resolved for it. */
export type StartSandcastleSession = (
  options: SandcastleSessionOptions,
) => Promise<Result<RunSession, SessionOpenFailure>>;

/** Starts a sandbox for `input.run`, warning first about variables `.sandcastle/.env` adds to it. */
export async function openSandcastleSession(
  context: SandcastleContext & { logger: Logger },
  input: OpenSessionInput,
  startSession: StartSandcastleSession = (options) => SandcastleSession.open(options),
): Promise<Result<RunSession, SessionOpenFailure>> {
  await warnWhenSandcastleEnvAddsVariables(context.repoRoot, context.logger);
  const sandcastleEnvironment = await sandcastleEnvValues(
    context.repoRoot,
    context.environment.credential,
  );
  const options = sandcastleSessionOptions(context, input, sandcastleEnvironment);
  if (options.isErr()) return Result.err(options.error);
  return startSession(options.value);
}

/** jig passes credentials from the environment; a variable from `.sandcastle/.env` is usually a mistake. */
async function warnWhenSandcastleEnvAddsVariables(repoRoot: string, logger: Logger): Promise<void> {
  const injected = await sandcastleEnvKeys(repoRoot);
  if (injected.length === 0) return;
  logger.warn(
    `.sandcastle/.env also puts ${injected.join(', ')} into the sandbox — jig passes credentials from the environment; remove the file unless the agents need these`,
  );
}

/** What the run's sandbox is started with: the configured agents, their credentials and limits. */
function sandcastleSessionOptions(
  { repoRoot, config, environment, imageName, logger }: SandcastleContext & { logger: Logger },
  { run, events, traceContext, setupCommand, agentCalls }: OpenSessionInput,
  sandcastleEnvironment: Record<string, string>,
): Result<SandcastleSessionOptions, ConfigInvalid | SandboxCredentialsInvalid> {
  const configured = configuredSteps(config);
  if (configured.isErr()) return Result.err(configured.error);
  const steps = configured.value;
  const credentials = stepCredentials(config, environment);
  if (credentials.isErr()) return Result.err(credentials.error);
  const agents = agentsFor(steps);
  if (agents.isErr()) return Result.err(agents.error);
  return Result.ok({
    repoRoot,
    ...run,
    imageName,
    codexAuthDirectory: Object.values(steps).some((step) => step.provider === 'codex')
      ? environment.codexAuthDirectory
      : undefined,
    credentials: {
      ...credentials.value,
      ...sandboxTelemetryEnvironment(environment.telemetry),
    },
    sandcastleEnvironment,
    agents: agents.value,
    setupCommand: setupCommand === null ? undefined : (setupCommand ?? config.setupCommand),
    setupTimeoutSeconds: config.setupTimeoutSeconds,
    idleTimeoutSeconds: config.agentIdleTimeoutSeconds,
    agentLogFile: agentLogFile(repoRoot, run.runId),
    events,
    traceContext,
    logger,
    callRecording: agentCalls && {
      ...agentCalls,
      choices: byRole((role) => ({
        provider: steps[role].provider,
        model: resolvedModel(steps[role]),
      })),
    },
  });
}

/** The credentials of every step's agent; fails naming what to set when one has none. */
export function stepCredentials(
  config: JigConfig,
  environment: JigEnvironment,
): Result<Record<string, string>, ConfigInvalid | SandboxCredentialsInvalid> {
  return configuredSteps(config).andThen((steps) =>
    collectCredentials(Object.values(steps), environment.credential),
  );
}

function agentsFor(
  steps: Record<AgentRole, StepConfig>,
): Result<Record<AgentRole, AgentLauncher>, ConfigInvalid> {
  return Result.gen(function* () {
    const planner = yield* agentLauncher(steps.planner.provider, steps.planner.model);
    const implementer = yield* agentLauncher(steps.implementer.provider, steps.implementer.model);
    const reviewer = yield* agentLauncher(steps.reviewer.provider, steps.reviewer.model);
    const describer = yield* agentLauncher(steps.describer.provider, steps.describer.model);
    return Result.ok({ planner, implementer, reviewer, describer });
  });
}
