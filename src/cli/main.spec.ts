import { faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { JigOperations } from '../app/api.js';
import type { CommandIo } from './command-io.js';
import { buildCli } from './main.js';

describe('buildCli', () => {
  it('composes the core commands without the GitHub command and reports the version it was given', () => {
    const version = faker.system.semver();
    const program = buildCli(mock<JigOperations>(), mock<CommandIo>(), version);
    expect(program.commands.map((command) => command.name())).toContain('run');
    expect(program.commands.map((command) => command.name())).not.toContain('github');
    expect(program.version()).toBe(version);
  });
});
