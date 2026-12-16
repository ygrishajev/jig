import { Result } from 'better-result';

import type { SandboxCredentialsInvalid } from '../../ports/agent-session.js';
import { isTelemetrySwitch } from '../telemetry/open-telemetry.js';

type HideSecrets = (text: string) => string;

interface LoginCredentials {
  credentials(): Promise<Result<string[], SandboxCredentialsInvalid>>;
}

interface InjectedVariables {
  sandcastleEnvironment: Record<string, string>;
  telemetryEnvironment: Record<string, string>;
  credentials: Record<string, string>;
}

/**
 * Sandcastle lets the variables jig passes win over `.sandcastle/.env`, so a file value they
 * replace never reaches the sandbox. Every injected value is hidden whatever its length, as the
 * file may hold a short password; only a telemetry switch is known to carry none. The login is
 * read again each time output leaves, so a login the sandbox refreshed is hidden too.
 */
export class SandboxSecrets {
  private readonly injected: string[];

  constructor(
    { sandcastleEnvironment, telemetryEnvironment, credentials }: InjectedVariables,
    private readonly login?: LoginCredentials,
  ) {
    const passed = { ...telemetryEnvironment, ...credentials };
    const fromFile = Object.entries(sandcastleEnvironment).filter(([name]) => !(name in passed));
    this.injected = [...Object.entries(passed), ...fromFile]
      .filter(([name]) => !isTelemetrySwitch(name))
      .map(([, value]) => value);
  }

  async hider(): Promise<Result<HideSecrets, SandboxCredentialsInvalid>> {
    const login = (await this.login?.credentials()) ?? Result.ok([]);
    return login.map((tokens) => hiding([...this.injected, ...tokens]));
  }
}

function hiding(values: string[]): HideSecrets {
  const secrets = [...new Set(values)].filter((value) => value !== '');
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

const MASK = '***';
