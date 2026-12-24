import { Effect, Exit, Option, PubSub } from 'effect';
import { SqlClient } from 'effect/sql';
import { expect, test } from 'vite-plus/test';
import { ThreadStore } from '../src/thread-store/store.ts';
import { agent, inForce, openTurn, owner, tempStoreRunner } from './fixtures.ts';

const withStore = tempStoreRunner();

const recordTurn = Effect.gen(function* () {
  const store = yield* ThreadStore;
  yield* store.execute({ _tag: 'ConfigureAgent', agent });
  yield* store.executeAll(openTurn);
  yield* store.execute({
    _tag: 'RecordAssistantMessage',
    runId: 'r1',
    step: 1,
    modelCallId: 'c1',
    messageId: 'm1',
    text: 'Hello from Odin.',
  });
  yield* store.execute({ _tag: 'CompleteRun', runId: 'r1' });
});

const readTurn = Effect.gen(function* () {
  const store = yield* ThreadStore;
  return {
    agent: yield* store.agent('Odin'),
    thread: yield* store.thread('t1'),
    run: yield* store.run('r1'),
    messages: yield* store.threadMessages('t1'),
  };
});

const expectedTurn = {
  agent: Option.some(agent),
  thread: Option.some({ id: 't1', agentName: 'Odin' }),
  run: Option.some({
    id: 'r1',
    threadId: 't1',
    inputId: 'i1',
    status: 'completed',
    liveOutput: 'r1',
    lastStep: 1,
    lastReplyStep: 1,
    continuedAtStep: null,
  }),
  messages: [
    {
      sequence: 3,
      role: 'user',
      text: 'Hello?',
      attachments: [],
      toolCalls: [],
      toolCallId: null,
      caller: null,
      report: null,
    },
    {
      sequence: 5,
      role: 'assistant',
      text: 'Hello from Odin.',
      attachments: [],
      toolCalls: [],
      toolCallId: null,
      caller: null,
      report: null,
    },
  ],
};

test('a chat turn reads back after the store reopens on the same file', async () => {
  await withStore(recordTurn);

  expect(await withStore(readTurn)).toEqual(expectedTurn);
});

test('the log orders every event and numbers each stream', async () => {
  await withStore(recordTurn);

  const log = await withStore(Effect.flatMap(ThreadStore, (store) => store.events));

  expect(
    log.map(({ sequence, streamId, streamVersion, event }) => [
      sequence,
      streamId,
      streamVersion,
      event._tag,
    ]),
  ).toEqual([
    [1, 'agent:Odin', 1, 'AgentConfigured'],
    [2, 'thread:t1', 1, 'ThreadOpened'],
    [3, 'thread:t1', 2, 'InputReceived'],
    [4, 'thread:t1', 3, 'RunStarted'],
    [5, 'thread:t1', 4, 'AssistantMessageRecorded'],
    [6, 'thread:t1', 5, 'RunCompleted'],
  ]);
});

test('a rejected command in a batch records none of the batch', async () => {
  const exit = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.executeAll(openTurn);
      // Run r1 exists, so the second turn's Start Run is rejected.
      return yield* Effect.exit(
        store.executeAll([
          {
            _tag: 'ReceiveInput',
            threadId: 't1',
            inputId: 'i2',
            principal: owner,
            input: { kind: 'chat', text: 'Again?' },
          },
          { _tag: 'StartRun', threadId: 't1', runId: 'r1', inputId: 'i2', inForce },
        ]),
      );
    }),
  );

  expect(exit).toMatchObject(Exit.fail(expect.objectContaining({ rule: 'RunExists' })));
  const messages = await withStore(
    Effect.flatMap(ThreadStore, (store) => store.threadMessages('t1')),
  );
  expect(messages).toEqual([
    {
      sequence: 3,
      role: 'user',
      text: 'Hello?',
      attachments: [],
      toolCalls: [],
      toolCallId: null,
      caller: null,
      report: null,
    },
  ]);
});

test('a failed projection update rolls back the events of its transaction', async () => {
  await withStore(
    Effect.flatMap(ThreadStore, (store) => store.execute({ _tag: 'ConfigureAgent', agent })),
  );

  const exit = await withStore(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const store = yield* ThreadStore;
      // Breaks the message projection, which only applying an event writes, so
      // the batch fails after Thread opened and Input received are appended.
      yield* sql`DROP TABLE messages`;
      return yield* Effect.exit(store.executeAll(openTurn));
    }),
  );

  expect(Exit.isFailure(exit)).toBe(true);
  const log = await withStore(Effect.flatMap(ThreadStore, (store) => store.events));
  expect(log.map(({ event }) => event._tag)).toEqual(['AgentConfigured']);
});

