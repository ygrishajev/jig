import { faker } from '@faker-js/faker';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import pino, { type Logger } from 'pino';
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { aJigConfig, everyStepOn, runId } from '../../../tests/support/builders.js';
import { RecordingEventSink, SteppingClock } from '../../../tests/support/fakes.js';
import { tempDirectory } from '../../../tests/support/temp-directory.js';
import { unwrap } from '../../../tests/support/unwrap.js';
import { DEFAULT_CLAUDE_MODEL } from '../../config/agent-policy.js';
import { parseEnvironment } from '../../config/environment.js';
import { type JigConfig } from '../../config/load-config.js';
import type { CurrentTraceContext } from '../../ports/observability.js';
import { stateDirectory } from '../local-store/run-paths.js';
import { InMemoryPendingAgentCalls } from '../run-store/in-memory-pending-agent-calls.js';
import {
  type OpenSessionInput,
  sandcastleSessionOptions,
  warnWhenSandcastleEnvAddsVariables,
} from './open-session.js';

describe('sandcastleSessionOptions', () => {
  it("gives each role the agent its step names, with that step's model", async () => {
    const model = `openrouter/${faker.word.noun()}`;
    const { options } = await setup({
      config: { reviewer: { provider: 'opencode', model } },
      environment: {
        CLAUDE_CODE_OAUTH_TOKEN: faker.string.alphanumeric(20),
        OPENROUTER_API_KEY: faker.string.alphanumeric(20),
      },
    });

    const reviewer = options().agents.reviewer.launch(undefined);
    const implementer = options().agents.implementer.launch(undefined);

    expect(reviewer.name).toBe('opencode');
    expect(implementer.name).toBe('claude-code');
    expect(
      reviewer.buildPrintCommand({ prompt: '', dangerouslySkipPermissions: true }).command,
    ).toContain(model);
  });

  it("records a run's calls under each role's configured agent and the model alias it runs", async () => {
    const model = `openrouter/${faker.word.noun()}`;
    const calls = new InMemoryPendingAgentCalls();
    const { options } = await setup({
      config: { reviewer: { provider: 'opencode', model }, implementer: { provider: 'claude' } },
      environment: {
        CLAUDE_CODE_OAUTH_TOKEN: faker.string.alphanumeric(20),
        OPENROUTER_API_KEY: faker.string.alphanumeric(20),
      },
    });

    const { callRecording } = options({ agentCalls: { calls, clock: new SteppingClock() } });

    expect(callRecording?.calls).toBe(calls);
    expect(callRecording?.choices.reviewer).toEqual({ provider: 'opencode', model });
    expect(callRecording?.choices.implementer).toEqual({
      provider: 'claude',
      model: DEFAULT_CLAUDE_MODEL,
    });
    expect(options().callRecording).toBeUndefined();
  });

  it("hands the session the run's trace context without asking it for a step", async () => {
    const { options } = await setup({});
    const traceContext = mock<CurrentTraceContext>();

    expect(options({ traceContext }).traceContext).toBe(traceContext);
    expect(traceContext.currentTraceparent).not.toHaveBeenCalled();
  });

  it("passes only the credentials and telemetry variables the sandbox needs, never the host's trace parent", async () => {
    const token = faker.string.alphanumeric(20);
    const endpoint = faker.internet.url();
    const { options } = await setup({
      environment: {
        CLAUDE_CODE_OAUTH_TOKEN: token,
        OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
        TRACEPARENT: faker.string.uuid(),
        [faker.word.noun().toUpperCase()]: faker.lorem.word(),
      },
    });

    expect(options().credentials).toEqual({
      CLAUDE_CODE_OAUTH_TOKEN: token,
      OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
      CLAUDE_CODE_ENABLE_TELEMETRY: '1',
    });
  });

  it('runs the configured setup command unless the caller overrides it or asks for none', async () => {
    const configured = `npm ${faker.word.verb()}`;
    const override = `pnpm ${faker.word.verb()}`;
    const { options } = await setup({ config: { setupCommand: configured } });

    expect(options().setupCommand).toBe(configured);
    expect(options({ setupCommand: override }).setupCommand).toBe(override);
    expect(options({ setupCommand: null }).setupCommand).toBeUndefined();
  });

  it("logs agents into the run's state", async () => {
    const { options, repoRoot } = await setup({ config: {} });

    const { agentLogFile, runId } = options();

    expect(agentLogFile.startsWith(stateDirectory(repoRoot, runId))).toBe(true);
  });

  async function setup(input: { config?: Partial<JigConfig>; environment?: NodeJS.ProcessEnv }) {
    const repoRoot = await tempDirectory('jig-session-');
    const config = aJigConfig({ ...everyStepOn(), ...input.config });
    const environment = unwrap(
      parseEnvironment(
        input.environment ?? { ANTHROPIC_API_KEY: faker.string.alphanumeric(20) },
        faker.system.directoryPath(),
      ),
    );
    const options = (overrides: Partial<OpenSessionInput> = {}) =>
      unwrap(
        sandcastleSessionOptions(
          {
            repoRoot,
            config,
            environment,
            imageName: `sandcastle:${faker.word.noun()}`,
            logger: pino({ level: 'silent' }),
          },
          {
            run: { runId: runId(), baseBranch: 'main' },
            events: new RecordingEventSink(),
            ...overrides,
          },
        ),
      );
    return { options, repoRoot };
  }
});

describe('warnWhenSandcastleEnvAddsVariables', () => {
  it('names the variables .sandcastle/.env would add to the sandbox', async () => {
    const repoRoot = await tempDirectory('jig-session-');
    const variable = faker.word.noun().toUpperCase();
    await mkdir(path.join(repoRoot, '.sandcastle'), { recursive: true });
    await writeFile(
      path.join(repoRoot, '.sandcastle', '.env'),
      `${variable}=${faker.lorem.word()}\n`,
    );
    const logger = mock<Logger>();

    await warnWhenSandcastleEnvAddsVariables(repoRoot, logger);

    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(variable));
  });

  it('stays quiet when there is no .sandcastle/.env', async () => {
    const logger = mock<Logger>();

    await warnWhenSandcastleEnvAddsVariables(await tempDirectory('jig-session-'), logger);

    expect(logger.warn).not.toHaveBeenCalled();
  });
});
