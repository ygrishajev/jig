import { configDestination } from '../adapters/filesystem/config-source.js';
import { RepositoryStarterFiles } from '../adapters/sandbox-image/starter-files.js';
import { RepositoryAgentCredentials } from '../adapters/sandcastle/agent-credentials.js';
import type { RuntimeRequest, SandboxRuntime } from '../app/api.js';
import {
  type ConsoleWiring,
  type ImageWiring,
  openInvocation,
  productionConsole,
  productionImages,
  productionSessions,
  productionTelemetry,
  sandboxCapabilities,
  type SessionWiring,
  type TelemetryWiring,
} from './runtime-wiring.js';

/** What `jig init` and `jig build` are built with: no run settings, since neither runs the engine. */
export type SandboxRuntimeWiring = ConsoleWiring & ImageWiring & SessionWiring & TelemetryWiring;

/**
 * Opens what `jig init` and `jig build` work with over `wiring`. Every sandbox is built over the
 * config and environment it is asked for and shares the runtime's console log; nothing else is
 * built for it until it is asked for. The invocation's telemetry starts with the runtime and is
 * shut down when it is disposed.
 */
export function sandboxRuntimeFactory(
  overrides: Partial<SandboxRuntimeWiring> = {},
): (request: RuntimeRequest) => Promise<SandboxRuntime> {
  const wiring: SandboxRuntimeWiring = {
    ...productionConsole,
    ...productionImages,
    ...productionSessions,
    ...productionTelemetry,
    ...overrides,
  };
  return (request) => openSandboxRuntime(wiring, request);
}

function openSandboxRuntime(
  wiring: SandboxRuntimeWiring,
  { repoRoot, configPath, environment, logFormat }: RuntimeRequest,
): Promise<SandboxRuntime> {
  return openInvocation(wiring, { environment, logFormat }, ({ log }) => ({
    log,
    starterFiles: new RepositoryStarterFiles(repoRoot, configDestination(repoRoot, configPath)),
    credentials: new RepositoryAgentCredentials(repoRoot),
    sandboxFor: ({ config, environment: sandboxEnvironment }) =>
      sandboxCapabilities(wiring, { repoRoot, config, environment: sandboxEnvironment, log }),
  }));
}
