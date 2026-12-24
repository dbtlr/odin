// Starting the Agent's Connections and gathering their tools when a Run starts
// or continues (docs/configuration.md, "Starting and failing"), against real
// MCP servers over loopback HTTP and stdio, and a stand-in for timing.
import { Effect, Schema } from 'effect';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import {
  isToolOutput,
  connectMcp,
  connectionPool,
  defaultStartTimeoutMs,
  toolsBeside,
} from '../src/index.ts';
import type {
  ConnectClient,
  ConnectionConfig,
  ConnectionPool,
  ListedTool,
  OdinTool,
} from '../src/index.ts';
import { startHttpMcpServer, stdioServerPath } from './fixtures/mcp-servers.ts';
import type { HttpMcpServer } from './fixtures/mcp-servers.ts';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

async function httpServer(): Promise<HttpMcpServer> {
  const server = await startHttpMcpServer({
    tools: [
      {
        name: 'echo',
        description: 'Echo the text back.',
        inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
        annotations: { readOnlyHint: true },
        handler: (args) => ({ content: [{ type: 'text', text: String(args['text']) }] }),
      },
    ],
  });
  cleanups.push(server.close);
  return server;
}

function poolOf(
  connections: ReadonlyArray<ConnectionConfig>,
  options: {
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly connect?: ConnectClient;
    readonly startTimeoutMs?: number;
  } = {},
): ConnectionPool {
  const pool = connectionPool({
    connections,
    env: options.env ?? { PATH: process.env['PATH'] ?? '' },
    cwd: process.cwd(),
    connect: options.connect ?? connectMcp,
    startTimeoutMs: options.startTimeoutMs ?? defaultStartTimeoutMs,
  });
  cleanups.push(() => Effect.runPromise(pool.close));
  return pool;
}

const http = (
  name: string,
  url: string,
  headers: Record<string, string> = {},
): ConnectionConfig => ({
  name,
  transport: { kind: 'http', url, headers },
  tools: {},
});
const stdio = (name: string, env: ReadonlyArray<string> = []): ConnectionConfig => ({
  name,
  transport: { kind: 'stdio', command: 'node', args: [stdioServerPath], env, cwd: undefined },
  tools: { env: 'read' },
});

const gather = (pool: ConnectionPool) => Effect.runPromise(pool.tools);
const names = (tools: ReadonlyArray<OdinTool>) => tools.map(({ name }) => name);
async function call(tool: OdinTool | undefined, argumentsText = '{}'): Promise<string> {
  if (tool === undefined) {
    throw new Error('no such tool');
  }
  const prepared = await Effect.runPromise(tool.prepare(argumentsText));
  const result = await Effect.runPromise(prepared.run);
  return isToolOutput(result)
    ? result.text
    : typeof result === 'string'
      ? result
      : JSON.stringify(result);
}

test('a granted http Connection offers its tools, and a call returns the server result', async () => {
  const server = await httpServer();
  const { tools, warnings } = await gather(poolOf([http('docs', server.url)]));
  expect(warnings).toEqual([]);
  expect(names(tools)).toEqual(['docs_echo']);
  expect(tools[0]?.toolClass).toBe('consequential');
  expect(await call(tools[0], '{"text":"hello"}')).toBe('hello');
});

test('an http Connection sends each configured header from its environment variable', async () => {
  const server = await httpServer();
  const pool = poolOf([http('docs', server.url, { Authorization: 'DOCS_AUTH' })], {
    env: { DOCS_AUTH: 'Bearer token-1' },
  });
  const { tools } = await gather(pool);
  await call(tools[0], '{"text":"hi"}');
  expect(server.requests.length).toBeGreaterThan(0);
  expect(server.requests.every((headers) => headers.authorization === 'Bearer token-1')).toBe(true);
});

test('a Connection whose header variable is not set is left out, with a warning that names it', async () => {
  const server = await httpServer();
  const unset: ReadonlyArray<Readonly<Record<string, string | undefined>>> = [
    {},
    { DOCS_AUTH: '' },
  ];
  for (const env of unset) {
    const { tools, warnings } = await gather(
      poolOf([http('docs', server.url, { Authorization: 'DOCS_AUTH' })], { env }),
    );
    expect(tools).toEqual([]);
    expect(warnings).toEqual([expect.stringMatching(/docs.*DOCS_AUTH.*not set or is empty/)]);
  }
  expect(server.requests).toEqual([]);
});

test('a stdio child sees only the variables its configuration names', async () => {
  const { tools } = await gather(
    poolOf([stdio('local', ['NAMED', 'ABSENT'])], {
      env: { PATH: process.env['PATH'] ?? '', NAMED: 'x', ODIN_TEST_SECRET: 'secret' },
    }),
  );
  const env = await call(tools.find(({ name }) => name === 'local_env'));
  expect(
    Object.keys(Schema.decodeUnknownSync(Schema.fromJsonString(Schema.JsonObject))(env)),
  ).toEqual(['NAMED']);
});

