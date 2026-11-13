import { defineConfig, devices } from '@playwright/test';

// The e2e stack (scripts/e2e-servers.ts) uses its own database, random secrets and ports 4010 and 4110.
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 }, // a busy development machine can make a chat turn slower than the 5 s default
  reporter: [['list']],
  use: { baseURL: 'http://localhost:4010', trace: 'off', screenshot: 'off', video: 'off' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npx tsx scripts/e2e-servers.ts',
    url: 'http://127.0.0.1:4010/healthz',
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
