import { Effect, Option } from 'effect';
import { expect, test } from 'vite-plus/test';
import type { RequestCommand } from '../src/requests/decide.ts';
import type { Command } from '../src/thread-store/decider.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { agent, inForce, openTurn, owner, tempStoreRunner } from './fixtures.ts';

// Requests in the Thread store (docs/thread-store.md, "Requests").

const withStore = tempStoreRunner();
const name = 'norn on asgard';
const agentId = agent.name;

const execute = (command: Command) =>
  Effect.flatMap(ThreadStore, (store) => store.execute(command));

/** The rule that refused `command`, or `accepted`. */
const refusal = (command: Command) =>
  execute(command).pipe(
    Effect.as('accepted'),
    Effect.catchTag('CommandRejected', ({ rule }) => Effect.succeed(rule)),
  );

const pair = (caller: string, keyHash: string, tools = ['send_request']): Command => ({
  _tag: 'PairCaller',
  name: caller,
  keyHash,
  tools,
  replaces: null,
  served: ['send_request', 'list_threads'],
});

/** Request `n`, with its own Thread, Input and Run: `q1` in `t-q1`, by `i-q1` and `r-q1`. */
const send = (
  id: string,
  change: Partial<Extract<RequestCommand, { _tag: 'SendRequest' }>> = {},
): Command => ({
  _tag: 'SendRequest',
  requestId: id,
  keyHash: 'hash-1',
  agentName: agent.name,
  threadId: `t-${id}`,
  inputId: `i-${id}`,
  runId: `r-${id}`,
  text: `Work for ${id}`,
  inForce,
  ...change,
});

const again = (inputId: string, threadId = 't-q1'): Command => ({
  _tag: 'RunRequestAgain',
  threadId,
  inputId,
  newInputId: 'i-again',
  runId: 'r-again',
  inForce,
});

const reply = (runId: string, text: string): Command => ({
  _tag: 'RecordAssistantMessage',
  runId,
  step: 1,
  modelCallId: null,
  messageId: `m-${runId}`,
  text,
});
const complete = (runId: string): Command => ({ _tag: 'CompleteRun', runId });
const fail = (runId: string): Command => ({ _tag: 'FailRun', runId, reason: 'secret reason' });

const setUp = Effect.gen(function* () {
  yield* execute({ _tag: 'ConfigureAgent', agent });
  yield* execute(pair(name, 'hash-1'));
});

const settledAt = (threadId: string) =>
  Effect.flatMap(ThreadStore, (store) =>
    Effect.map(
      store.chatView(agentId),
      (view) => view.threads.find((row) => row.threadId === threadId)?.settledAt,
    ),
  );

const request = (id: string, caller = name) =>
  Effect.flatMap(ThreadStore, (store) =>
    Effect.map(store.request({ caller, id }), Option.getOrNull),
  );

test('a Request opens a Thread, starts its Run as the Caller and can be read by its id', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* setUp;
      const events = yield* execute(send('q1'));
      return {
        events: events.map(({ event }) => event._tag),
        principal: Option.getOrNull(yield* store.runPrincipal('r-q1')),
        request: yield* request('q1'),
      };
    }),
  );
  expect(result).toEqual({
    events: ['ThreadOpened', 'InputReceived', 'RunStarted'],
    principal: { kind: 'caller', name },
    request: {
      id: 'q1',
      caller: name,
      threadId: 't-q1',
      text: 'Work for q1',
      runId: 'r-q1',
      status: 'running',
      reply: null,
    },
  });
});

test.each([
  ['an unknown key', { keyHash: 'hash-9' }, 'CallerKeyUnknown'],
  ['no text', { text: ' \n' }, 'InvalidRequest'],
  ['32,000 characters', { text: 'x'.repeat(32_000) }, 'accepted'],
  ['32,001 characters', { text: 'x'.repeat(32_001) }, 'InvalidRequest'],
  ['a Request to continue that does not exist', { continues: 'q9' }, 'RequestNotFound'],
  ['an Agent that does not exist', { agentName: 'Nobody' }, 'AgentNotFound'],
])('sending with %s', async (_what, change, expected) => {
  expect(await withStore(Effect.andThen(setUp, refusal(send('q1', change))))).toBe(expected);
});