test('a stdio command that is not on the server PATH is left out, with a warning', async () => {
  const { tools, warnings } = await gather(
    poolOf([
      {
        ...stdio('local'),
        transport: {
          kind: 'stdio',
          command: 'no-such-odin-server',
          args: [],
          env: [],
          cwd: undefined,
        },
      },
    ]),
  );
  expect(tools).toEqual([]);
  expect(warnings).toEqual([expect.stringMatching(/local.*no-such-odin-server/)]);
});

test('a Connection that cannot start is left out, and the others still offer their tools', async () => {
  const server = await httpServer();
  const { tools, warnings } = await gather(
    poolOf([http('down', 'http://127.0.0.1:1/mcp'), http('docs', server.url)]),
  );
  expect(names(tools)).toEqual(['docs_echo']);
  expect(warnings).toEqual([
    expect.stringMatching(/^The Connection down could not start: .*runs without it/),
  ]);
});

test('a Connection that does not answer in time is left out of that Run, and joins a later one', async () => {
  let answer: (() => void) | undefined;
  const connect: ConnectClient = () =>
    new Promise((resolve) => {
      answer = () =>
        resolve({
          tools: async () => [{ name: 'list', description: 'List.', inputSchema: undefined }],
          callTool: async () => ({ content: [] }),
          close: async () => {},
        });
    });
  const pool = poolOf([http('slow', 'http://127.0.0.1:1/mcp')], { connect, startTimeoutMs: 20 });
  const first = await gather(pool);
  expect(first.tools).toEqual([]);
  expect(first.warnings).toEqual([expect.stringMatching(/slow.*did not answer within/)]);
  answer?.();
  expect(names((await gather(pool)).tools)).toEqual(['slow_list']);
});

test('a Connection that failed to start is tried again when the next Run starts', async () => {
  let attempts = 0;
  const connect: ConnectClient = async () => {
    attempts += 1;
    if (attempts === 1) {
      throw new Error('refused');
    }
    return {
      tools: async () => [{ name: 'list', description: 'List.', inputSchema: undefined }],
      callTool: async () => ({ content: [] }),
      close: async () => {},
    };
  };
  const pool = poolOf([http('flaky', 'http://127.0.0.1:1/mcp')], { connect });
  expect((await gather(pool)).tools).toEqual([]);
  expect(names((await gather(pool)).tools)).toEqual(['flaky_list']);
  expect(attempts).toBe(2);
});

/** A start that fails as the library does, with the real reason in its cause. */
const failsUnderneath: ConnectClient = async () => {
  throw new Error('Failed to connect to MCP server', {
    cause: new Error('Version negotiation probe failed: fetch failed'),
  });
};

test('the warning for a Connection that cannot start gives the reason under the library’s', async () => {
  const { warnings } = await gather(
    poolOf([http('down', 'http://127.0.0.1:1/mcp')], { connect: failsUnderneath }),
  );
  expect(warnings).toEqual([
    expect.stringMatching(
      /^The Connection down could not start: Failed to connect to MCP server: Version negotiation probe failed: fetch failed\. The Agent runs/,
    ),
  ]);
});

/** A start that fails as the library does when fetch rejects a header value, echoing it. */
const echoesHeader: ConnectClient = async () => {
  throw new Error('Failed to connect to MCP server', {
    cause: new Error('Headers.append: "Bearer SECRET-abc\nSECRET-def" is an invalid header value.'),
  });
};

test('a start warning never repeats a header value, even one the library echoes', async () => {
  const { warnings } = await gather(
    poolOf([http('docs', 'http://127.0.0.1:1/mcp', { Authorization: 'DOCS_AUTH' })], {
      env: { DOCS_AUTH: 'Bearer SECRET-abc\nSECRET-def' },
      connect: echoesHeader,
    }),
  );
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).not.toMatch(/SECRET/);
  expect(warnings[0]).toMatch(/\[the value of DOCS_AUTH\]/);
});

test('each gathering lists a Connection’s tools again, so a changed list reaches the next Run', async () => {
  let listing: ReadonlyArray<string> = ['old'];
  let attempts = 0;
  const connect: ConnectClient = async () => {
    attempts += 1;
    return {
      tools: async () =>
        listing.map((name) => ({ name, description: name, inputSchema: undefined })),
      callTool: async () => ({ content: [] }),
      close: async () => {},
    };
  };
  const pool = poolOf([http('docs', 'http://127.0.0.1:1/mcp')], { connect });
  expect(names((await gather(pool)).tools)).toEqual(['docs_old']);
  listing = ['new'];
  expect(names((await gather(pool)).tools)).toEqual(['docs_new']);
  expect(attempts).toBe(1);
});

test('a Connection that cannot list its tools is left out, closed, and started again by the next Run', async () => {
  let attempts = 0;
  let closed = 0;
  let listings = 0;
  const connect: ConnectClient = async () => {
    attempts += 1;
    return {
      tools: async () => {
        listings += 1;
        if (listings === 2) {
          throw new Error('the server went away');
        }
        return [{ name: 'list', description: 'List.', inputSchema: undefined }];
      },
      callTool: async () => ({ content: [] }),
      close: async () => {
        closed += 1;
      },
    };
  };
  const pool = poolOf([http('docs', 'http://127.0.0.1:1/mcp')], { connect });
  expect(names((await gather(pool)).tools)).toEqual(['docs_list']);
  const failed = await gather(pool);
  expect(failed.tools).toEqual([]);
  expect(failed.warnings).toEqual([
    expect.stringMatching(/docs could not start: the server went away\./),
  ]);
  expect(closed).toBe(1);
  expect(names((await gather(pool)).tools)).toEqual(['docs_list']);
  expect(attempts).toBe(2);
});

