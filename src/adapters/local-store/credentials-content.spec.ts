import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';

import { unwrap } from '../../../tests/support/unwrap.js';
import { LocalPreparationFailed } from '../../ports/local-state.js';
import { CREDENTIALS_FILE, parseCredentials, withCredential } from './credentials-content.js';

describe('parseCredentials', () => {
  it('reads dotenv lines, comments and quoting', () => {
    const [token, key] = [faker.string.alphanumeric(20), faker.string.alphanumeric(20)];

    const parsed = parseCredentials(`# by hand\nTOKEN=${token}\nexport KEY='${key}'\n`);

    expect(unwrap(parsed)).toEqual({ TOKEN: token, KEY: key });
  });

  it('reads an empty file as no credentials', () => {
    expect(unwrap(parseCredentials(''))).toEqual({});
  });

  it('refuses a parser that throws, naming the file and not the parser message', () => {
    const secret = faker.string.alphanumeric(20);

    const parsed = parseCredentials(faker.lorem.word(), () => {
      throw new Error(secret);
    });

    expect(parsed.isErr() && parsed.error).toBeInstanceOf(LocalPreparationFailed);
    expect(parsed.isErr() && parsed.error.message).toContain(CREDENTIALS_FILE);
    expect(parsed.isErr() && parsed.error.message).not.toContain(secret);
  });

  it('refuses parsed values that are not all strings', () => {
    const parsed = parseCredentials(faker.lorem.word(), () => ({ KEY: faker.number.int() }));

    expect(parsed.isErr() && parsed.error).toBeInstanceOf(LocalPreparationFailed);
    expect(parsed.isErr() && parsed.error.message).toContain(CREDENTIALS_FILE);
  });
});

describe('withCredential', () => {
  it('writes the first credential into an empty file', () => {
    const value = faker.string.alphanumeric(20);

    expect(withCredential('', 'KEY', value)).toBe(`KEY="${value}"\n`);
  });

  it('appends a new credential after the existing lines', () => {
    const [other, value] = [faker.string.alphanumeric(20), faker.string.alphanumeric(20)];

    expect(withCredential(`OTHER=${other}\n`, 'KEY', value)).toBe(
      `OTHER=${other}\nKEY="${value}"\n`,
    );
  });

  it('replaces a credential of the same name and keeps the others', () => {
    const [other, value] = [faker.string.alphanumeric(20), faker.string.alphanumeric(20)];

    const text = withCredential(`KEY=old\nOTHER=${other}\n`, 'KEY', value);

    expect(text).toBe(`OTHER=${other}\nKEY="${value}"\n`);
  });

  it('keeps a credential whose name only starts with the given name', () => {
    const [longer, value] = [faker.string.alphanumeric(20), faker.string.alphanumeric(20)];

    const text = withCredential(`KEY_LONG=${longer}\n`, 'KEY', value);

    expect(text).toBe(`KEY_LONG=${longer}\nKEY="${value}"\n`);
  });

  it('drops blank lines', () => {
    const value = faker.string.alphanumeric(20);

    expect(withCredential('A=1\n\n\nB=2\n', 'KEY', value)).toBe(`A=1\nB=2\nKEY="${value}"\n`);
  });
});
