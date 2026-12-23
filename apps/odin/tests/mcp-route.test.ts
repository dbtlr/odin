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

/** Starts Odin with `mcp` as its file's section, or with none, and answers a function that makes its URLs. */
async function startOdin(mcp?: unknown, storeFile = 'odin.db'): Promise<(path: string) => URL> {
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
      store: { file: join(directory, storeFile) },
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
    replaces: false,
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
  const url = await startOdin({ tools: [...names, 'rename_thread', 'hindsight_recall'] });
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const key = await pairCaller(url, names);
  await client.connect(
    new StreamableHTTPClientTransport(url('/mcp'), {
      requestInit: { headers: { authorization: `Bearer ${key}` } },
    }),
  );
  expect((await listTools(url)).status).toBe(401);
  expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(names);
  expect(await client.callTool({ name: 'list_threads' })).toMatchObject({
    content: [{ type: 'text', text: '{"threads":[]}' }],
  });
  const warned = log.mock.calls.map(([line]) => String(line));
  for (const name of ['rename_thread', 'hindsight_recall']) {
    expect(warned).toContainEqual(expect.stringContaining(`names the tool ${name}, which Odin`));
  }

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
  ['no section', undefined],
  ['a section it cannot read', { tools: 'search_history' }],
  ['no tool it can serve', { tools: ['rename_thread'] }],
])('with %s, /mcp answers 404 and the rest of Odin works', async (_what, mcp) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const url = await startOdin(mcp);
  const answer = await listTools(url);
  expect(answer.status).toBe(404);
  expect((await fetch(url('/api/threads'))).status).toBe(200);
});

test('with no section, /mcp answers 404 even when the Thread store cannot open', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const url = await startOdin(undefined, 'missing/odin.db');
  expect((await listTools(url)).status).toBe(404);
});
