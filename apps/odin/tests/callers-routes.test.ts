import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Schema } from 'effect';
import { createServer } from 'vite-plus';
import type { ViteDevServer } from 'vite-plus';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { CallersView } from '../src/callers-api.ts';
import type { CallerChange } from '../src/callers-api.ts';

// Pairing over HTTP (docs/configuration.md, "Pair a Caller") and the owner's
// Callers (docs/thread-store.md, "Managing Callers"), against a whole server.

const appRoot = fileURLToPath(new URL('..', import.meta.url));
const name = 'mimir on asgard';
let app: ViteDevServer | undefined;
let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'odin-callers-routes-'));
  process.env['ODIN_CONFIG'] = join(directory, 'odin.config.json');
  process.env['ODIN_TEST_MODEL_KEY'] = 'test-key';
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
  app = undefined;
  await rm(directory, { recursive: true });
  delete process.env['ODIN_CONFIG'];
  delete process.env['ODIN_TEST_MODEL_KEY'];
});

const StartedPairing = Schema.Struct({
  code: Schema.String,
  secret: Schema.String,
  expiresAt: Schema.String,
});

/** Starts Odin and answers what a session and the owner send it. */
async function startOdin() {
  await writeFile(
    join(directory, 'odin.config.json'),
    JSON.stringify({
      agent: {
        name: 'Odin',
        instructions: 'You are Odin.',
        model: {
          provider: 'openai-compatible',
          baseURL: 'http://127.0.0.1:9/v1',
          model: 'test-model',
          apiKeyEnv: 'ODIN_TEST_MODEL_KEY',
        },
      },
      store: { file: join(directory, 'odin.db') },
    }),
  );
  app = await createServer({ root: appRoot, logLevel: 'silent', server: { port: 0 } });
  await app.listen();
  const origin = app.resolvedUrls?.local[0];
  const post = (path: string, body: unknown) =>
    fetch(new URL(path, origin), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const get = (path: string) => fetch(new URL(path, origin));
  return {
    get,
    post,
    pair: (proposed: unknown = name) => post('/mcp/pair', { name: proposed }),
    collect: (secret: string) => post('/mcp/pair/key', { secret }),
    callers: async () =>
      Schema.decodeUnknownSync(CallersView)(await (await get('/api/callers')).json()),
    change: (change: CallerChange) => post('/api/callers', change),
  };
}

const startedPairing = async (answer: Response) =>
  Schema.decodeUnknownSync(StartedPairing)(await answer.json());

test('a session pairs, the owner approves its code, and its key works until it is revoked', async () => {
  const odin = await startOdin();
  const answer = await odin.pair();
  expect(answer.status).toBe(201);
  const { code, secret } = await startedPairing(answer);

  const waiting = await odin.collect(secret);
  expect(waiting.status).toBe(202);
  expect(await waiting.json()).toEqual({ status: expect.stringContaining('Ask again') });

  const before = await odin.callers();
  expect(before.callers).toEqual([]);
  expect(before.waiting).toMatchObject([{ name, code }]);
  expect(JSON.stringify(before)).not.toContain(secret);

  const approved = await odin.change({
    action: 'approve',
    id: before.waiting[0]?.id ?? '',
    name,
    tools: ['list_threads'],
    replaces: null,
  });
  expect(approved.status).toBe(200);
  const after = Schema.decodeUnknownSync(CallersView)(await approved.json());
  expect(after.waiting).toEqual([]);
  expect(after.callers).toMatchObject([{ name, status: 'paired', tools: ['list_threads'] }]);

  const collected = await odin.collect(secret);
  expect(collected.status).toBe(200);
  expect(collected.headers.get('cache-control')).toBe('no-store');
  expect(await collected.json()).toEqual({ name, key: expect.stringMatching(/^odin_/) });
  expect((await odin.collect(secret)).status).toBe(410);

  const [caller] = after.callers;
  const changed = await odin.change({
    action: 'tools',
    name,
    revision: caller?.revision ?? 0,
    tools: ['list_threads', 'read_brief'],
  });
  expect(changed.status).toBe(200);
  const stale = await odin.change({
    action: 'tools',
    name,
    revision: caller?.revision ?? 0,
    tools: ['read_brief'],
  });
  expect(stale.status).toBe(409);
  expect(await stale.json()).toEqual({ error: expect.stringContaining('This Caller changed') });

  expect((await odin.change({ action: 'revoke', name })).status).toBe(200);
  expect((await odin.callers()).callers).toMatchObject([
    { name, status: 'revoked', tools: ['list_threads', 'read_brief'] },
  ]);
});

test('a declined session is told so, and an answered request cannot be answered again', async () => {
  const odin = await startOdin();
  const { secret } = await startedPairing(await odin.pair());
  const id = (await odin.callers()).waiting[0]?.id ?? '';
  expect((await odin.change({ action: 'decline', id })).status).toBe(200);
  const declined = await odin.collect(secret);
  expect(declined.status).toBe(403);
  expect(await declined.json()).toEqual({ error: expect.stringContaining('declined') });
  const again = await odin.change({
    action: 'approve',
    id,
    name,
    tools: ['list_threads'],
    replaces: null,
  });
  expect(again.status).toBe(409);
  expect((await odin.callers()).callers).toEqual([]);
});

test('a request Odin cannot take says why', async () => {
  const odin = await startOdin();
  for (const proposed of [undefined, 7, '', ' mimir', 'a\nb']) {
    const answer = await odin.post('/mcp/pair', { name: proposed });
    expect(answer.status).toBe(400);
    expect(await answer.json()).toEqual({ error: expect.any(String) });
  }
  for (const secret of [undefined, 7]) {
    expect((await odin.post('/mcp/pair/key', { secret })).status).toBe(400);
  }
  // Anyone can send these two, so Odin stops reading one that is too long.
  const padding = 'x'.repeat(5000);
  expect((await odin.post('/mcp/pair', { name, padding })).status).toBe(400);
  expect((await odin.post('/mcp/pair/key', { secret: 'x', padding })).status).toBe(400);
  expect((await odin.collect('never given out')).status).toBe(410);
  expect((await odin.post('/api/callers', { action: 'adopt', name })).status).toBe(400);
  for (let request = 0; request < 10; request += 1) {
    expect((await odin.pair()).status).toBe(201);
  }
  expect((await odin.pair()).status).toBe(429);
});

test('a waiting request shows in the home list’s answer, without its code', async () => {
  const odin = await startOdin();
  const list = async (tag?: string) => {
    const answer = await odin.get('/api/threads');
    return { tag: answer.headers.get('etag') ?? tag, body: await answer.text() };
  };
  const before = await list();
  const { code } = await startedPairing(await odin.pair());
  const after = await list();
  expect(JSON.parse(before.body)).toMatchObject({ pairing: [] });
  expect(JSON.parse(after.body)).toMatchObject({
    pairing: [{ id: expect.any(String), name, requestedAt: expect.any(String) }],
  });
  expect(after.tag).not.toBe(before.tag);
  expect(after.body).not.toContain(code);
});

test('with no configuration for it, the owner is offered every tool Odin serves, and Requests', async () => {
  const odin = await startOdin();
  expect(new Set((await odin.callers()).tools)).toEqual(
    new Set([
      'send_request',
      'search_history',
      'list_threads',
      'read_thread',
      'schedule_history',
      'list_schedules',
      'read_brief',
      'search_memory',
      'read_memory',
      'read_memory_profile',
    ]),
  );
});

test('the Policy page can name each paired Caller', async () => {
  const odin = await startOdin();
  await odin.pair();
  const id = (await odin.callers()).waiting[0]?.id ?? '';
  await odin.change({ action: 'approve', id, name, tools: ['list_threads'], replaces: null });
  expect(await (await odin.get('/api/policy')).json()).toMatchObject({ callers: [name] });
});
