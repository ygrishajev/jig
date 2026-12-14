import { faker } from '@faker-js/faker';
import { simpleGit } from 'simple-git';
import { describe, expect, it } from 'vitest';

import { createTempRepo } from '../../../tests/support/temp-repo.js';
import { unwrap } from '../../../tests/support/unwrap.js';
import { githubOriginName } from './github-origin.js';

describe('githubOriginName', () => {
  it.each([
    (name: string) => `https://github.com/${name}.git`,
    (name: string) => `git@github.com:${name}.git`,
    (name: string) => `ssh://git@github.com/${name}.git`,
    (name: string) => `https://github.com/${name}/`,
  ])('reads the repository a GitHub origin names: %s', async (urlOf) => {
    const { dir, name } = await setup();
    await simpleGit(dir).addRemote('origin', urlOf(name));

    expect(unwrap(await githubOriginName(dir))).toBe(name);
  });

  it('names nothing for an origin outside GitHub', async () => {
    const { dir, name } = await setup();
    await simpleGit(dir).addRemote('origin', `https://${faker.internet.domainName()}/${name}.git`);

    expect(unwrap(await githubOriginName(dir))).toBeUndefined();
  });

  it('refuses a clone without an origin', async () => {
    const { dir } = await setup();

    const result = await githubOriginName(dir);

    expect(result.isErr() && result.error._tag).toBe('GithubSetupInvalid');
  });

  async function setup() {
    const { dir } = await createTempRepo();
    return { dir, name: `${faker.string.alpha(10)}/${faker.string.alpha(10)}` };
  }
});