test('rebuilding the projections from the log restores what the store kept live', async () => {
  await withStore(recordTurn);

  const rebuilt = await withStore(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const store = yield* ThreadStore;
      yield* sql`DELETE FROM agents`;
      yield* sql`DELETE FROM threads`;
      yield* sql`DELETE FROM inputs`;
      yield* sql`DELETE FROM runs`;
      yield* sql`DELETE FROM messages`;
      yield* store.rebuildProjections;
      return yield* readTurn;
    }),
  );

  expect(rebuilt).toEqual(expectedTurn);
});

test('subscribers receive committed events in log order, and nothing from a rejection', async () => {
  const received = await withStore(
    Effect.scoped(
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const subscription = yield* store.subscribe;
        yield* store.execute({ _tag: 'ConfigureAgent', agent });
        yield* Effect.exit(store.execute({ _tag: 'CompleteRun', runId: 'missing' }));
        yield* store.executeAll(openTurn);
        return yield* PubSub.takeAll(subscription);
      }),
    ),
  );

  expect(received.map(({ sequence, event }) => [sequence, event._tag])).toEqual([
    [1, 'AgentConfigured'],
    [2, 'ThreadOpened'],
    [3, 'InputReceived'],
    [4, 'RunStarted'],
  ]);
});

/** Receive Input i2 on Thread t1 and start Run r2 for it, as one turn. */
const secondTurn = [
  {
    _tag: 'ReceiveInput',
    threadId: 't1',
    inputId: 'i2',
    principal: owner,
    input: { kind: 'chat', text: 'Again?' },
  },
  { _tag: 'StartRun', threadId: 't1', runId: 'r2', inputId: 'i2', inForce },
] as const;

test('a Thread with a running Run rejects the next turn and records none of it', async () => {
  const exit = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.executeAll(openTurn);
      return yield* Effect.exit(store.executeAll(secondTurn));
    }),
  );

  expect(exit).toMatchObject(Exit.fail(expect.objectContaining({ rule: 'ThreadBusy' })));
  const messages = await withStore(
    Effect.flatMap(ThreadStore, (store) => store.threadMessages('t1')),
  );
  expect(messages.map(({ text }) => text)).toEqual(['Hello?']);
});

test("a Thread's running Run is read until it ends, and the next turn then starts", async () => {
  const [whileRunning, afterEnd] = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.executeAll(openTurn);
      const before = yield* store.runningRun('t1');
      yield* store.execute({ _tag: 'CompleteRun', runId: 'r1' });
      const after = yield* store.runningRun('t1');
      yield* store.executeAll(secondTurn);
      return [before, after] as const;
    }),
  );

  expect(whileRunning).toEqual(
    Option.some({
      id: 'r1',
      threadId: 't1',
      inputId: 'i1',
      status: 'running',
      liveOutput: 'r1',
      lastStep: 0,
      lastReplyStep: 0,
      continuedAtStep: null,
    }),
  );
  expect(afterEnd).toEqual(Option.none());
});

test("a Thread's messages carry the sequence number of the event that recorded each", async () => {
  await withStore(recordTurn);

  const messages = await withStore(
    Effect.flatMap(ThreadStore, (store) => store.threadMessages('t1')),
  );

  expect(messages).toEqual([
    {
      sequence: 3,
      role: 'user',
      text: 'Hello?',
      attachments: [],
      toolCalls: [],
      toolCallId: null,
      caller: null,
      report: null,
    },
    {
      sequence: 5,
      role: 'assistant',
      text: 'Hello from Odin.',
      attachments: [],
      toolCalls: [],
      toolCallId: null,
      caller: null,
      report: null,
    },
  ]);
});

