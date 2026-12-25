import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Context, Effect } from 'effect';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import type { CallerCommand } from '../src/callers/decide.ts';
import { hashOf } from '../src/callers/pairing.ts';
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
// real MCP client whose requests go straight to the handler with the key of a
// paired Caller.

const name = 'mimir on asgard';
const key = 'odin_test-key';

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

const execute = (command: CallerCommand) =>
  Effect.flatMap(ThreadStore, (store) => store.execute(command));

/** What a test can do to the server while its client is connected. */
interface Server {
  readonly setRules: (
    rules: ReadonlyArray<Record<string, string | Record<string, string>>>,
  ) => Promise<void>;
  readonly execute: (command: CallerCommand) => Promise<void>;
  readonly store: typeof ThreadStore.Service;
  /** Answers a bare request with `authorization` as its header. */
  readonly list: (authorization?: string) => Promise<Response>;
}

/**
 * Runs `use` with a client of a server that serves `names` over a store with
 * one Thread. Its Caller is granted `granted`, every served tool by default.
 */
function withClient(
  names: ReadonlyArray<string>,
  rules: ReadonlyArray<Record<string, string | Record<string, string>>>,
  use: (client: Client, server: Server) => Promise<void>,
  {
    granted,
    storeFor = (store) => store,
  }: {
    readonly granted?: ReadonlyArray<string>;
    /** The store the server answers from, where a test makes it fail. */
    readonly storeFor?: (store: typeof ThreadStore.Service) => typeof ThreadStore.Service;
  } = {},
) {
  return withStore(
    Effect.gen(function* () {
      const context = yield* Effect.context<ThreadStore>();
      const store = Context.get(context, ThreadStore);
      const run = <A, E>(effect: Effect.Effect<A, E, ThreadStore>) =>
        Effect.runPromise(Effect.asVoid(Effect.provideContext(effect, context)));
      yield* record(
        turn({ thread: 'boat', n: 1, said: 'Where is the red boat?', replied: 'In the shed.' }),
      );
      yield* recordPolicy(policyInForce(readPolicy({ rules: [...rules] })));
      const { tools } = servedTools({ mcp: { tools: [...names] } }, serverTools(store));
      const served = tools.map((tool) => tool.name);
      yield* execute({
        _tag: 'PairCaller',
        name,
        keyHash: hashOf(key),
        tools: granted ?? served,
        replaces: null,
        served,
      });
      const handle = mcpHandler({ tools, store: storeFor(store), version: '1.2.3' });
      const client = new Client({ name: 'test-client', version: '0.0.0' });
      const url = 'http://odin.test/mcp';
      yield* Effect.promise(async () => {
        await client.connect(
          new StreamableHTTPClientTransport(new URL(url), {
            fetch: (input, init) => Effect.runPromise(handle(new Request(input, init))),
            requestInit: { headers: { authorization: `Bearer ${key}` } },
          }),
        );
        await use(client, {
          store,
          setRules: (next) => run(recordPolicy(policyInForce(readPolicy({ rules: [...next] })))),
          execute: (command) => run(execute(command)),
          list: (authorization) =>
            Effect.runPromise(
              handle(
                new Request(url, {
                  method: 'POST',
                  headers: {
                    'content-type': 'application/json',
                    accept: 'application/json, text/event-stream',
                    ...(authorization !== undefined && { authorization }),
                  },
                  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
                }),
              ),
            ),
        });
        await client.close();
      });
    }),
  );
}

/** The Caller's direct calls as the store holds them, newest first. */
const callsOf = ({ store }: Server) => Effect.runPromise(store.directCalls(name));

const search = (client: Client) =>
  client.callTool({ name: 'search_history', arguments: { query: 'red boat' } });

test('a client lists the named tools as the Agent sees them, and calls one', async () => {
  await withClient(['search_history'], [], async (client) => {
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name)).toEqual(['search_history']);
    expect(tools[0]?.description).toContain('Search what was said in all your Threads');
    expect(tools[0]?.inputSchema).toMatchObject({
      type: 'object',
      properties: { query: { type: 'string', description: 'The words to look for, at most 200.' } },
      required: ['query'],
    });
    expect(client.getInstructions()).toContain('“you” and “your” mean that Agent');
    const result = await search(client);
    expect(result.isError).not.toBe(true);
    expect(JSON.stringify(result.content)).toContain('Where is the red boat?');
  });
});

