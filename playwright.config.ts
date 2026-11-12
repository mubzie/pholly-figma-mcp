import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/ui',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: true,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: 'http://127.0.0.1:8877',
    trace: 'on-first-retry'
  },
  webServer: {
    command: 'node tests/ui/server.mjs',
    url: 'http://127.0.0.1:8877/apps/plugin/dev/states.html?state=empty',
    reuseExistingServer: !process.env.CI,
    timeout: 15_000
  }
});
