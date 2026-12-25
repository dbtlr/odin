// The MCP client behaviors Odin's Connections rely on, checked against test
// MCP servers. Odin lists a server's tools and calls them itself
// through `@tanstack/ai-mcp`, over `@modelcontextprotocol/client`. Each test's
// name says which behavior it guards, so a library release that changes one
// fails here first.
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { DEFAULT_REQUEST_TIMEOUT_MSEC } from '@modelcontextprotocol/client';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/client/validators/ajv';
import type { JsonSchemaType } from '@modelcontextprotocol/server';
import { createMCPClient } from '@tanstack/ai-mcp';
import type { MCPClient } from '@tanstack/ai-mcp';
import { stdioTransport } from '@tanstack/ai-mcp/stdio';
import { Schema } from 'effect';
import { afterEach, expect, test } from 'vite-plus/test';
import { portOf, startHttpMcpServer, stdioServerPath } from './fixtures/mcp-servers.ts';
import type { HttpMcpServer, HttpMcpTool } from './fixtures/mcp-servers.ts';

const noInput: JsonSchemaType = { type: 'object', properties: {} };
const echoInput: JsonSchemaType = {
  type: 'object',
  properties: { text: { type: 'string', description: 'What to echo.' } },
  required: ['text'],
};

const text = (value: string) => ({ type: 'text' as const, text: value });

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

async function serve(tools: ReadonlyArray<HttpMcpTool>): Promise<HttpMcpServer> {
  const server = await startHttpMcpServer({ tools });
  cleanups.push(server.close);
  return server;
}

async function connect(...args: Parameters<typeof createMCPClient>): Promise<MCPClient> {
  const client = await createMCPClient(...args);
  cleanups.push(() => client.close());
  return client;
}

const echoTool: HttpMcpTool = {
  name: 'echo',
  description: 'Echo the text back.',
  inputSchema: echoInput,
  annotations: { readOnlyHint: true },
  handler: (args) => ({ content: [text(String(args.text))] }),
};

/** A TCP port nothing listens on: bound by the OS, then released. */
async function closedPort(): Promise<number> {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = portOf(probe);
  probe.close();
  await once(probe, 'close');
  return port;
}

const decodeEnv = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);

/** The environment the stdio server was started with, as its `env` tool reports it. */
const stdioEnvOf = async (client: MCPClient): Promise<Record<string, string>> => {
  const result = await client.callTool('env', {});
  const part = result.content.find((candidate) => candidate.type === 'text');
  return decodeEnv(part?.type === 'text' ? part.text : '{}');
};

test('an http transport sends its headers option on every request to the server', async () => {
  const server = await serve([echoTool]);
  const client = await connect({
    transport: { type: 'http', url: server.url, headers: { Authorization: 'Bearer secret-token' } },
  });
  await client.tools();
  await client.callTool('echo', { text: 'hi' });

  expect(server.requests.length).toBeGreaterThanOrEqual(3);
  for (const headers of server.requests) {
    expect(headers.authorization).toBe('Bearer secret-token');
  }
});

test('client.tools() gives each tool its name, description and JSON Schema input as `name`, `description` and `inputSchema`, and the server annotations under `metadata.mcp.annotations`', async () => {
  const server = await serve([
    echoTool,
    {
      name: 'write',
      description: 'Write it.',
      inputSchema: noInput,
      handler: () => ({ content: [] }),
    },
  ]);
  const client = await connect({ transport: { type: 'http', url: server.url } });

  const tools = await client.tools();

  expect(tools.map(({ name }) => name).toSorted()).toEqual(['echo', 'write']);
  const echo = tools.find(({ name }) => name === 'echo');
  expect(echo?.description).toBe('Echo the text back.');
  expect(echo?.inputSchema).toEqual(echoInput);
  expect(echo?.metadata?.mcp).toMatchObject({
    serverToolName: 'echo',
    annotations: { readOnlyHint: true },
  });
  // A tool the server gave no annotations has none.
  const write = tools.find(({ name }) => name === 'write');
  expect(write?.metadata?.mcp.annotations).toBeUndefined();
});

test('client.callTool returns the raw MCP result: text and image parts, structuredContent, and isError without throwing', async () => {
  const server = await serve([
    {
      name: 'rich',
      description: 'Returns every kind of part.',
      inputSchema: noInput,
      handler: () => ({
        content: [text('hello'), { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }],
        structuredContent: { count: 2 },
      }),
    },
    {
      name: 'fails',
      description: 'Reports a tool error.',
      inputSchema: noInput,
      handler: () => ({ isError: true, content: [text('it broke')] }),
    },
  ]);
  const client = await connect({ transport: { type: 'http', url: server.url } });

  const rich = await client.callTool('rich', {});
  expect(rich.content).toEqual([
    { type: 'text', text: 'hello' },
    { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
  ]);
  expect(rich.structuredContent).toEqual({ count: 2 });
  expect(rich.isError).toBeUndefined();

  const failed = await client.callTool('fails', {});
  expect(failed.isError).toBe(true);
  expect(failed.content).toEqual([{ type: 'text', text: 'it broke' }]);
});

test('aborting the signal passed to callTool rejects the pending call promptly', async () => {
  let reached = false;
  const server = await serve([
    {
      name: 'slow',
      description: 'Takes a long time.',
      inputSchema: noInput,
      handler: async (_args, signal) => {
        reached = true;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 10_000);
          signal.addEventListener('abort', () => {
            clearTimeout(timer);
            resolve();
          });
        });
        return { content: [text('late')] };
      },
    },
  ]);
  const client = await connect({ transport: { type: 'http', url: server.url } });
  const abort = new AbortController();

  const pending = client.callTool('slow', {}, { signal: abort.signal });
  const settled = pending.then(
    () => 'resolved',
    () => 'rejected',
  );
  await expect.poll(() => reached).toBe(true);
  const startedAt = Date.now();
  abort.abort();

  expect(await settled).toBe('rejected');
  expect(Date.now() - startedAt).toBeLessThan(2000);
});

