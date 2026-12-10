import { fileURLToPath } from 'node:url';
import { createServer } from 'vite-plus';
import type { ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';

const appRoot = fileURLToPath(new URL('..', import.meta.url));

let server: ViteDevServer;

beforeAll(async () => {
  server = await createServer({ root: appRoot, logLevel: 'silent', server: { port: 0 } });
  await server.listen();
});

afterAll(async () => {
  await server.close();
});

test('the home page shows the server status from core', async () => {
  const url = server.resolvedUrls?.local[0];
  expect(url).toBeDefined();

  const response = await fetch(new URL('/', url));
  const html = await response.text();

  expect(response.status).toBe(200);
  expect(html).toContain('<h1>Odin</h1>');
  expect(html).toContain('Server state: running');
});
