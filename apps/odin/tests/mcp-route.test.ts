import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createServer } from 'vite-plus';
import type { ViteDevServer } from 'vite-plus';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';

// Odin's MCP server over HTTP (docs/configuration.md, "Odin's MCP server"): a
// real MCP client against a whole Odin server.

const appRoot = fileURLToPath(new URL('..', import.meta.url));
let app: ViteDevServer | undefined;
let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'odin-mcp-route-'));
  process.env['ODIN_CONFIG'] = join(directory, 'odin.config.json');
  process.env['ODIN_TEST_MODEL_KEY'] = 'test-key';
});

afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
  app = undefined;
  await rm(directory, { recursive: true });
  delete process.env['ODIN_CONFIG'];
  delete process.env['ODIN_TEST_MODEL_KEY'];
});

/** Starts Odin, with `mcp` as a section left in its file from an earlier version when given, and answers a function that makes its URLs. */
async function startOdin(mcp?: unknown): Promise<(path: string) => URL> {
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
      ...(mcp !== undefined && { mcp }),
    }),
  );
  app = await createServer({ root: appRoot, logLevel: 'silent', server: { port: 0 } });
  await app.listen();
  const origin = app.resolvedUrls?.local[0];
  return (path) => new URL(path, origin);
}

/** Pairs a Caller granted `tools` through the server's own routes, and answers its key. */
async function pairCaller(url: (path: string) => URL, tools: ReadonlyArray<string>) {
  const post = (path: string, body: unknown) =>
    fetch(url(path), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const name = 'mimir on asgard';
  const { secret } = await (await post('/mcp/pair', { name })).json();
  const { waiting } = await (await fetch(url('/api/callers'))).json();
  await post('/api/callers', {
    action: 'approve',
    id: waiting[0].id,
    name,
    tools,
    replaces: null,
  });
  const { key } = await (await post('/mcp/pair/key', { secret })).json();
  return String(key);
}

/** Asks `/mcp` for its tools with a bare request, to read the HTTP status. */
const listTools = (url: (path: string) => URL) =>
  fetch(url('/mcp'), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });

test('a client lists and calls the served tools, and a saved Policy decides the next call', async () => {
  const names = [
    'search_history',
    'list_threads',
    'read_thread',
    'list_schedules',
    'schedule_history',
    'read_brief',
    'search_memory',
    'read_memory',
    'read_memory_profile',
  ];
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const url = await startOdin();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const key = await pairCaller(url, names);
  await client.connect(
    new StreamableHTTPClientTransport(url('/mcp'), {
      requestInit: { headers: { authorization: `Bearer ${key}` } },
    }),
  );
  expect((await listTools(url)).status).toBe(401);
  const listed = (await client.listTools()).tools.map(({ name }) => name);
  expect(new Set(listed)).toEqual(new Set(names));
  expect(await client.callTool({ name: 'list_threads' })).toMatchObject({
    content: [{ type: 'text', text: '{"threads":[]}' }],
  });
  expect(log.mock.calls.flat().join('\n')).not.toContain('mcp section');

  const { revision } = await (await fetch(url('/api/policy'))).json();
  const saved = await fetch(url('/api/policy'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ revision, rules: [{ principal: 'caller', outcome: 'deny' }] }),
  });
  expect(saved.status).toBe(200);
  expect((await client.callTool({ name: 'list_threads' })).isError).toBe(true);
  await client.close();
});

test.each([
  ['a list', { tools: ['list_threads'] }],
  ['an empty list', { tools: [] }],
  ['a value it never could read', 'search_history'],
])('a section with %s warns once, and limits nobody', async (_what, mcp) => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const url = await startOdin(mcp);
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const key = await pairCaller(url, ['read_brief']);
  await client.connect(
    new StreamableHTTPClientTransport(url('/mcp'), {
      requestInit: { headers: { authorization: `Bearer ${key}` } },
    }),
  );
  expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(['read_brief']);
  await client.close();
  const warned = log.mock.calls.flat().filter((line) => String(line).includes('mcp section'));
  expect(warned).toEqual([
    'The mcp section of the configuration no longer has any effect, so remove it. You decide in Settings what each Caller may use (docs/configuration.md, “Odin’s MCP server”).',
  ]);
});

/** The owner's Callers as they are saved. */
const savedCallers = async (url: (path: string) => URL) =>
  (await fetch(url('/api/callers'))).text();

test('after an upgrade a Caller keeps its saved grants, and uses the ones the old section hid', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const before = await startOdin();
  const key = await pairCaller(before, ['list_threads', 'search_history', 'send_request']);
  const callers = await savedCallers(before);
  await app?.close();

  const url = await startOdin({ tools: ['list_threads'] });
  expect(await savedCallers(url)).toEqual(callers);
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(url('/mcp'), {
      requestInit: { headers: { authorization: `Bearer ${key}` } },
    }),
  );
  const listed = (await client.listTools()).tools.map(({ name }) => name);
  expect(new Set(listed)).toEqual(
    new Set(['list_threads', 'search_history', 'send_request', 'read_reply']),
  );
  const found = await client.callTool({ name: 'search_history', arguments: { query: 'ferry' } });
  expect(found.isError).not.toBe(true);
  await client.close();
});
