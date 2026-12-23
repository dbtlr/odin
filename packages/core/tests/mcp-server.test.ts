import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Context, Effect } from 'effect';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { mcpHandler, servedTools } from '../src/mcp-server.ts';
import { policyInForce, readPolicy } from '../src/policy.ts';
import { StoreError, ThreadStore } from '../src/thread-store/store.ts';
import { historyTools } from '../src/history-tools/index.ts';
import { filingTools } from '../src/filing-tools/index.ts';
import { readAttachmentTool } from '../src/attachment-tool.ts';
import { connectionTool } from '../src/connections/tools.ts';
import { agent, tempStoreRunner } from './fixtures.ts';
import { record, turn } from './fixtures/history.ts';
import { scheduleTools } from '../src/schedules/tools.ts';
import { recordPolicy } from './fixtures/test-tools.ts';

// Odin's MCP server (docs/configuration.md, "Odin's MCP server"), called by a
// real MCP client whose requests go straight to the handler.

const withStore = tempStoreRunner();
let logged: Array<string>;

beforeEach(() => {
  logged = [];
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
    logged.push(String(line));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** Every tool the server could name, those it must not serve included. */
const serverTools = (store: typeof ThreadStore.Service) => [
  ...historyTools({ store, agentName: agent.name }),
  ...filingTools({ store, agentName: agent.name, threadId: '', runId: '' }),
  readAttachmentTool({ store, threadId: '' }),
  ...scheduleTools({
    store,
    agentName: agent.name,
    displayName: agent.name,
    threadId: '',
    catalog: Effect.succeed([]),
  }),
  connectionTool({
    connection: 'lab',
    listed: { name: 'disk_usage', description: 'Disk usage.', inputSchema: undefined },
    tools: { disk_usage: 'read' },
    call: () => Promise.resolve({ content: [{ type: 'text', text: '91%' }] }),
  }),
  // Its full name is one Odin serves for its own Hindsight provider.
  connectionTool({
    connection: 'hindsight',
    listed: { name: 'recall', description: 'Recall.', inputSchema: undefined },
    tools: { recall: 'read' },
    call: () => Promise.resolve({ content: [{ type: 'text', text: 'A memory' }] }),
  }),
];

/** Runs `use` with a client of a server that serves `names` over a store with one Thread. */
function withClient(
  names: ReadonlyArray<string>,
  rules: ReadonlyArray<Record<string, string | Record<string, string>>>,
  use: (
    client: Client,
    setRules: (rules: ReadonlyArray<Record<string, string>>) => Promise<void>,
  ) => Promise<void>,
) {
  return withStore(
    Effect.gen(function* () {
      const context = yield* Effect.context<ThreadStore>();
      const store = Context.get(context, ThreadStore);
      yield* record(
        turn({ thread: 'boat', n: 1, said: 'Where is the red boat?', replied: 'In the shed.' }),
      );
      yield* recordPolicy(policyInForce(readPolicy({ rules: [...rules] })));
      const { tools } = servedTools({ mcp: { tools: [...names] } }, serverTools(store));
      const handle = mcpHandler({ tools, store, version: '1.2.3' });
      const client = new Client({ name: 'test-client', version: '0.0.0' });
      yield* Effect.promise(async () => {
        await client.connect(
          new StreamableHTTPClientTransport(new URL('http://odin.test/mcp'), {
            fetch: (url, init) => handle(new Request(url, init)),
          }),
        );
        await use(client, (next) =>
          Effect.runPromise(
            Effect.provideContext(
              recordPolicy(policyInForce(readPolicy({ rules: [...next] }))),
              context,
            ).pipe(Effect.asVoid, Effect.orDie),
          ),
        );
        await client.close();
      });
    }),
  );
}

const search = (client: Client) =>
  client.callTool({ name: 'search_history', arguments: { query: 'red boat' } });

test('a client lists the named tools as the Agent sees them, and calls one', async () => {
  await withClient(['search_history'], [], async (client) => {
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name)).toEqual(['search_history']);
    expect(tools[0]?.description).toContain('Search what was said in all your Threads');
    expect(tools[0]?.inputSchema).toMatchObject({
      type: 'object',
      properties: { query: { type: 'string', description: 'The words to look for.' } },
      required: ['query'],
    });
    expect(client.getInstructions()).toContain('“you” and “your” mean that Agent');
    const result = await search(client);
    expect(result.isError).not.toBe(true);
    expect(JSON.stringify(result.content)).toContain('Where is the red boat?');
  });
});

const cannotServe = (name: string) =>
  `The mcp section names the tool ${name}, which Odin cannot serve to MCP clients, so it is left out. docs/configuration.md lists the tools it can serve.`;

test('a write, a Connection’s tool, a tool bound to a Thread and an unknown name are left out with a warning', async () => {
  const names = [
    'rename_thread',
    'lab_disk_usage',
    'hindsight_recall',
    'read_attachment',
    'serch_history',
  ];
  const { tools, warnings } = await withStore(
    Effect.map(ThreadStore, (store) =>
      servedTools(
        { mcp: { tools: [...names, 'list_threads', 'list_threads'] } },
        serverTools(store),
      ),
    ),
  );
  expect(tools.map(({ name }) => name)).toEqual(['list_threads']);
  expect(warnings).toEqual(names.map(cannotServe));
});

