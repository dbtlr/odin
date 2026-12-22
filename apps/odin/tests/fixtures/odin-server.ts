// Run by tests/one-server.test.ts in a child process: an Odin server under the
// development server, configured by ODIN_CONFIG. Prints its URL once it
// listens, and serves until the parent stops it.
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite-plus';

const app = await createServer({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  logLevel: 'silent',
  server: { port: 0 },
});
await app.listen();
process.stdout.write(`${app.resolvedUrls?.local[0]}\n`);
