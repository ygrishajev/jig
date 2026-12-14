import { Result } from 'better-result';
import { parseEnv } from 'node:util';
import { z } from 'zod';

import { JIG_DIR } from '../../config/scratch-directory.js';
import { LocalPreparationFailed } from '../../ports/local-state.js';

/** Parser and schema diagnostics can quote the file, so the error names only the file. */
export function parseCredentials(
  text: string,
  parse: (text: string) => unknown = parseEnv,
): Result<Record<string, string>, LocalPreparationFailed> {
  const unreadableCredentials = (): LocalPreparationFailed =>
    new LocalPreparationFailed({ message: `Cannot parse ${CREDENTIALS_FILE} as a dotenv file.` });
  return Result.try({ try: (): unknown => parse(text), catch: unreadableCredentials }).andThen(
    (parsed) => {
      const credentials = credentialsSchema.safeParse(parsed);
      return credentials.success
        ? Result.ok(credentials.data)
        : Result.err(unreadableCredentials());
    },
  );
}

/** Credentials the operator keeps for this repository, relative to its root. */
export const CREDENTIALS_FILE = `${JIG_DIR}/.env`;

const credentialsSchema = z.record(z.string(), z.string());

/** The file text with one credential set and every other line kept. */
export function withCredential(current: string, name: string, value: string): string {
  const others = current.split('\n').filter((line) => line && !line.startsWith(`${name}=`));
  return `${[...others, `${name}="${value}"`].join('\n')}\n`;
}
