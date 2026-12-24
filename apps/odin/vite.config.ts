import tailwindcss from '@tailwindcss/vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import viteReact from '@vitejs/plugin-react';
import { defineConfig } from 'vite-plus';

export default defineConfig({
  plugins: [tailwindcss(), tanstackStart(), viteReact()],
  // The first request compiles the Start server in each integration suite, which
  // takes many seconds on a busy host. More workers than this slow each other
  // down until those tests time out.
  test: {
    maxWorkers: 4,
    testTimeout: 120_000,
    hookTimeout: 120_000,
    setupFiles: ['./tests/fixtures/wait-longer.ts'],
  },
});
