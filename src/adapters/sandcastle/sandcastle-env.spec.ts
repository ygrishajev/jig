import { faker } from '@faker-js/faker';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { tempDirectory } from '../../../tests/support/temp-directory.js';
import { sandcastleEnvKeys, sandcastleEnvValues } from './sandcastle-env.js';

describe('.sandcastle/.env', () => {
  it('names every variable the file would inject, without their values', async () => {
    const secret = faker.string.alphanumeric(40);
    const { repoRoot, writeEnvFile } = await setup();
    await writeEnvFile(
      [
        '  # OLD_TOKEN=revoked',
        '',
        `GITHUB_TOKEN=${secret}`,
        ' EMPTY_HERE = ',
        'not a variable',
      ].join('\n'),
    );

    const keys = await sandcastleEnvKeys(repoRoot);

    expect(keys).toEqual(['GITHUB_TOKEN', 'EMPTY_HERE']);
    expect(keys.join()).not.toContain(secret);
  });

  it('names nothing when the repository has no such file', async () => {
    const { repoRoot } = await setup();

    expect(await sandcastleEnvKeys(repoRoot)).toEqual([]);
  });

  describe('sandcastleEnvValues', () => {
    it('reads each value as sandcastle injects it, taking an empty one from the host', async () => {
      const plain = faker.string.alphanumeric(40);
      const quoted = faker.string.alphanumeric(40);
      const escaped = faker.string.alphanumeric(20);
      const fromHost = faker.string.alphanumeric(40);
      const { repoRoot, writeEnvFile } = await setup();
      await writeEnvFile(
        [
          `PLAIN=${plain}`,
          `SINGLE='${quoted}'`,
          `DOUBLE="${escaped}\\n${escaped}"`,
          'FROM_HOST=',
          'UNSET_ON_HOST=',
        ].join('\n'),
      );

      const values = await sandcastleEnvValues(repoRoot, (name) =>
        name === 'FROM_HOST' ? fromHost : undefined,
      );

      expect(values).toEqual({
        PLAIN: plain,
        SINGLE: quoted,
        DOUBLE: `${escaped}\n${escaped}`,
        FROM_HOST: fromHost,
      });
    });
  });

  async function setup() {
    const repoRoot = await tempDirectory('jig-sandcastle-env-');
    const writeEnvFile = async (content: string) => {
      await mkdir(path.join(repoRoot, '.sandcastle'), { recursive: true });
      await writeFile(path.join(repoRoot, '.sandcastle', '.env'), content);
    };
    return { repoRoot, writeEnvFile };
  }
});
