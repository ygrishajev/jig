import { Result } from 'better-result';

import type { SandboxCredentialsInvalid } from '../../ports/agent-session.js';

/** Replaces every credential a sandbox holds in text that leaves it. */
type HideSecrets = (text: string) => string;

/** Where a sandbox's Codex login credentials come from, as they stand when output is released. */
interface LoginCredentials {
  credentials(): Promise<Result<string[], SandboxCredentialsInvalid>>;
}

/** What the sandbox is started with; sandcastle lets the variables jig passes win over the file. */
interface InjectedVariables {
  sandcastleEnvironment: Record<string, string>;
  credentials: Record<string, string>;
}

/**
 * Every credential a sandbox can print: the variables injected into it and its Codex login, read
 * again each time output leaves so a login the sandbox refreshed is hidden too.
 */
export class SandboxSecrets {
  private readonly variables: string[];

  constructor(
    { sandcastleEnvironment, credentials }: InjectedVariables,
    private readonly login?: LoginCredentials,
  ) {
    this.variables = Object.values({ ...sandcastleEnvironment, ...credentials });
  }

  async hider(): Promise<Result<HideSecrets, SandboxCredentialsInvalid>> {
    const login = (await this.login?.credentials()) ?? Result.ok([]);
    return login.map((tokens) => hiding([...this.variables, ...tokens]));
  }
}

function hiding(values: string[]): HideSecrets {
  const secrets = [...new Set(values)].filter((value) => value.length >= SHORTEST_SECRET);
  return (text) => {
    let hidden = '';
    let shownFrom = 0;
    for (const [start, end] of mergedRanges(occurrences(text, secrets))) {
      hidden += `${text.slice(shownFrom, start)}${MASK}`;
      shownFrom = end;
    }
    return `${hidden}${text.slice(shownFrom)}`;
  };
}

/**
 * Shorter values are flags and switches such as `CLAUDE_CODE_ENABLE_TELEMETRY=1`, not credentials;
 * hiding them would garble every line that happens to contain them.
 */
const SHORTEST_SECRET = 8;

/** Overlapping or touching matches become one stretch, so no part of either secret shows. */
function mergedRanges(ranges: [number, number][]): [number, number][] {
  const merged: [number, number][] = [];
  for (const [start, end] of [...ranges].sort(([a], [b]) => a - b)) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

function occurrences(text: string, secrets: string[]): [number, number][] {
  return secrets.flatMap((secret) => {
    const found: [number, number][] = [];
    for (let at = text.indexOf(secret); at !== -1; at = text.indexOf(secret, at + 1)) {
      found.push([at, at + secret.length]);
    }
    return found;
  });
}

/** Shown in place of each stretch of text that is, or overlaps, a credential. */
const MASK = '***';
