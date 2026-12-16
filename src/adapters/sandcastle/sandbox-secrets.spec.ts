import { faker } from '@faker-js/faker';
import { Result } from 'better-result';
import { describe, expect, it } from 'vitest';

import { unwrap } from '../../../tests/support/unwrap.js';
import { SandboxCredentialsInvalid } from '../../ports/agent-session.js';
import { SandboxSecrets } from './sandbox-secrets.js';

describe('SandboxSecrets', () => {
  it('hides every occurrence of each injected value and login token, keeping the rest of the text whole', async () => {
    const credential = secret();
    const fromFile = secret();
    const token = secret();
    const hide = unwrap(
      await setup({
        credentials: { [variable()]: credential },
        sandcastleEnvironment: { [variable()]: fromFile },
        loginTokens: [token],
      }),
    );

    const hidden = hide(`  ${credential} and ${fromFile}\n${token}${credential}\t\n`);

    expect(hidden).toBe(`  *** and ***\n***\t\n`);
  });

  it('hides overlapping and nested credentials as one stretch, so no part of either shows', async () => {
    const start = secret();
    const middle = secret();
    const end = secret();
    const hide = unwrap(
      await setup({
        credentials: { [variable()]: `${start}${middle}`, [variable()]: middle },
        sandcastleEnvironment: { [variable()]: `${middle}${end}` },
      }),
    );
    const before = faker.lorem.word();
    const after = faker.lorem.word();

    expect(hide(`${before} ${start}${middle}${end} ${after}`)).toBe(`${before} *** ${after}`);
  });

  it('hides the credential jig passes in place of a .sandcastle/.env value of the same name', async () => {
    const name = variable();
    const passed = secret();
    const overridden = secret();
    const hide = unwrap(
      await setup({
        credentials: { [name]: passed },
        sandcastleEnvironment: { [name]: overridden },
      }),
    );

    expect(hide(`${passed} ${overridden}`)).toBe(`*** ${overridden}`);
  });

  it('leaves a value too short to be a credential, such as a switch, as it is', async () => {
    const text = `exit 1 after ${faker.lorem.word()}`;
    const hide = unwrap(await setup({ credentials: { [variable()]: '1' } }));

    expect(hide(text)).toBe(text);
  });

  it('reports a login it cannot read rather than hiding output without its tokens', async () => {
    const failure = new SandboxCredentialsInvalid({ message: faker.lorem.sentence() });

    const hider = await setup({ credentials: { [variable()]: secret() }, loginFails: failure });

    expect(hider.isErr() && hider.error).toBe(failure);
  });

  function setup(input: {
    credentials?: Record<string, string>;
    sandcastleEnvironment?: Record<string, string>;
    loginTokens?: string[];
    loginFails?: SandboxCredentialsInvalid;
  }) {
    const { loginTokens, loginFails } = input;
    const secrets = new SandboxSecrets(
      {
        credentials: input.credentials ?? {},
        sandcastleEnvironment: input.sandcastleEnvironment ?? {},
      },
      loginFails
        ? { credentials: async () => Result.err(loginFails) }
        : loginTokens && { credentials: async () => Result.ok(loginTokens) },
    );
    return secrets.hider();
  }
});

function secret() {
  return faker.string.alphanumeric(40);
}

function variable() {
  return `${faker.word.noun().toUpperCase()}_${faker.string.alpha(6).toUpperCase()}`;
}
