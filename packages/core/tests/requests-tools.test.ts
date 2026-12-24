import { setTimeout as sleep } from 'node:timers/promises';
import { inspect } from 'node:util';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Context, Effect, Schema } from 'effect';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { hashOf } from '../src/callers/pairing.ts';
import { mcpHandler, servedTools } from '../src/mcp-server.ts';
import { requestTools } from '../src/requests/tools.ts';
import type { RequestDesk } from '../src/requests/tools.ts';
import type { Command } from '../src/thread-store/decider.ts';
import { StoreError, ThreadStore } from '../src/thread-store/store.ts';
import { agent, inForce, tempStoreRunner } from './fixtures.ts';

// The two tools a Caller sends Requests and reads their replies with
// (docs/configuration.md, "Requests"), called by a real MCP client.

const withStore = tempStoreRunner();
const name = 'norn on asgard';
const key = 'odin_test-key';

let logged: Array<string>;
beforeEach(() => {
  logged = [];
  vi.spyOn(console, 'error').mockImplementation((...line: ReadonlyArray<unknown>) => {
    logged.push(line.map((part) => inspect(part)).join(' '));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

const Answer = Schema.fromJsonString(
  Schema.Struct({
    request: Schema.optionalKey(Schema.String),
    state: Schema.optionalKey(Schema.String),
    reply: Schema.optionalKey(Schema.String),
    note: Schema.optionalKey(Schema.String),
    requests: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  }),
);
const answerOf = Schema.decodeUnknownSync(Answer);

interface Desk {
  readonly client: Client;
  /** Calls a tool and answers its text, with whether it is an error. */
  readonly call: (
    tool: string,
    args?: Readonly<Record<string, string | number>>,
  ) => Promise<{ readonly isError: boolean; readonly text: string }>;
  readonly execute: (command: Command) => Promise<void>;
}

/** Runs `use` with a client of a Caller granted `granted`. Request n has the id `qn` and the Run `r-qn`. */
function atDesk(
  use: (desk: Desk) => Promise<void>,
  {
    granted = ['send_request'],
    send,
  }: { readonly granted?: ReadonlyArray<string>; readonly send?: RequestDesk['send'] } = {},
) {
  return withStore(
    Effect.gen(function* () {
      const context = yield* Effect.context<ThreadStore>();
      const store = Context.get(context, ThreadStore);
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.execute({
        _tag: 'PairCaller',
        name,
        keyHash: hashOf(key),
        tools: granted,
        replaces: null,
        served: ['send_request', 'list_threads'],
      });
      let sent = 0;
      const record: RequestDesk['send'] = (request) => {
        sent += 1;
        const id = `q${sent}`;
        return Effect.as(
          store.execute({
            _tag: 'SendRequest',
            requestId: id,
            agentName: agent.name,
            threadId: `t-${id}`,
            inputId: `i-${id}`,
            runId: `r-${id}`,
            inForce,
            ...request,
          }),
          id,
        );
      };
      const handle = mcpHandler({
        tools: [],
        requests: { send: send ?? record },
        store,
        version: '1.2.3',
      });
      const client = new Client({ name: 'test-client', version: '0.0.0' });
      yield* Effect.promise(async () => {
        await client.connect(
          new StreamableHTTPClientTransport(new URL('http://odin.test/mcp'), {
            fetch: (input, init) => Effect.runPromise(handle(new Request(input, init))),
            requestInit: { headers: { authorization: `Bearer ${key}` } },
          }),
        );
        await use({
          client,
          call: async (tool, args = {}) => {
            const { content, isError } = await client.callTool({ name: tool, arguments: args });
            const [first] = content;
            return { isError: isError === true, text: first?.type === 'text' ? first.text : '' };
          },
          execute: (command) => Effect.runPromise(Effect.asVoid(store.execute(command))),
        });
        await client.close();
      });
    }),
  );
}

const reply = (runId: string, text: string): Command => ({
  _tag: 'RecordAssistantMessage',
  runId,
  step: 1,
  modelCallId: null,
  messageId: `m-${runId}`,
  text,
});

test('the file’s send_request is served as both tools', async () => {
  expect(servedTools({ mcp: { tools: ['send_request'] } }, [])).toEqual({
    tools: [],
    requests: true,
    warnings: [],
  });
  const unnamed = servedTools({ mcp: { tools: ['read_reply'] } }, []);
  expect(unnamed.requests).toBe(false);
  expect(unnamed.warnings).toEqual([expect.stringContaining('read_reply')]);

  await atDesk(async ({ client }) => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(['send_request', 'read_reply']);
  });
});

test('a Caller without the grant is neither shown the tools nor able to call them', async () => {
  await atDesk(
    async ({ client, call }) => {
      expect((await client.listTools()).tools).toEqual([]);
      await expect(call('send_request', { text: 'Hello' })).rejects.toThrow();
    },
    { granted: ['list_threads'] },
  );
});

test('a Request is sent, read while it works, and read again with its reply', async () => {
  await atDesk(async ({ call, execute }) => {
    const sent = answerOf((await call('send_request', { text: 'What is a norn?' })).text);
    expect(sent).toMatchObject({ request: 'q1', state: 'working' });
    const early = answerOf((await call('read_reply', { request: 'q1', waitSeconds: 0 })).text);
    expect(early).toMatchObject({ request: 'q1', state: 'working' });
    expect(early.reply).toBeUndefined();
    await execute(reply('r-q1', 'A weaver of fate.'));
    await execute({ _tag: 'CompleteRun', runId: 'r-q1' });
    expect(answerOf((await call('read_reply', { request: 'q1' })).text)).toMatchObject({
      state: 'replied',
      reply: 'A weaver of fate.',
    });
    expect(logged.join('\n')).toContain('q1');
    expect(logged.join('\n')).not.toContain('What is a norn?');
  });
});

test('reading waits for the Run to end, and answers when it does', async () => {
  await atDesk(async ({ call, execute }) => {
    await call('send_request', { text: 'Take your time' });
    let answered = false;
    const waiting = call('read_reply', { request: 'q1', waitSeconds: 20 }).then((result) => {
      answered = true;
      return result;
    });
    await sleep(100);
    expect(answered).toBe(false);
    await execute(reply('r-q1', 'Done.'));
    expect(answered).toBe(false);
    await execute({ _tag: 'CompleteRun', runId: 'r-q1' });
    expect(answerOf((await waiting).text)).toMatchObject({ state: 'replied', reply: 'Done.' });
  });
});

test('a wait that runs out answers the state it has', async () => {
  await atDesk(async ({ call }) => {
    await call('send_request', { text: 'Take your time' });
    const from = Date.now();
    const result = answerOf((await call('read_reply', { request: 'q1', waitSeconds: 1 })).text);
    expect(result).toMatchObject({ state: 'working' });
    expect(Date.now() - from).toBeGreaterThanOrEqual(900);
  });
});

test('a failure tells the Caller that it failed and never why', async () => {
  await atDesk(async ({ call, execute }) => {
    await call('send_request', { text: 'Try' });
    await execute({ _tag: 'FailRun', runId: 'r-q1', reason: 'FLEET_KEY is not set' });
    const { text } = await call('read_reply', { request: 'q1' });
    expect(answerOf(text)).toMatchObject({ state: 'failed' });
    expect(text).not.toContain('FLEET_KEY');
  });
});

test('a key revoked during a wait gets no reply', async () => {
  await atDesk(async ({ call, execute }) => {
    await call('send_request', { text: 'Secret work' });
    const waiting = call('read_reply', { request: 'q1', waitSeconds: 20 });
    await sleep(100);
    await execute({ _tag: 'RevokeCallerKey', name });
    await execute(reply('r-q1', 'The secret.'));
    await execute({ _tag: 'CompleteRun', runId: 'r-q1' });
    const result = await waiting;
    expect(result.isError).toBe(true);
    expect(result.text).not.toContain('The secret.');
  });
});

test.each([
  ['a reply', { request: 'q1' }],
  ['the list', {}],
])('a key revoked while Odin reads %s from the store gets nothing', async (_what, args) => {
  const caller = { name, keyHash: hashOf(key) };
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.execute({
        _tag: 'PairCaller',
        ...caller,
        tools: ['send_request'],
        replaces: null,
        served: ['send_request'],
      });
      yield* store.execute({
        _tag: 'SendRequest',
        requestId: 'q1',
        keyHash: caller.keyHash,
        agentName: agent.name,
        threadId: 't1',
        inputId: 'i1',
        runId: 'r1',
        text: 'Secret work',
        inForce,
      });
      yield* store.execute(reply('r1', 'The secret.'));
      yield* store.execute({ _tag: 'CompleteRun', runId: 'r1' });
      // The owner revokes the key as the last read of the Requests ends. A
      // reply's Request is read twice: to see whether to wait, and to answer.
      let reads = 0;
      const revoke = store
        .execute({ _tag: 'RevokeCallerKey', name })
        .pipe(Effect.ignore, Effect.asVoid);
      const tools = requestTools(
        { send: () => Effect.succeed('unused') },
        {
          ...store,
          request: (wanted) =>
            Effect.tap(store.request(wanted), () => {
              reads += 1;
              return reads === 2 ? revoke : Effect.void;
            }),
          requests: (wanted) => Effect.tap(store.requests(wanted), () => revoke),
        },
      );
      const read = tools.find((tool) => tool.name === 'read_reply');
      return yield* Effect.flip(read!.call(caller, JSON.stringify(args)));
    }),
  );
  expect(result.message).toBe('This key may no longer send Requests or read replies.');
});

