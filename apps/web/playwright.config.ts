import { defineConfig, devices } from '@playwright/test';

/**
 * E2E runs against an ALREADY RUNNING server (no webServer is started).
 *   E2E_BASE_URL=http://127.0.0.1:3100 pnpm --filter @resume-studio/web test:e2e
 * NOTE: use `localhost`, not 127.0.0.1: `next dev` blocks dev resources/HMR for other origins, so React never hydrates.
 * The workspace must hold the synthetic demo data (demo login). Tests never trigger model calls.
 */
const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:3100';

export default defineConfig({
  testDir: './e2e',
  testMatch: /.*\.spec\.ts|.*\.setup\.ts/,
  outputDir: './e2e/.results',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    baseURL,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
    actionTimeout: 10_000,
    navigationTimeout: 45_000,
  },
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts/ },
    {
      name: 'e2e',
      testIgnore: [/auth\.setup\.ts/, /screenshots\.spec\.ts/],
      dependencies: ['setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        storageState: 'e2e/.auth/state.json',
      },
    },
    {
      name: 'screenshots',
      testMatch: /screenshots\.spec\.ts/,
      dependencies: ['setup'],
      timeout: 900_000,
      use: { ...devices['Desktop Chrome'], storageState: 'e2e/.auth/state.json' },
    },
  ],
});
