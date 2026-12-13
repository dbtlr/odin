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

function pageUrl(path: string): URL {
  const url = server.resolvedUrls?.local[0];
  if (url === undefined) {
    throw new Error('The Odin app has no local URL');
  }
  return new URL(path, url);
}

test('home keeps its own URL and cannot submit an unhydrated draft', async () => {
  const response = await fetch(pageUrl('/chat'), { redirect: 'manual' });
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain('Loading Threads');
  expect(html).not.toContain('<form');
});

test('a Thread URL loads the chat window without a redirect', async () => {
  const response = await fetch(pageUrl('/chat?thread=thread-from-url'), { redirect: 'manual' });
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('Loading Threads');
});
