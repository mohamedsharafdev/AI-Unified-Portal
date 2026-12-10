import { defineConfig, devices } from '@playwright/test';

/**
 * Browser gate test. Expects the stack to be running (CI starts it; locally see
 * docs/runbook.md "Portal locally"): API, worker, PostgreSQL with the demo tenant,
 * Redis, the test IdP on https://localhost:8443 and the portal on PORTAL_URL.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.PORTAL_URL ?? 'http://localhost:5173',
    // The test IdP uses a self-signed certificate (tenant_idp accepts https issuers only).
    ignoreHTTPSErrors: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {},
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 900 } } },
    { name: 'phone', use: { ...devices['Pixel 7'] } },
  ],
});
