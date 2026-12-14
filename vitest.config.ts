import { defineConfig } from 'vitest/config';

const fullyCoveredOwners = ['app', 'config', 'flow', 'ports', 'prompts', 'steps'];

export default defineConfig({
  test: {
    workspace: 'vitest.specs.workspace.ts',
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.spec.ts'],
      reporter: ['text', 'html', 'lcov'],
      thresholds: {
        statements: 87.9,
        branches: 97.2,
        functions: 85.5,
        lines: 87.9,
        ...Object.fromEntries(
          fullyCoveredOwners.map((owner) => [`src/${owner}/**`, { lines: 100 }]),
        ),
      },
    },
  },
});
