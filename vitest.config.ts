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
        statements: 85.09,
        branches: 96.92,
        functions: 85.82,
        lines: 85.09,
        ...Object.fromEntries(
          fullyCoveredOwners.map((owner) => [`src/${owner}/**`, { lines: 100 }]),
        ),
      },
    },
  },
});
