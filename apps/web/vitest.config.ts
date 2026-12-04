import { defineConfig } from 'vitest/config';

// The suite normally runs from the repository root (see ../../vitest.config.ts). This file only keeps a run
// started from apps/web on the unit tests: the Playwright specs in e2e/ run with `pnpm test:e2e`.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    exclude: ['**/node_modules/**', 'e2e/**'],
    testTimeout: 30000,
    pool: 'forks',
  },
});
