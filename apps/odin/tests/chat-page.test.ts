import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite-plus';
import type { ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test, vi } from 'vite-plus/test';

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

// These pages load on demand in the browser; a link straight to one still
// gets the page in its first HTML, not an empty region.
test('a link straight to a Settings or Schedule page renders that page on the server', async () => {
  const pages = [
    ['/chat?settings=policy', 'Loading the Policy…'],
    ['/chat?settings=model', 'class="column settings-page"'],
    ['/chat?schedules=true&page=new', 'Loading Schedules…'],
  ] as const;
  for (const [path, marker] of pages) {
    const response = await fetch(pageUrl(path), { redirect: 'manual' });
    expect(response.status, path).toBe(200);
    expect(await response.text(), path).toContain(marker);
  }
});

test('chat serves a scalable tab icon and a home screen icon for Apple devices', async () => {
  const html = await (await fetch(pageUrl('/chat'))).text();
  const tab = html.match(/<link[^>]+rel="icon"[^>]*>/)?.[0];
  expect(tab).toContain('sizes="any"');
  const touch = html.match(/<link[^>]+rel="apple-touch-icon"[^>]*>/)?.[0];
  for (const [link, type] of [
    [tab, 'image/svg+xml'],
    [touch, 'image/png'],
  ] as const) {
    const href = link?.match(/href="([^"]+)"/)?.[1];
    expect(href).toBeDefined();
    const response = await fetch(pageUrl(href!));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain(type);
  }
});

test('chat advertises an installable Odin app that launches at the Thread list', async () => {
  const html = await (await fetch(pageUrl('/chat?thread=one'))).text();
  expect(html).toMatch(/<link[^>]+rel="manifest"[^>]+href="\/manifest.json"/);
  const manifest = await fetch(pageUrl('/manifest.json'));
  expect(manifest.headers.get('content-type')).toContain('json');
  expect(await manifest.json()).toMatchObject({
    name: 'Odin',
    id: '/chat',
    start_url: '/chat',
    display: 'standalone',
    icons: [
      { sizes: '192x192', purpose: 'any' },
      { sizes: '512x512', purpose: 'any' },
      { sizes: '512x512', purpose: 'maskable' },
    ],
  });
});

test('only failed chat navigations get offline Retry, without saving or replaying requests', async () => {
  const script = await fetch(pageUrl('/sw.js'));
  expect(script.headers.get('content-type')).toContain('javascript');
  const worker = new EventTarget();
  const network = vi.fn<typeof fetch>();
  runInNewContext(await script.text(), {
    self: worker,
    location: pageUrl('/sw.js'),
    Response,
    URL,
    fetch: network,
  });

  function dispatch(path: string, mode = 'navigate', method = 'GET') {
    let reply: Promise<Response> | undefined;
    worker.dispatchEvent(
      Object.assign(new Event('fetch'), {
        request: { url: pageUrl(path).href, mode, method },
        respondWith: (response: Promise<Response>) => {
          reply = response;
        },
      }),
    );
    return reply;
  }
  expect(dispatch('/api/chat', 'cors', 'POST')).toBeUndefined();
  expect(dispatch('/api/threads')).toBeUndefined();
  expect(dispatch('/chat', 'cors')).toBeUndefined();
  expect(dispatch('/chat', 'navigate', 'POST')).toBeUndefined();
  expect(network).not.toHaveBeenCalled();

  network.mockRejectedValueOnce(new TypeError('offline'));
  const offline = await dispatch('/chat?thread=private');
  const html = await offline?.text();
  expect(html).toContain('Can’t reach Odin');
  expect(html).toContain('Retry');
  expect(html).toMatch(/<img[^>]+src="data:image\/svg\+xml/);
  expect(html).toContain('odin.theme');
  expect(html).toContain('Iris');
  expect(html).toContain('data:font/woff2');
  expect(html).not.toContain('@theme');
  expect(html).not.toContain('private');
  for (const status of [502, 503, 504]) {
    network.mockResolvedValueOnce(new Response(null, { status }));
    expect(await (await dispatch('/chat'))?.text()).toBe(html);
  }
  for (const status of [200, 403, 500]) {
    const response = new Response('online', { status });
    network.mockResolvedValueOnce(response);
    expect(await dispatch('/chat?settings=index')).toBe(response);
  }
  expect(network).toHaveBeenCalledTimes(7);
});