test('a Caller without the grant, or whose key is revoked, sends nothing', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      yield* execute({ _tag: 'ConfigureAgent', agent });
      yield* execute(pair(name, 'hash-1', ['list_threads']));
      const ungranted = yield* refusal(send('q1'));
      yield* execute(pair('ci', 'hash-2'));
      yield* execute({ _tag: 'RevokeCallerKey', name: 'ci' });
      return { ungranted, revoked: yield* refusal(send('q1', { keyHash: 'hash-2' })) };
    }),
  );
  expect(result).toEqual({ ungranted: 'ToolNotGranted', revoked: 'CallerKeyUnknown' });
});

test('a fourth unfinished Request is refused, naming the three, and one that ends makes room', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      yield* setUp;
      yield* execute(pair('ci', 'hash-2'));
      yield* Effect.forEach(['q1', 'q2', 'q3'], (id) => execute(send(id)));
      const refused = yield* Effect.flip(execute(send('q4')));
      const other = yield* refusal(send('c1', { keyHash: 'hash-2' }));
      yield* execute(fail('r-q2'));
      return { refused, other, after: yield* refusal(send('q4')) };
    }),
  );
  expect(result.refused).toMatchObject({ _tag: 'CommandRejected', rule: 'TooManyRequests' });
  for (const id of ['q1', 'q2', 'q3']) {
    expect(result.refused.message).toContain(id);
  }
  expect(result.other).toBe('accepted');
  expect(result.after).toBe('accepted');
});

test('a follow-up joins the Thread with an id of its own, and returns it when it settled', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* setUp;
      yield* execute(send('q1'));
      const busy = yield* refusal(send('q2', { continues: 'q1' }));
      yield* execute(reply('r-q1', 'Two are blocked.'));
      yield* execute(complete('r-q1'));
      const settled = yield* settledAt('t-q1');
      const events = yield* execute(send('q2', { continues: 'q1' }));
      return {
        busy,
        settled,
        events: events.map(({ event }) => event._tag),
        first: yield* request('q1'),
        second: yield* request('q2'),
        opened: Option.isSome(yield* store.thread('t-q2')),
      };
    }),
  );
  expect(result.busy).toBe('ThreadBusy');
  expect(result.settled).toEqual(expect.any(String));
  expect(result.events).toEqual(['InputReceived', 'ThreadReturned', 'RunStarted']);
  expect(result.first).toMatchObject({ status: 'completed', reply: 'Two are blocked.' });
  expect(result.second).toMatchObject({ threadId: 't-q1', status: 'running', reply: null });
  expect(result.opened).toBe(false);
});

test('a Caller neither reads nor continues the Request of another', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      yield* setUp;
      yield* execute(pair('ci', 'hash-2'));
      yield* execute(send('q1'));
      yield* execute(complete('r-q1'));
      return {
        read: yield* request('q1', 'ci'),
        continued: yield* refusal(send('q2', { keyHash: 'hash-2', continues: 'q1' })),
      };
    }),
  );
  expect(result).toEqual({ read: null, continued: 'RequestNotFound' });
});

