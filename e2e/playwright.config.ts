import { defineConfig } from '@playwright/test'

/**
 * The built frontend, served by the real backend, against a fake GitHub, in a real browser. Build the
 * frontend first (`cd frontend && npm run build`): the tests serve frontend/dist.
 */
export default defineConfig({
  testDir: './tests',
  // One backend and one fake GitHub per test, but timing-based scenarios (refresh cycles, an outage) are
  // steadier without other tests competing for the machine
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 1280, height: 800 }
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }]
})
