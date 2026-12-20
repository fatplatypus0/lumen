import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.PORT ?? 4311);

/**
 * Sandboxes without access to Playwright's browser CDN set PW_CHROME_PATH (plus
 * LD_LIBRARY_PATH for that binary's shared libraries) to drive an existing Chromium.
 * CI installs Playwright's own build and leaves both unset.
 */
const executablePath = process.env.PW_CHROME_PATH;

export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  // One worker: every test talks to the same server and the same demo database.
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // Existing specs run as a returning user; e2e/tour.spec.ts opts into a fresh
    // state (e2e/fresh-state.json) to exercise the first-run guided tour.
    storageState: 'e2e/seeded-state.json',
    ...(executablePath
      ? {
          launchOptions: {
            executablePath,
            env: { ...process.env, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } as Record<string, string>,
          },
        }
      : {}),
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] }, testIgnore: /mobile\.spec\.ts/ },
    // Phone-sized Chromium: iPhone metrics with the browser that's actually installed.
    { name: 'mobile', testMatch: /mobile\.spec\.ts/, use: { ...devices['iPhone 13'], defaultBrowserType: 'chromium' } },
  ],
  webServer: {
    command: 'npm start',
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    env: {
      PORT: String(PORT),
      LUMEN_DATA_DIR: process.env.LUMEN_DATA_DIR ?? '/tmp/lumen-e2e',
    },
  },
});