test('Run again keeps the Caller and the id, even once the key is revoked, and the id gives the new reply', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* setUp;
      yield* execute(send('q1'));
      const running = yield* refusal(again('i-q1'));
      yield* execute(fail('r-q1'));
      const failed = yield* request('q1');
      yield* execute({ _tag: 'RevokeCallerKey', name });
      yield* execute(again('i-q1'));
      const principal = Option.getOrNull(yield* store.runPrincipal('r-again'));
      yield* execute(reply('r-again', 'Done now.'));
      yield* execute(complete('r-again'));
      return { running, failed, principal, now: yield* request('q1') };
    }),
  );
  expect(result.running).toBe('RequestNotAgain');
  expect(result.failed).toMatchObject({ status: 'failed', reply: null });
  expect(result.principal).toEqual({ kind: 'caller', name });
  expect(result.now).toMatchObject({
    text: 'Work for q1',
    runId: 'r-again',
    status: 'completed',
    reply: 'Done now.',
  });
});

test('Run again is refused for a chat message, a completed Run and an Input that is not the latest', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* setUp;
      yield* store.executeAll(openTurn);
      yield* execute(fail('r1'));
      const chat = yield* refusal(again('i1', 't1'));
      yield* execute(send('q1'));
      yield* execute(fail('r-q1'));
      yield* execute(send('q2', { continues: 'q1' }));
      yield* execute(complete('r-q2'));
      return {
        chat,
        older: yield* refusal(again('i-q1')),
        completed: yield* refusal(again('i-q2')),
      };
    }),
  );
  expect(result).toEqual({
    chat: 'RequestNotAgain',
    older: 'RequestNotAgain',
    completed: 'RequestNotAgain',
  });
});

test.each([
  ['after its reply', [], true],
  [
    'but not a pinned one',
    [{ _tag: 'SetThreadPin', agentId, threadId: 't-q1', pinned: true }],
    false,
  ],
] as const)('a Request’s Run settles its Thread %s', async (_what, before, settles) => {
  const at = await withStore(
    Effect.gen(function* () {
      yield* setUp;
      yield* execute(send('q1'));
      yield* Effect.forEach(before, execute);
      yield* execute(complete('r-q1'));
      return yield* settledAt('t-q1');
    }),
  );
  expect(at !== null).toBe(settles);
});

test('a Request’s Run leaves a Thread the owner wrote in on the list, also when a restart completes it', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* setUp;
      yield* execute(send('q1'));
      yield* execute(complete('r-q1'));
      yield* store.executeAll([
        {
          _tag: 'ReceiveInput',
          threadId: 't-q1',
          inputId: 'mine',
          principal: owner,
          input: { kind: 'chat', text: 'I will look at this.' },
        },
        { _tag: 'StartRun', threadId: 't-q1', runId: 'r-mine', inputId: 'mine', inForce },
        complete('r-mine'),
      ]);
      yield* execute(send('q2', { continues: 'q1' }));
      yield* execute(reply('r-q2', 'Hello'));
      yield* execute({ _tag: 'RecoverRun', runId: 'r-q2', liveOutputId: 'l2', inForce });
      return { status: (yield* request('q2'))?.status, settled: yield* settledAt('t-q1') };
    }),
  );
  expect(result).toEqual({ status: 'completed', settled: null });
});

test('the newest Requests come first, and a Request counts as the Caller’s last call but Run again does not', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* setUp;
      const called = Effect.map(store.callers, ([found]) => found?.lastCalledAt);
      const before = yield* called;
      const sent = (yield* execute(send('q1'))).find(({ event }) => event._tag === 'InputReceived');
      yield* execute(fail('r-q1'));
      yield* execute(again('i-q1'));
      const after = yield* called;
      yield* execute(send('q2'));
      const read = Effect.map(store.requests({ caller: name, limit: 2 }), (found) =>
        found.map(({ id, runId }) => [id, runId]),
      );
      const live = yield* read;
      yield* store.rebuildProjections;
      return { before, sent: sent?.recordedAt, after, live, rebuilt: yield* read };
    }),
  );
  expect(result.before).toBeNull();
  expect(result.after).toBe(result.sent);
  expect(result.live).toEqual([
    ['q2', 'r-q2'],
    ['q1', 'r-again'],
  ]);
  expect(result.rebuilt).toEqual(result.live);
});
