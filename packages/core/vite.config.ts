import { defineConfig } from 'vite-plus';

export default defineConfig({
  // Some tests start child processes, which take many seconds on a busy host.
  // More workers than this slow each other down until those tests time out.
  test: { maxWorkers: 4, testTimeout: 120_000, hookTimeout: 120_000 },
});
