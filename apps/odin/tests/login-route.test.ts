import { readdirSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite-plus';
import type { ViteDevServer } from 'vite-plus';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vite-plus/test';

// The owner's login over HTTP (docs/configuration.md, "The owner's login"),
// through the server entry that the built and the development server share.

const password = 'correct horse battery';
const routes = fileURLToPath(new URL('../src/routes', import.meta.url));
const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
let app: ViteDevServer;
let directory: string;
let configFile: string;

const config = () =>
  JSON.stringify({
    agent: {
      name: 'Huginn',
      instructions: 'You are Huginn.',
      model: {
        provider: 'openai-compatible',
        baseURL: 'http://127.0.0.1:9/v1',
        model: 'test-model',
        apiKeyEnv: 'ODIN_TEST_MODEL_KEY',
      },
    },
    store: { file: join(directory, 'odin.db') },
    mcp: { tools: ['list_threads'] },
  });

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'odin-login-route-'));
  configFile = join(directory, 'odin.config.json');
  process.env['ODIN_CONFIG'] = configFile;
  process.env['ODIN_OWNER_PASSWORD'] = password;
  app = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0 },
  });
  await app.listen();
});
afterEach(() => {
  errors.mockClear();
});
afterAll(async () => {
  await app.close();
  delete process.env['ODIN_OWNER_PASSWORD'];
  delete process.env['ODIN_CONFIG'];
  await rm(directory, { recursive: true });
});