test('a Caller whose query is too long is told the limit', async () => {
  await withClient(['search_history'], [], async (client) => {
    const query = Array.from({ length: 201 }, () => 'boat').join(' ');
    expect(await client.callTool({ name: 'search_history', arguments: { query } })).toMatchObject({
      isError: true,
      content: [{ text: expect.stringContaining('takes at most 200') }],
    });
  });
});

const cannotServe = (name: string) =>
  `The mcp section names the tool ${name}, which Odin cannot serve to Callers, so it is left out. docs/configuration.md lists the tools it can serve.`;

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
    /^The mcp section cannot be read, so Odin serves no tools to Callers until it is fixed:\n/,
  );
});

test('with no section nothing is served and nothing warns', async () => {
  const served = await withStore(
    Effect.map(ThreadStore, (store) => servedTools({}, serverTools(store))),
  );
  expect(served).toEqual({ tools: [], requests: false, warnings: [] });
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
  await withClient(['search_history'], [], async (client, { setRules }) => {
    expect((await search(client)).isError).not.toBe(true);
    await setRules([{ principal: 'caller', outcome: 'deny' }]);
    expect(await search(client)).toMatchObject({
      isError: true,
      content: [
        {
          type: 'text',
          text: 'Odin did not run search_history: its Policy answers deny, and a direct call runs only on allow.',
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

const refused = (text: string) => ({ isError: true, content: [{ type: 'text', text }] });

test('while a rule cannot be read a read is refused with the cause, not the rule, until the rule is removed', async () => {
  const broken = { toolClass: 'destructive', outcome: 'deny' };
  await withClient(['search_history'], [broken], async (client, server) => {
    expect(await search(client)).toEqual(
      refused(
        'Odin did not run search_history: a rule in its Policy cannot be read, so the Policy answers ask, and a direct call runs only on allow. The owner must fix or remove that rule.',
      ),
    );
    expect(await callsOf(server)).toMatchObject([
      { decision: 'ask', raisedForUnreadableRule: true, outcome: null },
    ]);
    expect((await client.listTools()).tools).toHaveLength(1);

    // A readable rule that refuses the call is still the cause given.
    await server.setRules([broken, { principal: 'caller', outcome: 'deny' }]);
    expect(await search(client)).toEqual(
      refused(
        'Odin did not run search_history: its Policy answers deny, and a direct call runs only on allow.',
      ),
    );

    await server.setRules([]);
    expect((await search(client)).isError).not.toBe(true);
  });
});

test('a rule that names the Caller decides its calls, and one that names another does not', async () => {
  const denied = { principal: 'caller', outcome: 'deny' };
  const rules = [denied, { principal: { caller: 'ci' }, outcome: 'allow' }];
  await withClient(['search_history'], rules, async (client, { setRules }) => {
    expect((await search(client)).isError).toBe(true);
    await setRules([denied, { principal: { caller: name }, outcome: 'allow' }]);
    expect((await search(client)).isError).not.toBe(true);
  });
});

test('the log names the Caller, the tool, the outcome and the rule of each call, and never its arguments', async () => {
  await withClient(['search_history'], [], async (client, { setRules }) => {
    await search(client);
    await setRules([{ principal: 'caller', outcome: 'ask' }]);
    await search(client);
    await setRules([{ toolClass: 'destructive', outcome: 'deny' }]);
    await search(client);
  });
  expect(logged).toEqual([
    'mimir on asgard called search_history: allow, by the default row any-read.',
    'mimir on asgard called search_history: ask, by the Policy’s rule 1.',
    'mimir on asgard called search_history: ask, by the default row any-read, raised because a rule in the Policy cannot be read.',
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

test.each(['DecideDirectCall', 'EndDirectCall'])(
  'a store that cannot record %s answers an error, and only the log says why',
  async (failing) => {
    await withClient(
      ['search_history'],
      [],
      async (client) => {
        expect(await search(client)).toEqual({
          isError: true,
          content: [
            {
              type: 'text',
              text: 'Odin could not run search_history. The Odin server’s log says what went wrong.',
            },
          ],
        });
      },
      {
        storeFor: (store) =>
          ThreadStore.of({
            ...store,
            execute: (command) =>
              command._tag === failing
                ? Effect.fail(new StoreError({ message: 'disk I/O error at odin.db' }))
                : store.execute(command),
          }),
      },
    );
    expect(logged.at(-1)).toBe('Odin could not answer mimir on asgard’s call to search_history:');
  },
);

// ---- The key and the grants

test('a request without the key of a paired Caller gets 401, listing tools included', async () => {
  await withClient(['search_history'], [], async (_client, server) => {
    expect((await server.list(`Bearer ${key}`)).status).toBe(200);
    for (const authorization of [
      undefined,
      'Bearer odin_other',
      `Basic ${key}`,
      key,
      `Bearer ${hashOf(key)}`,
    ]) {
      const answer = await server.list(authorization);
      expect(answer.status).toBe(401);
      expect(answer.headers.get('www-authenticate')).toBe('Bearer');
    }
    await server.execute({ _tag: 'RevokeCallerKey', name });
    expect((await server.list(`Bearer ${key}`)).status).toBe(401);
  });
});

test('a Caller lists and calls only the served tools it was granted, from the next request', async () => {
  const served = ['search_history', 'list_threads'];
  await withClient(
    served,
    [],
    async (client, server) => {
      const names = async () => (await client.listTools()).tools.map((tool) => tool.name);
      expect(await names()).toEqual(['list_threads']);
      await expect(search(client)).rejects.toThrow('search_history');
      expect(await callsOf(server)).toEqual([]);
      const [caller] = await Effect.runPromise(server.store.callers);
      await server.execute({
        _tag: 'SetCallerTools',
        name,
        revision: caller?.revision ?? 0,
        tools: ['search_history'],
        served,
      });
      expect(await names()).toEqual(['search_history']);
      expect((await search(client)).isError).not.toBe(true);
    },
    { granted: ['list_threads'] },
  );
});

test.each([
  ['a revoked key', { _tag: 'RevokeCallerKey', name } as const],
  [
    'a tool taken away',
    {
      _tag: 'SetCallerTools',
      name,
      revision: 1,
      tools: ['list_threads'],
      served: ['search_history', 'list_threads'],
    } as const,
  ],
])('%s that lands while a call is being decided stops it', async (_what, change) => {
  await withClient(
    ['search_history', 'list_threads'],
    [],
    async (client, server) => {
      const result = await search(client);
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).not.toContain('Where is the red boat?');
      expect(await callsOf(server)).toEqual([]);
    },
    {
      // The change commits after the request passed its checks.
      storeFor: (store) =>
        ThreadStore.of({
          ...store,
          policyTable: Effect.tap(store.policyTable, () => Effect.orDie(store.execute(change))),
        }),
    },
  );
});

// ---- The record

test('each decided call is recorded with its arguments, its decision and what the Caller was sent', async () => {
  await withClient(['search_history', 'read_thread'], [], async (client, server) => {
    const found = await search(client);
    await client.callTool({ name: 'read_thread', arguments: { threadId: 'gone' } });
    await server.setRules([{ principal: { caller: name }, outcome: 'ask' }]);
    await search(client);
    const [asked, failed, returned] = await callsOf(server);
    expect(returned).toMatchObject({
      tool: 'search_history',
      arguments: '{"query":"red boat"}',
      decision: 'allow',
      rule: { source: 'default', row: 'any-read' },
      outcome: 'returned',
    });
    expect(found.content).toEqual([{ type: 'text', text: returned?.content }]);
    expect(failed).toMatchObject({
      tool: 'read_thread',
      outcome: 'failed',
      content: 'No Thread has the id “gone”. List Threads shows the ids.',
    });
    expect(asked).toMatchObject({
      decision: 'ask',
      rule: { source: 'file', rule: 1 },
      outcome: null,
      content: null,
    });
    expect(asked?.tableId).not.toBe(returned?.tableId);
  });
});

test('a Policy saved while a call is being decided decides it', async () => {
  let saved = false;
  await withClient(
    ['search_history'],
    [],
    async (client, server) => {
      expect((await search(client)).isError).toBe(true);
      expect(await callsOf(server)).toMatchObject([{ decision: 'deny' }]);
    },
    {
      storeFor: (store) =>
        ThreadStore.of({
          ...store,
          policyTable: Effect.tap(store.policyTable, () => {
            if (saved) {
              return Effect.void;
            }
            saved = true;
            return recordPolicy(policyInForce(readPolicy({ rules: [{ outcome: 'deny' }] }))).pipe(
              Effect.provideService(ThreadStore, store),
              Effect.orDie,
            );
          }),
        }),
    },
  );
});