test('a Connection stays open across Runs', async () => {
  let attempts = 0;
  const connect: ConnectClient = async () => {
    attempts += 1;
    return {
      tools: async () => [{ name: 'list', description: 'List.', inputSchema: undefined }],
      callTool: async () => ({ content: [] }),
      close: async () => {},
    };
  };
  const pool = poolOf([http('steady', 'http://127.0.0.1:1/mcp')], { connect });
  await gather(pool);
  await gather(pool);
  expect(attempts).toBe(1);
});

test('a stdio Connection whose child exits is started again by the next Run', async () => {
  const pool = poolOf([stdio('local')]);
  const first = await gather(pool);
  await call(first.tools.find(({ name }) => name === 'local_exit'));
  await expect(call(first.tools.find(({ name }) => name === 'local_env'))).rejects.toThrow(
    /The Connection local could not run env/,
  );
  const second = await gather(pool);
  expect(second.warnings).toEqual([]);
  expect(typeof (await call(second.tools.find(({ name }) => name === 'local_env')))).toBe('string');
});

const own = (name: string): OdinTool => ({
  name,
  description: name,
  toolClass: 'read',
  inputSchema: { type: 'object' },
  prepare: () => Effect.die('unused'),
  check: () => Effect.succeed(null),
});

test('a Connection tool whose full name another tool has, or a model cannot call, is left out with a warning', () => {
  const fromConnections = [
    { ...own('rename_thread'), connection: 'rename' },
    { ...own(`docs_${'x'.repeat(70)}`), connection: 'docs' },
    { ...own('docs_ok'), connection: 'docs' },
    { ...own('docs_ok'), connection: 'docs' },
  ];
  const { tools, warnings } = toolsBeside([own('rename_thread')], fromConnections);
  expect(names(tools)).toEqual(['rename_thread', 'docs_ok']);
  expect(warnings).toEqual([
    expect.stringMatching(/rename_thread.*another tool/),
    expect.stringMatching(/docs_x+.*1 to 64/),
    expect.stringMatching(/docs_ok.*another tool/),
  ]);
});

/** A server listing the tool `send` with `inputSchema`, as each gathering finds it. */
const listingSend =
  (inputSchema: () => ListedTool['inputSchema']): ConnectClient =>
  async () => ({
    tools: async () => [{ name: 'send', description: 'Send.', inputSchema: inputSchema() }],
    callTool: async () => ({ content: [] }),
    close: async () => {},
  });

test('an uncheckable schema warns once for each Connection and tool, however many Runs call it', async () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  cleanups.push(async () => spy.mockRestore());
  const malformed: ListedTool['inputSchema'] = JSON.parse('{"type":"object","required":"note"}');
  const connect = listingSend(() => malformed);
  const pool = poolOf(
    ['docs', 'mail'].map((name) => http(name, 'http://127.0.0.1:1/mcp')),
    { connect },
  );
  for (let run = 0; run < 3; run += 1) {
    const { tools, warnings } = await gather(pool);
    expect(warnings).toEqual([]);
    for (const tool of tools) {
      await call(tool);
    }
  }
  expect(spy.mock.calls.map(([line]) => String(line))).toEqual([
    expect.stringMatching(/tool send of the Connection docs/),
    expect.stringMatching(/tool send of the Connection mail/),
  ]);
});

test('a tool listed with a new schema is checked against the new one', async () => {
  let required = 'note';
  const connect = listingSend(() => ({ type: 'object', required: [required] }));
  const pool = poolOf([http('docs', 'http://127.0.0.1:1/mcp')], { connect });
  const first = await gather(pool);
  await call(first.tools[0], '{"note":"hi"}');
  required = 'title';
  const second = await gather(pool);
  await expect(call(second.tools[0], '{"note":"hi"}')).rejects.toThrow(/required property 'title'/);
});

test('a draft-07 schema a server lists is checked as it was listed', async () => {
  const server = await startHttpMcpServer({
    tools: [
      {
        name: 'pair',
        description: 'Takes a pair.',
        inputSchema: JSON.parse(
          '{"$schema":"http://json-schema.org/draft-07/schema#","type":"object","properties":{"pair":{"type":"array","items":[{"type":"string"}]}}}',
        ),
        handler: () => ({ content: [] }),
      },
    ],
  });
  cleanups.push(server.close);
  const { tools } = await gather(poolOf([http('docs', server.url)]));
  // The test server checks too, so the message says whose check refused the call.
  await expect(call(tools[0], '{"pair":[1]}')).rejects.toThrow(
    /do not fit its input schema: data\/pair\/0 must be string/,
  );
});