test('the list and transcript agree on a Run cut off twice and only show this Agent', async () => {
  const view = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.executeAll(openTurn);
      yield* store.execute({ _tag: 'RecoverRun', runId: 'r1', liveOutputId: 'o2', inForce });
      yield* store.execute({ _tag: 'RecoverRun', runId: 'r1', liveOutputId: 'o3', inForce });
      yield* store.rebuildProjections;
      expect(yield* store.chatView('Mira', 't1')).toEqual({
        topics: [],
        threads: [],
        transcript: [],
        reports: [],
      });
      return yield* store.chatView('Odin', 't1');
    }),
  );
  const latest = {
    inputId: 'i1',
    text: 'Hello?',
    attachments: [],
    runId: 'r1',
    liveOutput: 'o2',
    status: 'cut-off',
    startedAt: expect.any(String),
    endedAt: expect.any(String),
    restartedAt: expect.any(String),
  };
  expect(view.threads).toEqual([
    {
      threadId: 't1',
      topicId: null,
      pinned: false,
      settledAt: null,
      title: 'Hello?',
      titleFromAttachment: false,
      activityAt: expect.any(String),
      latest,
    },
  ]);
  expect(view.transcript).toEqual([{ ...latest, replies: [], toolCalls: [] }]);
});

test('a list row keeps its first title and offers the latest message after a stopped continuation', async () => {
  await withStore(recordTurn);
  const view = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.executeAll([
        {
          _tag: 'ReceiveInput',
          inputId: 'i2',
          threadId: 't1',
          principal: owner,
          input: { kind: 'chat', text: 'Follow up' },
        },
        { _tag: 'StartRun', runId: 'r2', threadId: 't1', inputId: 'i2', inForce },
        { _tag: 'RecoverRun', runId: 'r2', liveOutputId: 'o3', inForce },
        {
          _tag: 'RecordAssistantMessage',
          messageId: 'm2',
          runId: 'r2',
          step: 1,
          modelCallId: 'c2',
          text: 'Partial.',
        },
        { _tag: 'StopRun', runId: 'r2', principal: owner },
      ]);
      return yield* store.chatView('Odin');
    }),
  );
  expect(view.transcript).toEqual([]);
  expect(view.threads).toMatchObject([
    {
      title: 'Hello?',
      latest: {
        text: 'Follow up',
        status: 'stopped',
        runId: 'r2',
        liveOutput: 'o3',
        restartedAt: expect.any(String),
      },
    },
  ]);
  expect(view.threads[0]?.latest).not.toHaveProperty('replies');
});

test('saving a display name preserves the original Thread owner and revisions across replay', async () => {
  await withStore(recordTurn);
  const read = Effect.flatMap(ThreadStore, (store) => store.sections);
  const saved = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({
        _tag: 'SaveAgentSection',
        agentId: 'Odin',
        revision: null,
        section: { kind: 'identity', value: { name: 'Mira' } },
      });
      return yield* store.sections;
    }),
  );
  expect(saved).toMatchObject([
    { event: { agentId: 'Odin', section: { kind: 'identity', value: { name: 'Mira' } } } },
  ]);
  await withStore(Effect.flatMap(ThreadStore, (store) => store.rebuildProjections));
  expect(await withStore(read)).toEqual(saved);
  expect(await withStore(readTurn)).toEqual(expectedTurn);
});

test('a stale or foreign save cannot replace a newer section or affect an independent section', async () => {
  await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const save = {
        _tag: 'SaveAgentSection',
        agentId: 'Odin',
        revision: null,
        section: { kind: 'instructions', value: 'First' },
      } as const;
      const seeded = yield* store.executeAll([{ _tag: 'ConfigureAgent', agent }, save]);
      const revision = seeded.at(-1)?.eventId;
      if (!revision) {
        throw new Error('Missing section event');
      }
      yield* store.execute({
        ...save,
        section: { kind: 'identity', value: { name: 'O' } },
      });
      yield* store.execute({
        ...save,
        revision,
        section: { kind: 'instructions', value: 'Second' },
      });
      const stale = yield* Effect.exit(store.execute({ ...save, revision }));
      expect(stale).toMatchObject(Exit.fail(expect.objectContaining({ rule: 'StaleSection' })));
      const foreign = yield* Effect.exit(
        store.executeAll([
          { _tag: 'ConfigureAgent', agent: { ...agent, name: 'Else' } },
          { ...save, agentId: 'Else' },
        ]),
      );
      expect(foreign).toMatchObject(Exit.fail(expect.objectContaining({ rule: 'AgentNotFound' })));
      expect(yield* store.sections).toMatchObject([
        { event: { section: { kind: 'identity' } } },
        { event: { section: { value: 'Second' } } },
      ]);
    }),
  );
});
