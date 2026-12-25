import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { expect, test, vi } from 'vite-plus/test';
import { listen } from '../src/listener.ts';

const password = 'correct horse battery';
const load = () => Promise.resolve((request: Request) => new Response(request.url));

test.each([
  ['ODIN_BIND', '192.0.2.1'],
  ['ODIN_BIND', '::'],
  ['ODIN_BIND', ''],
  ['ODIN_PORT', '0'],
  ['ODIN_PORT', '443oops'],
  ['ODIN_PORT', '65536'],
  ['ODIN_ORIGIN', ''],
  ['ODIN_ORIGIN', 'http://odin.example'],
  ['ODIN_ORIGIN', 'https://odin.example/chat'],
  ['ODIN_ORIGIN', 'https://odin.example?x'],
  ['ODIN_ORIGIN', 'https://user@odin.example'],
  ['ODIN_OWNER_PASSWORD', ''],
  ['ODIN_OWNER_PASSWORD', 'fifteen letters'],
  ['ODIN_OWNER_PASSWORD', 'x'.repeat(257)],
  // As a file with a line break at its end gives it.
  ['ODIN_OWNER_PASSWORD', 'correct horse battery\n'],
])('rejects %s=%s before loading the store', async (key, value) => {
  const open = vi.fn(load);
  await expect(listen({ [key]: value }, open)).rejects.toThrow(key);
  expect(open).not.toHaveBeenCalled();
});

test('listening beyond loopback needs the public origin first', async () => {
  const open = vi.fn(load);
  await expect(listen({ ODIN_BIND: '0.0.0.0' }, open)).rejects.toThrow('ODIN_ORIGIN');
  expect(open).not.toHaveBeenCalled();
});

test('a public origin needs a password first', async () => {
  const open = vi.fn(load);
  await expect(listen({ ODIN_ORIGIN: 'https://odin.example' }, open)).rejects.toThrow(
    'ODIN_OWNER_PASSWORD',
  );
  expect(open).not.toHaveBeenCalled();
});

test('a port already in use never triggers recovery', async () => {
  const busy = createServer().listen(0, '127.0.0.1');
  await once(busy, 'listening');
  try {
    const address = busy.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP');
    }
    const open = vi.fn(load);
    await expect(listen({ ODIN_PORT: String(address.port) }, open)).rejects.toThrow('EADDRINUSE');
    expect(open).not.toHaveBeenCalled();
  } finally {
    busy.close();
  }
});

async function freePort() {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const address = probe.address();
  probe.close();
  if (!address || typeof address === 'string') {
    throw new Error('Expected TCP');
  }
  return address.port;
}

// The kernel gives process 1 no default action for a signal, so there the
// server ends itself. Elsewhere the default action ends it, which waits for nothing.
test.each([
  ['SIGINT', 'process-1', { status: 130, signal: null }],
  ['SIGTERM', 'process-1', { status: 143, signal: null }],
  ['SIGINT', 'any-process', { status: null, signal: 'SIGINT' }],
  ['SIGTERM', 'any-process', { status: null, signal: 'SIGTERM' }],
] as const)('%s ends the server as %s, even with work in flight', async (signal, as, end) => {
  const script = fileURLToPath(new URL('fixtures/stop-listener.ts', import.meta.url));
  const child = spawnSync(process.execPath, [script, signal, as], {
    env: { ODIN_PORT: String(await freePort()) },
    timeout: 8000,
    killSignal: 'SIGKILL',
  });
  expect(child, child.stderr.toString()).toMatchObject(end);
});

interface Sent {
  readonly path: string;
  readonly host: string;
  readonly source?: string | undefined;
  readonly method?: string;
}

/** Sends `path` as it is written, which `fetch` would normalize first. */
function send(url: string | undefined, { path, host, source, method = 'GET' }: Sent) {
  const { hostname, port } = new URL(url ?? '');
  return new Promise<{ status: number | undefined; text: string }>((resolve, reject) => {
    const headers = source === undefined ? { host } : { host, origin: source };
    httpRequest({ hostname, port, path, method, headers }, (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        text += chunk;
      });
      response.on('end', () => resolve({ status: response.statusCode, text }));
    })
      .on('error', reject)
      .end();
  });
}

test('only the configured proxy host and origin reach the built app', async () => {
  const port = await freePort();
  const origin = 'https://odin.example:8443';
  const open = vi.fn(load);
  const server = await listen(
    { ODIN_PORT: String(port), ODIN_ORIGIN: origin + '/', ODIN_OWNER_PASSWORD: password },
    open,
  );
  try {
    expect(open).toHaveBeenCalledOnce();
    expect(server.url).toBe(`http://127.0.0.1:${port}/`);
    const request = (host: string, source?: string) =>
      send(server.url, { path: '/chat?thread=one', host, source });
    expect(await request('odin.example:8443', origin)).toEqual({
      status: 200,
      text: origin + '/chat?thread=one',
    });
    expect((await request('odin.example:8443')).status).toBe(200);
    expect((await request('odin.example')).status).toBe(403);
    expect((await request('odin.example:8443', 'https://other.example')).status).toBe(403);
  } finally {
    await server.close(true);
  }
});

test('a health check may name a loopback host, and nothing else may', async () => {
  const port = await freePort();
  const origin = 'https://odin.example';
  const env = {
    ODIN_BIND: '0.0.0.0',
    ODIN_PORT: String(port),
    ODIN_ORIGIN: origin,
    ODIN_OWNER_PASSWORD: password,
  };
  const server = await listen(env, load);
  try {
    const url = `http://127.0.0.1:${port}`;
    const status = async (sent: Partial<Sent>) =>
      (await send(url, { path: '/health', host: `127.0.0.1:${port}`, ...sent })).status;

    expect(await send(url, { path: '/health', host: 'localhost:6346' })).toEqual({
      status: 200,
      text: `${origin}/health`,
    });
    for (const host of ['127.0.0.1', `127.0.0.1:${port}`, '[::1]:3000', 'odin.example']) {
      expect(await status({ host }), host).toBe(200);
    }
    expect(await status({ method: 'HEAD' })).toBe(200);
    expect(await status({ source: origin })).toBe(200);

    for (const host of ['evil.example', 'localhost.evil.example', '127.0.0.1.evil.example']) {
      expect(await status({ host }), host).toBe(403);
    }
    expect(await status({ source: 'https://evil.example' })).toBe(403);
    expect(await status({ method: 'POST' })).toBe(403);
    for (const path of [
      '/',
      '/api/threads',
      '/health/',
      '/health/../api/threads',
      '/health/%2e%2e/api/threads',
      '/%68ealth',
      '//health',
      '/health?x=1',
      '/x/../health',
    ]) {
      expect(await status({ path }), path).toBe(403);
    }
  } finally {
    await server.close(true);
  }
});
