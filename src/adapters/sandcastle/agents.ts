import { type AgentProvider, claudeCode, codex, opencode } from '@ai-hero/sandcastle';
import { Result } from 'better-result';

import {
  type AgentChoice,
  DEFAULT_CLAUDE_MODEL,
  type MissingCredential,
} from '../../config/agent-policy.js';
import { ConfigInvalid } from '../../config/errors.js';
import type { AgentName } from '../../domain/agent-name.js';
import { SandboxCredentialsInvalid } from '../../ports/agent-session.js';
import { CREDENTIALS_FILE } from '../local-store/credentials-content.js';
import { codexLoginProblem } from './codex-auth.js';

export interface AgentDefinition {
  /** The npm package that installs the agent's CLI into the sandbox image. */
  npmPackage: string;
  /** Models offered when choosing this agent; any other name the agent accepts works too. */
  modelOptions: string[];
  /** Env vars that can authenticate it; any one of them is enough. */
  credentialKeys(model?: string): Result<string[], ConfigInvalid>;
  /** Where the operator gets the credential. */
  credentialHelp: string;
  /** Whether typing it should stay off the screen. */
  credentialIsSecret: boolean;
  /** Why a credential's value cannot work, when that can be told without running the agent. */
  credentialProblem(value: string): string | undefined;
  /** The model a step runs on: the one it names, or the agent's default when it has one. */
  resolveModel(model?: string): Result<string, ConfigInvalid>;
  /** The agent on a resolved model, with `env` set for each command it runs. */
  provider(model: string, env?: Record<string, string>): AgentProvider;
}

/** A step's agent on its resolved model, ready for a call outside any trace or inside one. */
export interface AgentLauncher {
  /** The ordinary provider without `traceparent`, else one whose call joins that trace. */
  launch(traceparent: string | undefined): AgentProvider;
}

/** What is wrong with running `provider` on `model`, if anything. */
export function modelProblem(provider: AgentName, model?: string): string | undefined {
  const resolved = AGENTS[provider].resolveModel(model);
  return resolved.isErr() ? resolved.error.message : undefined;
}

/** Runtime capabilities for every configured provider. */
export const AGENTS = {
  claude: {
    npmPackage: '@anthropic-ai/claude-code',
    modelOptions: ['fable', 'opus', 'sonnet', 'haiku'],
    credentialKeys: () => Result.ok(['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY']),
    credentialHelp: '`claude setup-token` prints an OAuth token',
    credentialIsSecret: true,
    credentialProblem: () => undefined,
    resolveModel: (model) => Result.ok(model ?? DEFAULT_CLAUDE_MODEL),
    provider: (model, env) => claudeCode(model, { captureSessions: false, env }),
  },
  opencode: {
    npmPackage: 'opencode-ai',
    modelOptions: [],
    credentialKeys: (model) =>
      requireModel(model).map((required) => [`${modelProvider(required).toUpperCase()}_API_KEY`]),
    credentialHelp: "the API key of the model's provider",
    credentialIsSecret: true,
    credentialProblem: () => undefined,
    resolveModel: requireModel,
    provider: (model, env) => opencode(model, { captureSessions: false, env }),
  },
  codex: {
    npmPackage: '@openai/codex',
    modelOptions: ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6.1-terra', 'gpt-6-luna'],
    credentialKeys: () => Result.ok(['JIG_CODEX_AUTH_DIR']),
    credentialHelp: 'the folder holding your ChatGPT login, usually ~/.codex',
    credentialIsSecret: false,
    credentialProblem: codexLoginProblem,
    resolveModel: (model) =>
      model
        ? Result.ok(model)
        : Result.err(
            new ConfigInvalid({
              message: 'codex needs an explicit model — set "model" on the step.',
            }),
          ),
    provider: (model, env) => codex(model, { captureSessions: false, env }),
  },
} satisfies Record<AgentName, AgentDefinition>;

function requireModel(model: string | undefined): Result<string, ConfigInvalid> {
  return model
    ? Result.ok(model)
    : Result.err(
        new ConfigInvalid({
          message:
            'opencode needs a model as "provider/model" (e.g. "openrouter/<model>") — set "model" on the step.',
        }),
      );
}

function modelProvider(model: string): string {
  return model.split('/')[0] ?? model;
}

export function runsCodex(agent: AgentProvider): boolean {
  return agent.name === 'codex';
}

/** Checks the step's model once; the launcher it returns builds only from the resolved one. */
export function agentLauncher(
  provider: AgentName,
  model?: string,
): Result<AgentLauncher, ConfigInvalid> {
  const definition: AgentDefinition = AGENTS[provider];
  return definition.resolveModel(model).map((resolved) => {
    const ordinary = definition.provider(resolved);
    return {
      launch: (traceparent) =>
        traceparent === undefined
          ? ordinary
          : definition.provider(resolved, { [TRACE_PARENT_VARIABLE]: traceparent }),
    };
  });
}

/** The variable Claude Code reads to parent the telemetry it exports on the caller's span. */
const TRACE_PARENT_VARIABLE = 'TRACEPARENT';

/**
 * The credentials every configured step needs, looked up by name. Fails before any container
 * starts, naming what to set, when a step's agent has no credential at all or one that cannot work.
 */
export function collectCredentials(
  steps: AgentChoice[],
  credential: (name: string) => string | undefined,
): Result<Record<string, string>, ConfigInvalid | SandboxCredentialsInvalid> {
  return missingCredentials(steps, credential).andThen((missing) => {
    if (missing.length > 0) {
      const wanted = missing
        .map(({ provider, keys }) => `${provider}: ${keys.join(' or ')}`)
        .join('; ');
      return Result.err(
        new SandboxCredentialsInvalid({
          message: `Agent credentials are missing — set ${wanted} in the environment or in ${CREDENTIALS_FILE}.`,
        }),
      );
    }
    const collected = new Map(
      steps.flatMap((step) =>
        credentialKeysOf(step).flatMap((key) => {
          const value = credential(key);
          return value ? [[key, { value, provider: step.provider }] as const] : [];
        }),
      ),
    );
    for (const [key, { value, provider }] of collected) {
      const problem = AGENTS[provider].credentialProblem(value);
      if (problem)
        return Result.err(new SandboxCredentialsInvalid({ message: `${key}: ${problem}` }));
    }
    return Result.ok(Object.fromEntries([...collected].map(([key, { value }]) => [key, value])));
  });
}

export function missingCredentials(
  steps: AgentChoice[],
  credential: (name: string) => string | undefined,
): Result<MissingCredential[], ConfigInvalid> {
  return Result.gen(function* () {
    const missing = new Map<string, MissingCredential>();
    for (const { provider, model } of steps) {
      const keys = yield* AGENTS[provider].credentialKeys(model);
      if (!keys.some((key) => credential(key))) missing.set(keys.join(), { provider, keys });
    }
    return Result.ok([...missing.values()]);
  });
}

function credentialKeysOf({ provider, model }: AgentChoice): string[] {
  const keys = AGENTS[provider].credentialKeys(model);
  return keys.isOk() ? keys.value : [];
}
