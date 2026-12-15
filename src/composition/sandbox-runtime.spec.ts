import { faker } from '@faker-js/faker';
import { Result } from 'better-result';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { aJigConfig, everyStepOn, runId } from '../../tests/support/builders.js';
import {
  FakeAgentSession,
  InMemoryConfigSource,
  InMemoryPresetSource,
} from '../../tests/support/fakes.js';
import { recordingTelemetry } from '../../tests/support/recording-telemetry.js';
import { tempDirectory } from '../../tests/support/temp-directory.js';
import { unwrap } from '../../tests/support/unwrap.js';
import { createConsoleLogger } from '../adapters/logging/create-logger.js';
import { DockerCommandImages } from '../adapters/sandbox-image/docker-command-images.js';
import { latestAgentVersions } from '../adapters/sandbox-image/latest-agent-versions.js';
import { parseEnvironment } from '../config/environment.js';
import { SandboxCredentialsInvalid } from '../ports/agent-session.js';
import type { SandboxImages } from '../ports/sandbox-images.js';
import type { InvocationTelemetry } from './runtime-wiring.js';
import { sandboxRuntimeFactory, type SandboxRuntimeWiring } from './sandbox-runtime.js';

describe('sandboxRuntimeFactory', () => {
  it('builds each sandbox over the config it is given, not the one the runtime opened with', async () => {
    const { runtime } = await setup();
    const config = aJigConfig({ sandboxImage: faker.word.noun() });

    const sandbox = runtime.sandboxFor({ config, environment: anEnvironment() });

    expect(sandbox.image.config).toBe(config);
    expect(sandbox.image.recipe.image).toBe(config.sandboxImage);
  });

  it('opens each throwaway sandbox with the config and environment that sandbox was built for, logging its events to the console', async () => {
    const { runtime, openSession, consoleLines } = await setup();
    const first = { config: aJigConfig(), environment: anEnvironment() };
    const second = { config: aJigConfig(), environment: anEnvironment() };
    const firstSandbox = runtime.sandboxFor(first);
    runtime.sandboxFor(second);
    const run = aRun();

    await firstSandbox.throwaway.open(run, null);
    openSession.mock.calls[0]?.[1].events.publish({
      type: 'runResumed',
      runId: run.runId,
      phase: 'context',
    });

    expect(openSession.mock.calls[0]?.[0]).toMatchObject(first);
    expect(openSession.mock.calls[0]?.[1].setupCommand).toBeNull();
    expect(consoleLines()).toEqual([
      expect.objectContaining({ event: 'runResumed', runId: run.runId }),
    ]);
  });

  it('builds images with docker, asks npm for agent versions and opens sandboxes with sandcastle unless told otherwise', async () => {
    const { runtime } = await setup({ productionSandboxes: true });

    const sandbox = runtime.sandboxFor({
      config: aJigConfig({ ...everyStepOn() }),
      environment: unwrap(parseEnvironment({}, faker.system.directoryPath())),
    });
    const opened = await sandbox.throwaway.open(aRun(), null);

    expect(sandbox.image.images).toBeInstanceOf(DockerCommandImages);
    expect(sandbox.image.latestVersions).toBe(latestAgentVersions);
    expect(opened.isErr() && opened.error).toBeInstanceOf(SandboxCredentialsInvalid);
  });

  it('shares one console log across the runtime and every sandbox', async () => {
    const { runtime, consoleLog, openSession } = await setup();

    const first = runtime.sandboxFor({ config: aJigConfig(), environment: anEnvironment() });
    const second = runtime.sandboxFor({ config: aJigConfig(), environment: anEnvironment() });
    await second.throwaway.open(aRun(), null);

    expect(consoleLog).toHaveBeenCalledTimes(1);
    expect([first.image.log, second.image.log, second.throwaway.log]).toEqual([
      runtime.log,
      runtime.log,
      runtime.log,
    ]);
    expect(openSession.mock.calls[0]?.[0].logger).toBe(runtime.log);
  });

  it('opens no sandbox and asks nothing of the images until a sandbox is used', async () => {
    const { runtime, openSession, images } = await setup();

    runtime.sandboxFor({ config: aJigConfig(), environment: anEnvironment() });

    expect(openSession).not.toHaveBeenCalled();
    expect(images.labels).not.toHaveBeenCalled();
    expect(images.build).not.toHaveBeenCalled();
  });

  it('exports the console from its first record, uncorrelated, and shuts telemetry down when disposed', async () => {
    const recording = recordingTelemetry({ holdShutdown: false });
    const message = faker.lorem.sentence();
    const { runtime } = await setup({ telemetry: recording.telemetry });

    runtime.log.warn(message);
    await runtime.dispose();

    expect(recording.records).toEqual([expect.objectContaining({ message, spanId: undefined })]);
    expect(recording.timeline).toEqual(['record', 'shutdown', 'shut down']);
  });

  async function setup(
    input: { telemetry?: InvocationTelemetry; productionSandboxes?: boolean } = {},
  ) {
    const repoRoot = await tempDirectory('jig-sandbox-runtime-');
    const openSession = vi.fn<SandboxRuntimeWiring['openSession']>(async () =>
      Result.ok(new FakeAgentSession(repoRoot)),
    );
    const images = mock<SandboxImages>();
    const written: string[] = [];
    const consoleLog = vi.fn<SandboxRuntimeWiring['consoleLog']>((format, level, streams) =>
      createConsoleLogger(format, level, {
        ...streams,
        console: { write: (line) => void written.push(line) },
      }),
    );
    const open = sandboxRuntimeFactory({
      logLevel: 'info',
      consoleLog,
      ...(!input.productionSandboxes && { images: () => images, openSession }),
      startTelemetry: async () => input.telemetry,
    });
    const runtime = await open({
      repoRoot,
      logFormat: 'json',
      environment: anEnvironment(),
      configSource: new InMemoryConfigSource(),
      config: aJigConfig(),
      presetSource: new InMemoryPresetSource(),
    });
    const consoleLines = () => written.map((line): Record<string, unknown> => JSON.parse(line));
    return { runtime, openSession, images, consoleLog, consoleLines };
  }
});

function anEnvironment() {
  return unwrap(
    parseEnvironment(
      { ANTHROPIC_API_KEY: faker.string.alphanumeric(20) },
      faker.system.directoryPath(),
    ),
  );
}

function aRun() {
  return { runId: runId(), baseBranch: faker.git.branch() };
}
