import { faker } from '@faker-js/faker';
import { vi } from 'vitest';

import type { StandardInput } from '../../src/ports/request-inputs.js';

export function fakeStandardInput({
  text = faker.lorem.paragraph(),
  isTerminal = false,
}: { text?: string; isTerminal?: boolean } = {}): StandardInput {
  return { isTerminal, readAll: vi.fn(async () => text) };
}
