import { faker } from '@faker-js/faker';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { codexLogin } from '../../../tests/support/builders.js';
import { tempDirectory } from '../../../tests/support/temp-directory.js';
import { unwrap } from '../../../tests/support/unwrap.js';
import { AGENT_NAMES } from '../../config/agent-policy.js';
import { ConfigInvalid } from '../../config/errors.js';
import { SandboxCredentialsInvalid } from '../../ports/agent-session.js';
import { agentLauncher, AGENTS, collectCredentials } from './agents.js';

describe('collectCredentials', () => {
  it('passes the explicit Codex auth directory without forwarding unrelated credentials', async () => {
    const directory = await tempDirectory();
    await writeFile(path.join(directory, 'auth.json'), codexLogin());
    const credentials = collectCredentials(
      [{ provider: 'codex', model: faker.word.noun() }],
      lookup({ JIG_CODEX_AUTH_DIR: directory, OPENAI_API_KEY: faker.string.alphanumeric(40) }),
    );
    expect(unwrap(credentials)).toEqual({ JIG_CODEX_AUTH_DIR: directory });
  });

  it('fails on a Codex login that is not there, naming the variable to fix', async () => {
    const directory = await tempDirectory();

    const credentials = collectCredentials(
      [{ provider: 'codex', model: faker.word.noun() }],
      lookup({ JIG_CODEX_AUTH_DIR: directory }),
    );

    expect(credentials.isErr() && credentials.error).toBeInstanceOf(SandboxCredentialsInvalid);
    expect(credentials.isErr() && credentials.error.message).toContain('JIG_CODEX_AUTH_DIR');
    expect(credentials.isErr() && credentials.error.message).toContain(directory);
  });

  it('passes on whichever claude credential is set', () => {
    const token = faker.string.alphanumeric(40);

    const credentials = collectCredentials(
      [{ provider: 'claude' }],
      lookup({ CLAUDE_CODE_OAUTH_TOKEN: token }),
    );

    expect(unwrap(credentials)).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: token });
  });

  it("derives opencode's credential from the provider in its model", () => {
    const key = faker.string.alphanumeric(40);

    const credentials = collectCredentials(
      [{ provider: 'opencode', model: `openrouter/${faker.word.noun()}` }],
      lookup({ OPENROUTER_API_KEY: key, UNRELATED_SECRET: faker.string.alphanumeric(20) }),
    );

    expect(unwrap(credentials)).toEqual({ OPENROUTER_API_KEY: key });
  });

  it('gathers what every configured step needs, and nothing else from the environment', () => {
    const token = faker.string.alphanumeric(40);
    const key = faker.string.alphanumeric(40);

    const credentials = collectCredentials(
      [{ provider: 'claude' }, { provider: 'opencode', model: `openrouter/${faker.word.noun()}` }],
      lookup({
        CLAUDE_CODE_OAUTH_TOKEN: token,
        OPENROUTER_API_KEY: key,
        HOME: faker.system.directoryPath(),
      }),
    );

    expect(unwrap(credentials)).toEqual({
      CLAUDE_CODE_OAUTH_TOKEN: token,
      OPENROUTER_API_KEY: key,
    });
  });

  it('names the variables to set when an agent has no credential', () => {
    const collected = collectCredentials([{ provider: 'claude' }], lookup({}));

    expect(collected.isErr() && collected.error).toBeInstanceOf(SandboxCredentialsInvalid);
    for (const key of unwrap(AGENTS.claude.credentialKeys())) {
      expect(collected.isErr() && collected.error.message).toContain(key);
    }
  });

  it('asks for a model before it can tell which credential opencode needs', () => {
    const collected = collectCredentials([{ provider: 'opencode' }], lookup({}));

    expect(collected.isErr() && collected.error).toBeInstanceOf(ConfigInvalid);
  });
});

describe('agentLauncher', () => {
  it.each(['codex', 'opencode'] as const)(
    'refuses %s without an explicit model before anything launches',
    (provider) => {
      const launcher = agentLauncher(provider);

      expect(launcher.isErr() && launcher.error).toBeInstanceOf(ConfigInvalid);
    },
  );

  it('launches Claude on the shared default when the step omits its model', () => {
    const options = { prompt: faker.lorem.sentence(), dangerouslySkipPermissions: true };
    const command = (model?: string) =>
      unwrap(agentLauncher('claude', model)).launch(undefined).buildPrintCommand(options);

    expect(command(undefined)).toEqual(command('opus'));
    expect(command(undefined)).not.toEqual(command('sonnet'));
  });

  it('hands out one ordinary provider, with no trace parent, for calls outside a step', () => {
    const launcher = unwrap(agentLauncher('claude'));

    const ordinary = launcher.launch(undefined);

    expect(launcher.launch(undefined)).toBe(ordinary);
    expect(ordinary.env).toEqual({});
  });

  it.each(['claude', 'opencode', 'codex'] as const)(
    "sets the step's trace parent on %s's environment for a call inside it",
    (provider) => {
      const model = `openrouter/${faker.word.noun()}`;
      const traceparent = faker.string.uuid();
      const launcher = unwrap(agentLauncher(provider, model));
      const options = { prompt: faker.lorem.sentence(), dangerouslySkipPermissions: true };

      const traced = launcher.launch(traceparent);

      expect(traced.env).toEqual({ TRACEPARENT: traceparent });
      expect(traced.buildPrintCommand(options)).toEqual(
        launcher.launch(undefined).buildPrintCommand(options),
      );
    },
  );

  it("leaves every agent's transcripts in the sandbox instead of copying them to the host", () => {
    const model = `openrouter/${faker.word.noun()}`;

    for (const provider of AGENT_NAMES) {
      const launcher = unwrap(agentLauncher(provider, model));
      expect(launcher.launch(undefined).captureSessions).toBe(false);
      expect(launcher.launch(faker.string.uuid()).captureSessions).toBe(false);
    }
  });
});

function lookup(variables: Record<string, string>) {
  return (name: string): string | undefined => variables[name];
}