function send(path: string, init: RequestInit = {}) {
  // Joined as text, because `new URL('//health', base)` names another host.
  return fetch(`${app.resolvedUrls?.local[0]?.replace(/\/$/, '')}${path}`, {
    redirect: 'manual',
    ...init,
  });
}
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  send(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

/** Logs in, and answers the cookie the browser would send from then on. */
async function logIn(): Promise<string> {
  const response = await post('/api/login', { password });
  expect(response.status).toBe(204);
  return response.headers.get('set-cookie')?.split(';')[0] ?? '';
}

// This runs first: the store cannot open until the configuration file exists.
test('while the store is not open, nobody learns why without a login', async () => {
  const page = await send('/chat');
  expect([page.status, page.headers.get('location')]).toEqual([303, '/login?next=%2Fchat']);
  expect((await send('/login')).status).toBe(200);
  // A browser that logged in before gets the same page, not an error and not a loop.
  const cookie = 'odin_login=anything';
  expect((await send('/login', { headers: { cookie } })).status).toBe(200);
  expect((await send('/chat', { headers: { cookie } })).status).toBe(303);

  const answers = [
    await send('/api/threads', { headers: { cookie } }),
    await post('/api/login', { password }),
    await post('/mcp', {}, { authorization: 'Bearer odin_anything' }),
  ];
  for (const answer of answers) {
    expect(answer.status, answer.url).toBe(503);
    expect(await answer.text(), answer.url).not.toMatch(/odin\.config|ODIN_CONFIG|\/tmp/);
  }
  expect(errors.mock.calls.flat().join('\n')).toContain(configFile);

  await writeFile(configFile, config());
  await logIn();
});

/** Every route the app has, by the path of its file. */
const paths = readdirSync(routes, { recursive: true, encoding: 'utf8' })
  .filter((file) => /\.tsx?$/.test(file) && !file.startsWith('__root'))
  .map(
    (file) =>
      '/' +
      file
        .replace(/\.tsx?$/, '')
        .replaceAll('[.]', '\0')
        .replaceAll('.', '/')
        .replaceAll('\0', '.')
        .replace(/^index$/, '')
        .replaceAll('$id', 'a'.repeat(64)),
  );
const open = ['/login', '/api/login', '/health', '/sw.js', '/mcp', '/mcp/pair', '/mcp/pair/key'];

test('every route but the open ones refuses a request with no login, or with a Caller’s key', async () => {
  expect(paths).toEqual(expect.arrayContaining([...open, '/', '/chat', '/api/threads']));
  const credentials: ReadonlyArray<Record<string, string>> = [
    {},
    { cookie: 'odin_login=guess' },
    { authorization: 'Bearer odin_key' },
  ];
  const guarded = [
    ...paths.filter((path) => !open.includes(path)),
    '/api/no-such-route',
    '/_serverFn/anything',
  ];
  for (const path of guarded) {
    for (const headers of credentials) {
      const got = await send(path, { headers });
      const page = path === '/' || path === '/chat';
      expect(got.status, `GET ${path}`).toBe(page ? 303 : 401);
      const posted = await post(path, {}, headers);
      expect(posted.status, `POST ${path}`).toBe(401);
      expect(await posted.json()).toEqual({ error: 'Log in to Odin first.' });
    }
  }
});

test('an open route is open by its exact address and method alone', async () => {
  for (const path of ['/health/', '/HEALTH', '/%68ealth', '//health', '/login/x', '/mcp/other']) {
    expect((await send(path)).status, path).toBe(303);
  }
  for (const path of ['/health', '/sw.js', '/login']) {
    expect((await post(path, {})).status, path).toBe(401);
  }
  expect((await send('/health', { method: 'HEAD' })).status).toBe(200);
});

test('nothing of the owner’s shows before the login', async () => {
  const shown = await Promise.all(
    ['/login', '/health', '/sw.js'].map(async (path) => (await send(path)).text()),
  );
  expect(shown.join('\n')).not.toMatch(/Huginn|test-model/);
});

test('a login opens the owner’s routes, and never /mcp', async () => {
  const cookie = await logIn();

  expect((await send('/api/threads', { headers: { cookie } })).status).toBe(200);
  const page = await send('/chat', { headers: { cookie } });
  expect(await page.text()).toContain('Huginn');
  expect((await post('/mcp', {}, { cookie })).status).toBe(401);
});

test('the login goes on to the address that was asked for, and only within Odin', async () => {
  const asked = '/chat?thread=t1&settings=index';
  const refused = await send(asked);
  const login = refused.headers.get('location') ?? '';
  expect(login).toBe(`/login?next=${encodeURIComponent(asked)}`);

  const cookie = await logIn();
  expect((await send(login, { headers: { cookie } })).headers.get('location')).toBe(asked);
  for (const next of [
    'https://evil.example/',
    '//evil.example',
    String.raw`/\evil.example`,
    'javascript:alert(1)',
    '/login',
    '',
  ]) {
    const response = await send(`/login?next=${encodeURIComponent(next)}`, { headers: { cookie } });
    expect(response.headers.get('location'), next).toBe('/chat');
  }
});

test('the cookie is out of reach of scripts and of other sites', async () => {
  const response = await post('/api/login', { password });

  const [value, ...attributes] = (response.headers.get('set-cookie') ?? '').split('; ');
  expect(value).toMatch(/^odin_login=[\w-]{43}$/);
  expect(attributes.toSorted()).toEqual(['HttpOnly', 'Max-Age=2592000', 'Path=/', 'SameSite=Lax']);
});

test('responses refuse to be framed or embedded by another site', async () => {
  const cookie = await logIn();
  for (const response of [
    await send('/login'),
    await send('/chat', { headers: { cookie } }),
    await send(`/api/attachments/${'a'.repeat(64)}`, { headers: { cookie } }),
    await send('/api/threads'),
  ]) {
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  }
});

test('a request from another site is refused, login or not', async () => {
  const cookie = await logIn();
  for (const origin of ['https://evil.example', 'http://localhost.evil.example', 'null']) {
    const response = await post('/api/logout', {}, { cookie, origin });
    expect(response.status, origin).toBe(403);
    expect((await post('/api/login', { password }, { origin })).status, origin).toBe(403);
  }
  expect((await send('/api/threads', { headers: { cookie } })).status).toBe(200);
});

test('logging out ends the login, and clears the cookie and the browser’s cache', async () => {
  const cookie = await logIn();
  expect((await send('/api/logout', { headers: { cookie } })).status).not.toBe(204);
  expect((await send('/api/threads', { headers: { cookie } })).status).toBe(200);

  const response = await post('/api/logout', {}, { cookie });

  expect(response.status).toBe(204);
  expect(response.headers.get('set-cookie')).toMatch(/^odin_login=; .*Max-Age=0/);
  expect(response.headers.get('clear-site-data')).toBe('"cache"');
  expect((await send('/api/threads', { headers: { cookie } })).status).toBe(401);
});

test('a used login sets its cookie again, but never while logging out', async () => {
  const cookie = await logIn();
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(Date.now() + 2 * 60 * 60 * 1000);
    const used = await send('/api/threads', { headers: { cookie } });
    expect(used.headers.get('set-cookie')).toContain(`${cookie}; `);
    const again = await send('/api/threads', { headers: { cookie } });
    expect(again.headers.get('set-cookie')).toBeNull();

    vi.setSystemTime(Date.now() + 2 * 60 * 60 * 1000);
    const out = await post('/api/logout', {}, { cookie });
    expect(out.headers.getSetCookie()).toEqual([expect.stringMatching(/^odin_login=; /)]);
  } finally {
    vi.useRealTimers();
  }
});

test('a login that cannot be read is not a wrong password', async () => {
  for (const body of [{}, { password: 1 }, [], { password: 'x'.repeat(5000) }]) {
    expect((await post('/api/login', body)).status).toBe(400);
  }
});

// Last, because it uses up the tries.
test('wrong passwords are refused, and then every try', async () => {
  const cookie = await logIn();
  for (let tries = 0; tries < 10; tries += 1) {
    const wrong = await post('/api/login', { password: 'wrong' });
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get('set-cookie')).toBeNull();
  }
  const refused = await post('/api/login', { password });
  expect(refused.status).toBe(429);
  const { retryAfterSeconds } = await refused.json();
  expect(retryAfterSeconds).toBeGreaterThan(0);
  expect(refused.headers.get('retry-after')).toBe(String(retryAfterSeconds));
  expect((await send('/api/threads', { headers: { cookie } })).status).toBe(200);
});