test('reading with no id lists the newest Requests, each with the start of its text', async () => {
  await atDesk(async ({ call, execute }) => {
    await call('send_request', { text: 'First' });
    await execute({ _tag: 'CompleteRun', runId: 'r-q1' });
    await call('send_request', { text: 'x'.repeat(500) });
    const { requests } = answerOf((await call('read_reply')).text);
    expect(requests).toMatchObject([
      { request: 'q2', state: 'working' },
      { request: 'q1', state: 'replied', text: 'First' },
    ]);
    expect(JSON.stringify(requests).length).toBeLessThan(400);
  });
});

test.each([
  ['send_request', {}, 'text'],
  ['send_request', { text: ' ' }, 'needs text'],
  ['send_request', { text: 'Go on', continues: 'q9' }, 'q9'],
  ['read_reply', { request: 'q9' }, 'q9'],
  ['read_reply', { request: 'q1', waitSeconds: 46 }, 'waitSeconds'],
])('%s with %j is refused with a sentence that names the problem', async (tool, args, says) => {
  await atDesk(async ({ call }) => {
    const result = await call(tool, args);
    expect(result.isError).toBe(true);
    expect(result.text).toContain(says);
  });
});

test('a Request Odin cannot record is refused without saying what broke', async () => {
  await atDesk(
    async ({ call }) => {
      const result = await call('send_request', { text: 'Hello' });
      expect(result.isError).toBe(true);
      expect(result.text).not.toContain('/private/odin.db');
      expect(logged.join('\n')).toContain('/private/odin.db');
    },
    { send: () => Effect.fail(new StoreError({ message: 'Cannot write /private/odin.db' })) },
  );
});