test.each([
  ['a list', ['search_history']],
  ['no tools field', {}],
  ['a tool that is not a name', { tools: [7] }],
  ['another field', { tools: ['search_history'], key: 'ODIN_MCP_KEY' }],
])('a section that is or has %s serves nothing and warns', async (_what, mcp) => {
  const { tools, warnings } = await withStore(
    Effect.map(ThreadStore, (store) => servedTools({ mcp }, serverTools(store))),
  );
  expect(tools).toEqual([]);
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toMatch(
    /^The mcp section cannot be read, so Odin serves no tools to MCP clients until it is fixed:\n/,
  );
});

test('with no section nothing is served and nothing warns', async () => {
  const served = await withStore(
    Effect.map(ThreadStore, (store) => servedTools({}, serverTools(store))),
  );
  expect(served).toEqual({ tools: [], warnings: [] });
});

test('a client cannot call a tool that is not served', async () => {
  await withClient(['list_threads', 'rename_thread'], [], async (client) => {
    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(['list_threads']);
    for (const name of ['search_history', 'rename_thread']) {
      await expect(client.callTool({ name, arguments: { query: 'red boat' } })).rejects.toThrow(
        name,
      );
    }
  });
});

test('a tool that takes no arguments is listed with an object input, and runs', async () => {
  await withClient(['list_schedules'], [], async (client) => {
    const { tools } = await client.listTools();
    expect(tools[0]?.inputSchema).toEqual({ type: 'object', properties: {} });
    const result = await client.callTool({ name: 'list_schedules' });
    expect(result).toMatchObject({
      content: [{ type: 'text', text: '{"schedules":[],"tools":[]}' }],
    });
  });
});

// ---- The Policy

test('a rule that denies Callers takes effect on the next call, and the tool stays listed', async () => {
  await withClient(['search_history'], [], async (client, setRules) => {
    expect((await search(client)).isError).not.toBe(true);
    await setRules([{ principal: 'caller', outcome: 'deny' }]);
    expect(await search(client)).toMatchObject({
      isError: true,
      content: [
        {
          type: 'text',
          text: 'Odin did not run search_history: its Policy answers deny, and a call from an MCP client runs only on allow.',
        },
      ],
    });
    expect((await client.listTools()).tools).toHaveLength(1);
  });
});

test.each(['review', 'ask', 'deny'])(
  'a call the Policy answers %s does not run',
  async (outcome) => {
    await withClient(['search_history'], [{ tool: 'search_history', outcome }], async (client) => {
      const result = await search(client);
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain(`its Policy answers ${outcome}`);
      expect(JSON.stringify(result.content)).not.toContain('Where is the red boat?');
    });
  },
);

test('a rule that names one Caller never matches a client', async () => {
  const rules = [
    { principal: 'caller', outcome: 'deny' },
    { principal: { caller: 'ci' }, outcome: 'allow' },
  ];
  await withClient(['search_history'], rules, async (client) => {
    expect((await search(client)).isError).toBe(true);
  });
});

test('the log names the tool, the outcome and the rule of each call, and never its arguments', async () => {
  await withClient(['search_history'], [], async (client, setRules) => {
    await search(client);
    await setRules([{ principal: 'caller', outcome: 'ask' }]);
    await search(client);
  });
  expect(logged).toEqual([
    'An MCP client called search_history: allow, by the default row any-read.',
    'An MCP client called search_history: ask, by the Policy’s rule 1.',
  ]);
});

// ---- Failures

test('arguments that do not fit and a tool’s own refusal come back as error results', async () => {
  await withClient(['search_history', 'read_thread'], [], async (client) => {
    const unfit = await client.callTool({ name: 'search_history', arguments: {} });
    expect(unfit.isError).toBe(true);
    expect(JSON.stringify(unfit.content)).toContain(
      'The arguments do not fit the input of search_history',
    );
    expect(
      await client.callTool({ name: 'read_thread', arguments: { threadId: 'gone' } }),
    ).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: 'No Thread has the id “gone”. List Threads shows the ids.' }],
    });
  });
});

test('a store that cannot be read runs nothing, and only the server’s log says why', async () => {
  await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const handle = mcpHandler({
        tools: servedTools({ mcp: { tools: ['list_threads'] } }, serverTools(store)).tools,
        store: {
          policyTable: Effect.fail(new StoreError({ message: 'disk I/O error at odin.db' })),
        },
        version: '1.2.3',
      });
      const client = new Client({ name: 'test-client', version: '0.0.0' });
      yield* Effect.promise(async () => {
        await client.connect(
          new StreamableHTTPClientTransport(new URL('http://odin.test/mcp'), {
            fetch: (url, init) => handle(new Request(url, init)),
          }),
        );
        expect(await client.callTool({ name: 'list_threads' })).toMatchObject({
          isError: true,
          content: [
            {
              type: 'text',
              text: 'Odin could not run list_threads. The Odin server’s log says what went wrong.',
            },
          ],
        });
        await client.close();
      });
    }),
  );
  expect(logged).toEqual(['Odin could not answer an MCP client’s call to list_threads:']);
});
