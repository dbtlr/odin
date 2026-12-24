import tailwindcss from '@tailwindcss/vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import viteReact from '@vitejs/plugin-react';
import { defineConfig } from 'vite-plus';

export default defineConfig({
  plugins: [tailwindcss(), tanstackStart(), viteReact()],
  server: {
    fs: {
      deny: [
        // Vite's own list, which this one replaces.
        '.env',
        '.env.*',
        '*.{crt,pem,key,p12,pfx,cer,der}',
        '.npmrc',
        '.yarnrc.yml',
        '**/.git/**',
        // The Thread store and what sits beside it. Reading the lock file in the
        // server's process would drop its claim on the store.
        '*.lock',
        '*.db',
        '*.db-*',
        '**/*.db.memory/**',
      ],
    },
  },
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
