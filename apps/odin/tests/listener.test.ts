import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { get } from 'node:http';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { expect, test, vi } from 'vite-plus/test';
import { listen } from '../src/listener.ts';

const load = () => Promise.resolve((request: Request) => new Response(request.url));

test.each([
  ['ODIN_BIND', '0.0.0.0'],
  ['ODIN_BIND', ''],
  ['ODIN_PORT', '0'],
  ['ODIN_PORT', '443oops'],
  ['ODIN_PORT', '65536'],
  ['ODIN_ORIGIN', ''],
  ['ODIN_ORIGIN', 'http://odin.example'],
  ['ODIN_ORIGIN', 'https://odin.example/chat'],
  ['ODIN_ORIGIN', 'https://odin.example?x'],
  ['ODIN_ORIGIN', 'https://user@odin.example'],
])('rejects %s=%s before loading the store', async (key, value) => {
  const open = vi.fn(load);
  await expect(listen({ [key]: value }, open)).rejects.toThrow(key);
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

test.each(['SIGINT', 'SIGTERM'])(
  '%s stops the listener process even with work in flight',
  async (signal) => {
    const script = fileURLToPath(new URL('fixtures/stop-listener.ts', import.meta.url));
    const child = spawnSync(process.execPath, [script, signal], {
      env: { ODIN_PORT: String(await freePort()) },
      timeout: 8000,
      killSignal: 'SIGKILL',
    });
    expect(child.signal, child.stderr.toString()).toBe(signal);
  },
);

test('only the configured proxy host and origin reach the built app', async () => {
  const port = await freePort();
  const origin = 'https://odin.example:8443';
  const open = vi.fn(load);
  const server = await listen({ ODIN_PORT: String(port), ODIN_ORIGIN: origin + '/' }, open);
  try {
    expect(open).toHaveBeenCalledOnce();
    expect(server.url).toBe(`http://127.0.0.1:${port}/`);
    const request = (host: string, source?: string) =>
      new Promise<{ status: number | undefined; text: string }>((resolve, reject) => {
        const headers = source ? { host, origin: source } : { host };
        get(`${server.url}chat?thread=one`, { headers }, (response) => {
          let text = '';
          response.setEncoding('utf8');
          response.on('data', (chunk: string) => {
            text += chunk;
          });
          response.on('end', () => resolve({ status: response.statusCode, text }));
        }).on('error', reject);
      });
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
