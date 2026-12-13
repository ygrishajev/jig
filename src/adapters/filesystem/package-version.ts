import { readFileSync } from 'node:fs';
import { z } from 'zod';

/** The version in jig's own package manifest, which ships beside the built code. */
export function jigPackageVersion(): string {
  const manifest = new URL('../../../package.json', import.meta.url);
  return packageManifestSchema.parse(JSON.parse(readFileSync(manifest, 'utf-8'))).version;
}

const packageManifestSchema = z.object({ version: z.string().min(1) });