test('a stdio child gets only the default inherited variables plus the configured env, not the rest of the parent environment', async () => {
  process.env.ODIN_TEST_SECRET = 'parent-only';
  cleanups.push(async () => {
    delete process.env.ODIN_TEST_SECRET;
  });
  const client = await connect({
    transport: stdioTransport({ command: 'node', args: [stdioServerPath], env: { NAMED: 'x' } }),
  });

  const env = await stdioEnvOf(client);

  expect(env.NAMED).toBe('x');
  expect(env.ODIN_TEST_SECRET).toBeUndefined();
  const inherited = ['HOME', 'LOGNAME', 'PATH', 'SHELL', 'TERM', 'USER'].filter(
    (name) => process.env[name] !== undefined,
  );
  expect(Object.keys(env).toSorted()).toEqual([...inherited, 'NAMED'].toSorted());
  for (const name of inherited) {
    expect(env[name]).toBe(process.env[name]);
  }
});

test('when a stdio child exits, the onClose option runs and a later callTool rejects', async () => {
  let closed = false;
  const client = await connect({
    transport: stdioTransport({ command: 'node', args: [stdioServerPath] }),
    onClose: () => {
      closed = true;
    },
  });
  expect(closed).toBe(false);

  // The call that makes the child exit may itself resolve or reject; either way the connection ends.
  await client.callTool('exit', {}).catch(() => undefined);
  await expect.poll(() => closed, { timeout: 60_000 }).toBe(true);

  await expect(client.callTool('env', {})).rejects.toThrow();
});

test('closing a client does not run its onClose option', async () => {
  let closed = false;
  const client = await createMCPClient({
    transport: stdioTransport({ command: 'node', args: [stdioServerPath] }),
    onClose: () => {
      closed = true;
    },
  });

  await client.close();
  await sleep(200);

  expect(closed).toBe(false);
});

test('the default request timeout of a callTool is 60 seconds', () => {
  expect(DEFAULT_REQUEST_TIMEOUT_MSEC).toBe(60_000);
});

test('createMCPClient rejects when the server is unreachable', async () => {
  const port = await closedPort();
  const startedAt = Date.now();

  await expect(
    createMCPClient({ transport: { type: 'http', url: `http://127.0.0.1:${port}/mcp` } }),
  ).rejects.toThrow();

  expect(Date.now() - startedAt).toBeLessThan(5000);
});

// The input schema check of a Connection's arguments rests on these.

/** A check of `schema`, which arrives as JSON text, as a server's does, whatever it holds. */
const argumentsCheck = (schema: string) =>
  new AjvJsonSchemaValidator().getValidator(JSON.parse(schema));

/** The schema of an object with a `note` that fits `note`, and the keywords `extra`. */
const withNote = (note: Schema.JsonObject, extra: Schema.JsonObject = {}) =>
  JSON.stringify(Object.assign({ type: 'object', properties: { note } }, extra));

test('the Ajv validator reads draft 2020-12 and draft-07 as each schema declares', () => {
  const draft07 = { $schema: 'http://json-schema.org/draft-07/schema#' };
  const tuple = { type: 'array', items: [{ type: 'string' }] };
  expect(argumentsCheck(withNote(tuple, draft07))({ note: [1] }).valid).toBe(false);
  // Without a `$schema` the dialect is 2020-12, which has `prefixItems`.
  const prefixed = { type: 'array', prefixItems: [{ type: 'string' }] };
  expect(argumentsCheck(withNote(prefixed))({ note: [1] }).valid).toBe(false);
  const defined = withNote({ $ref: '#/$defs/text' }, { $defs: { text: { type: 'string' } } });
  expect(argumentsCheck(defined)({ note: 1 }).valid).toBe(false);
});

test('the Ajv validator throws on a schema it cannot check', () => {
  for (const schema of [
    withNote({ type: 'strin' }),
    withNote({ type: 'string', minLength: 'x' }),
    JSON.stringify({ type: 'object', properties: 5 }),
    withNote({ $ref: '#/$defs/missing' }),
    withNote({ $ref: 'https://example.com/elsewhere.json' }),
    withNote({ type: 'string' }, { $schema: 'https://example.com/dialect' }),
  ]) {
    expect(() => argumentsCheck(schema), schema).toThrow();
  }
});

test('the Ajv validator passes unknown keywords and formats, and leaves the input as it was', () => {
  const check = argumentsCheck(
    JSON.stringify({
      type: 'object',
      properties: {
        note: { type: 'string', format: 'odin-unknown', 'x-unknown': true },
        count: { type: 'number', default: 3 },
      },
    }),
  );
  const input = { note: 'hi' };
  expect(check(input).valid).toBe(true);
  expect(input).toEqual({ note: 'hi' });
  const text = { count: '2' };
  expect(check(text).valid).toBe(false);
  expect(text).toEqual({ count: '2' });
});

test('one Ajv validator reuses a compiled schema by `$id`, so each tool’s check has its own', () => {
  const validator = new AjvJsonSchemaValidator();
  const $id = { $id: 'https://example.com/note' };
  validator.getValidator(JSON.parse(withNote({ type: 'string' }, $id)));
  const second = validator.getValidator(JSON.parse(withNote({ type: 'number' }, $id)));
  expect(second({ note: 'a' }).valid).toBe(true);
});
