import { readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * The variables sandcastle injects into every sandbox from `.sandcastle/.env`, beside the
 * credentials jig passes: each key in the file, valued from the file or else the host's
 * environment. Only the names are read, so they can be reported without the values.
 */
export async function sandcastleEnvKeys(repoRoot: string): Promise<string[]> {
  const entries = await sandcastleEnvEntries(repoRoot);
  return entries.map(([key]) => key);
}

async function sandcastleEnvEntries(repoRoot: string): Promise<[string, string][]> {
  const content = await readFile(path.join(repoRoot, '.sandcastle', '.env'), 'utf-8').catch(
    () => '',
  );
  return content.split('\n').flatMap((line): [string, string][] => {
    const trimmed = line.trim();
    const separator = trimmed.indexOf('=');
    if (trimmed.startsWith('#') || separator === -1) return [];
    return [[trimmed.slice(0, separator).trim(), trimmed.slice(separator + 1).trim()]];
  });
}

/**
 * What `.sandcastle/.env` puts into the sandbox, read as sandcastle reads it: a quoted value is
 * unquoted, an empty one is taken from the host, and a variable the host does not set is left out.
 */
export async function sandcastleEnvValues(
  repoRoot: string,
  hostVariable: (name: string) => string | undefined,
): Promise<Record<string, string>> {
  const entries = await sandcastleEnvEntries(repoRoot);
  return Object.fromEntries(
    entries.flatMap(([key, value]) => {
      const injected = unquote(value) || hostVariable(key);
      return injected ? [[key, injected]] : [];
    }),
  );
}

function unquote(value: string): string {
  const quote = value.length >= 2 && value[0] === value.at(-1) ? value[0] : undefined;
  if (quote === "'") return value.slice(1, -1);
  if (quote !== '"') return value;
  return value.slice(1, -1).replaceAll(/\\([nrt\\])/g, (_, escaped: string) => ESCAPED[escaped]);
}

/** The escapes sandcastle expands inside a double-quoted `.sandcastle/.env` value. */
const ESCAPED: Record<string, string> = { n: '\n', r: '\r', t: '\t', '\\': '\\' };
