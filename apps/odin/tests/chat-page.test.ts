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

test('the chat page names a new Thread in its URL, so a reload keeps the Thread', async () => {
  const response = await fetch(pageUrl('/chat'), { redirect: 'manual' });

  expect(response.status).toBeGreaterThanOrEqual(300);
  expect(response.status).toBeLessThan(400);
  const location = new URL(response.headers.get('location') ?? '', pageUrl('/'));
  expect(location.pathname).toBe('/chat');
  expect(location.searchParams.get('thread')).toMatch(
    /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/,
  );
});

test('the chat page keeps the Thread its URL names, without a redirect', async () => {
  const response = await fetch(pageUrl('/chat?thread=thread-from-url'), { redirect: 'manual' });

  expect(response.status).toBe(200);
  expect(await response.text()).toContain('<h1>Chat</h1>');
});
