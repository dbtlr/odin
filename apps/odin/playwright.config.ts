import { defineConfig } from '@playwright/test';

const ci = process.env['CI'] !== undefined;

// The browser suite: what jsdom cannot see of the chat page, which is layout,
// focus and pointer behavior. It drives the built server, so build first;
// `pnpm run test:browser` from the repository root does both.
export default defineConfig({
  testDir: 'browser',
  // Not a name the Vitest suite collects, so each runner sees its own files.
  testMatch: '*.browser.ts',
  fullyParallel: true,
  forbidOnly: ci,
  // A test that passes only on a second try hides a real race.
  retries: 0,
  // Each worker runs a browser and a server of its own.
  workers: ci ? 2 : 4,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: ci ? [['list'], ['github']] : 'list',
  use: {
    browserName: 'chromium',
    // Fails a press on a covered control well before the test's own limit.
    actionTimeout: 15_000,
    trace: 'retain-on-failure',
    // An installed worker would answer navigations in the server's place.
    serviceWorkers: 'block',
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1280, height: 800 } } },
    {
      name: 'phone',
      use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
    },
  ],
});
