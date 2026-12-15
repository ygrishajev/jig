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
        statements: 87,
        branches: 96.5,
        functions: 85,
        lines: 87,
        ...Object.fromEntries(
          fullyCoveredOwners.map((owner) => [`src/${owner}/**`, { lines: 100 }]),
        ),
      },
    },
  },
});
