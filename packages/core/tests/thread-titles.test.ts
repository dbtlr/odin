import { Effect, Option } from 'effect';
import { SqlClient } from 'effect/sql';
import { expect, test } from 'vite-plus/test';
import type { Command } from '../src/thread-store/decider.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { historyTools } from '../src/history-tools/index.ts';
import { agent, openTurn, owner, tempStoreRunner } from './fixtures.ts';
import { otherAgent, record, turn } from './fixtures/history.ts';

// A Thread's given title: the Rename Thread command and its event, and what
// shows the title (docs/thread-store.md, "A Thread's title").

const withStore = tempStoreRunner();
const rename = (
  title: string,
  threadId = 't1',
  more: Partial<Extract<Command, { _tag: 'RenameThread' }>> = {},
): Command => ({
  _tag: 'RenameThread',
  agentId: agent.name,
  threadId,
  principal: owner,
  title,
  source: 'owner',
  ...more,
});
const titleByOwner = Effect.flatMap(ThreadStore, (store) =>
  Effect.map(
    store.threadFiling({ agentName: agent.name, threadId: 't1' }),
    (filing) => Option.getOrThrow(filing).titleByOwner,
  ),
);
const start = Effect.flatMap(ThreadStore, (store) =>
  store.executeAll([{ _tag: 'ConfigureAgent', agent }, ...openTurn]),
);
const view = Effect.flatMap(ThreadStore, (store) => store.chatView(agent.name, 't1'));
const execute = (command: Command) =>
  Effect.flatMap(ThreadStore, (store) => store.execute(command));
const rejected = (command: Command) => Effect.flip(execute(command));

test('a given title replaces the title from the first Input in the list, and survives a reload and a rebuild', async () => {
  await withStore(start);
  const before = await withStore(view);
  expect(before.threads[0]).toMatchObject({ title: 'Hello?', titleFromAttachment: false });

  const stored = await withStore(
    Effect.flatMap(ThreadStore, (store) => store.execute(rename('  Ferry plans  '))),
  );
  expect(stored.map(({ event }) => event)).toEqual([
    {
      _tag: 'ThreadRenamed',
      threadId: 't1',
      principal: owner,
      title: 'Ferry plans',
      source: 'owner',
    },
  ]);

  const reloaded = await withStore(view);
  expect(reloaded.threads[0]).toMatchObject({ title: 'Ferry plans', titleFromAttachment: false });
  await withStore(Effect.flatMap(ThreadStore, (store) => store.rebuildProjections));
  expect(await withStore(view)).toEqual(reloaded);
});

test('a given title is not an attachment’s name', async () => {
  await withStore(
    Effect.flatMap(ThreadStore, (store) =>
      store.executeAll([
        { _tag: 'ConfigureAgent', agent },
        { _tag: 'OpenThread', threadId: 't1', agentName: agent.name },
        {
          _tag: 'ReceiveInput',
          threadId: 't1',
          inputId: 'i1',
          principal: owner,
          input: { kind: 'chat', text: '' },
          attachments: [
            {
              kind: 'new',
              ref: {
                id: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
                name: 'plan.txt',
                contentType: 'text/plain',
                size: 0,
              },
              bytes: new Uint8Array(),
            },
          ],
        },
        openTurn[2],
      ]),
    ),
  );
  expect((await withStore(view)).threads[0]).toMatchObject({
    title: 'plan.txt',
    titleFromAttachment: true,
  });

  await withStore(Effect.flatMap(ThreadStore, (store) => store.execute(rename('The plan'))));

  expect((await withStore(view)).threads[0]).toMatchObject({
    title: 'The plan',
    titleFromAttachment: false,
  });
});

test('a rename leaves activity time, Topic, pin, settled state, context and Topic revisions unchanged', async () => {
  await withStore(start);
  const setup: ReadonlyArray<Command> = [
    { _tag: 'CreateTopic', agentId: agent.name, topicId: 'fleet', name: 'Fleet' },
    {
      _tag: 'MoveThread',
      agentId: agent.name,
      threadId: 't1',
      from: null,
      topicId: 'fleet',
      source: 'owner',
    },
    { _tag: 'SetThreadPin', agentId: agent.name, threadId: 't1', pinned: true },
    { _tag: 'CompleteRun', runId: 'r1' },
  ];
  const state = Effect.gen(function* () {
    const store = yield* ThreadStore;
    return {
      view: yield* view,
      context: yield* store.contextMessages('t1'),
      pointer: yield* store.contextPointer('t1'),
    };
  });
  await withStore(Effect.flatMap(ThreadStore, (store) => store.executeAll(setup)));
  await withStore(
    Effect.flatMap(ThreadStore, (store) =>
      store.execute({ _tag: 'SettleThread', agentId: agent.name, threadId: 't1' }),
    ),
  );
  const before = await withStore(state);

  await withStore(Effect.flatMap(ThreadStore, (store) => store.execute(rename('Ferry plans'))));
  const after = await withStore(state);

  expect(after.view.threads[0]).toEqual({ ...before.view.threads[0], title: 'Ferry plans' });
  expect(after.view.topics).toEqual(before.view.topics);
  expect(after.view.transcript).toEqual(before.view.transcript);
  expect(after.context).toEqual(before.context);
  expect(after.pointer).toEqual(before.pointer);
});

test('repeating the current title records nothing, and a blank or invalid title is rejected', async () => {
  await withStore(start);
  // The title the Thread already shows, from its first Input.
  expect(await withStore(execute(rename('Hello?')))).toEqual([]);
  expect(await withStore(execute(rename('Ferry plans')))).toHaveLength(1);
  expect(await withStore(execute(rename(' Ferry plans ')))).toEqual([]);
  for (const title of ['', '   ', 'a\nb', 'a b', 'a'.repeat(81)]) {
    expect(await withStore(rejected(rename(title)))).toMatchObject({
      rule: 'InvalidTitle',
    });
  }
  // Eighty code points, counted as such, are allowed.
  expect(await withStore(execute(rename('🛶'.repeat(80))))).toHaveLength(1);
  const log = await withStore(Effect.flatMap(ThreadStore, (store) => store.events));
  expect(log.filter(({ event }) => event._tag === 'ThreadRenamed')).toHaveLength(2);
});

test('a title that breaks the line another way, or shows nothing, is rejected', async () => {
  await withStore(start);
  const breaksTheLine = ['a\u0085b', 'a\u000bb', 'a\fb'];
  const showsNothing = ['\u200b', '\u200b\u200b\u2060', '\u3164', '\u00a0\u200b'];
  for (const title of [...breaksTheLine, ...showsNothing]) {
    expect(await withStore(rejected(rename(title)))).toMatchObject({ rule: 'InvalidTitle' });
  }
  // A format character inside visible text, such as an emoji's joiner, is fine.
  expect(await withStore(execute(rename('Ferry 👩\u200d🚀 plans')))).toHaveLength(1);
});

test('a Thread of another Agent or an unknown id cannot be renamed', async () => {
  await withStore(
    record(turn({ thread: 'mine', n: 1, said: 'Hi', replied: 'Hello' }), [
      { _tag: 'OpenThread', threadId: 'theirs', agentName: otherAgent.name },
    ]),
  );
  const other = rename('Mine now', 'theirs');
  expect(await withStore(rejected(other))).toMatchObject({ rule: 'ThreadNotFound' });
  expect(await withStore(rejected(rename('Nowhere', 'nothing')))).toMatchObject({
    rule: 'ThreadNotFound',
  });
});

// ---- The owner's title (docs/thread-store.md, "The owner's choices")

test('the owner’s rename makes the title the owner’s, through a reload and a rebuild', async () => {
  await withStore(start);
  expect(await withStore(titleByOwner)).toBe(false);

  await withStore(execute(rename('Ferry plans')));

  expect(await withStore(titleByOwner)).toBe(true);
  await withStore(Effect.flatMap(ThreadStore, (store) => store.rebuildProjections));
  expect(await withStore(titleByOwner)).toBe(true);
});

test('the Agent’s rename ends the owner’s title, and a rename that records nothing keeps it', async () => {
  await withStore(start);
  await withStore(execute(rename('Ferry plans')));

  expect(await withStore(execute(rename('Ferry plans', 't1', { source: 'agent' })))).toEqual([]);
  expect(await withStore(titleByOwner)).toBe(true);

  await withStore(execute(rename('Ferry timetable', 't1', { source: 'agent' })));
  expect(await withStore(titleByOwner)).toBe(false);
  await withStore(Effect.flatMap(ThreadStore, (store) => store.rebuildProjections));
  expect(await withStore(titleByOwner)).toBe(false);
});

test('a rename that names the title it expects is rejected when the Thread shows another', async () => {
  await withStore(start);
  await withStore(execute(rename('Ferry plans')));

  const stale = rename('Ferry timetable', 't1', { source: 'agent', expectedTitle: 'Hello?' });
  expect(await withStore(rejected(stale))).toMatchObject({ rule: 'StaleTitle' });
  expect((await withStore(view)).threads[0]?.title).toBe('Ferry plans');

  const current = rename('Ferry timetable', 't1', {
    source: 'agent',
    expectedTitle: 'Ferry plans',
  });
  expect(await withStore(execute(current))).toHaveLength(1);
});

// ---- The migration

test('an upgraded store has the owner’s choices a rebuild gives, reading version 1 events as their upgrades do', async () => {
  // A store from before the owner's choices: the columns are missing and the
  // migration has not run. Thread t1's owner rename and move are version 2;
  // Thread t2's are rewritten to version 1, which reads as the Agent's rename
  // and an earlier move.
  await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* start;
      yield* store.executeAll([
        { _tag: 'CreateTopic', agentId: agent.name, topicId: 'fleet', name: 'Fleet' },
        { _tag: 'OpenThread', threadId: 't2', agentName: agent.name },
        ...['t1', 't2'].flatMap((threadId): ReadonlyArray<Command> => [
          rename(`Ferry plans ${threadId}`, threadId),
          {
            _tag: 'MoveThread',
            agentId: agent.name,
            threadId,
            from: null,
            topicId: 'fleet',
            source: 'owner',
          },
        ]),
      ]);
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        UPDATE events SET version = 1, payload = json_remove(payload, '$.source')
        WHERE stream_id = 'thread:t2' AND type IN ('ThreadRenamed', 'ThreadMoved')
      `;
      yield* sql`ALTER TABLE threads DROP COLUMN title_by_owner`;
      yield* sql`ALTER TABLE thread_filing DROP COLUMN topic_by_owner`;
      yield* sql`ALTER TABLE tool_calls DROP COLUMN owner_choice`;
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id >= 14`;
    }),
  );

  const [upgraded, rebuilt] = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const sql = yield* SqlClient.SqlClient;
      const table = sql`
        SELECT t.id, t.title_by_owner AS titleByOwner, f.topic_by_owner AS topicByOwner
        FROM threads t LEFT JOIN thread_filing f ON f.thread_id = t.id ORDER BY t.id
      `;
      const before = yield* table;
      yield* store.rebuildProjections;
      return [before, yield* table] as const;
    }),
  );

  expect(upgraded).toEqual([
    { id: 't1', titleByOwner: 1, topicByOwner: 1 },
    { id: 't2', titleByOwner: 0, topicByOwner: 0 },
  ]);
  expect(rebuilt).toEqual(upgraded);
});

test('an upgraded store has the title a rebuild gives', async () => {
  // A store from before given titles: its threads table has no title column
  // and the migration has not run. The next open runs it on the log.
  await withStore(
    Effect.gen(function* () {
      yield* start;
      yield* Effect.flatMap(ThreadStore, (store) => store.execute(rename('Ferry plans')));
      const sql = yield* SqlClient.SqlClient;
      yield* sql`ALTER TABLE threads DROP COLUMN title`;
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id >= 10`;
    }),
  );

  const [upgraded, rebuilt] = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const sql = yield* SqlClient.SqlClient;
      const table = sql`SELECT id, agent_name, title FROM threads ORDER BY id`;
      const before = yield* table;
      yield* store.rebuildProjections;
      return [before, yield* table] as const;
    }),
  );

  expect(upgraded).toEqual([{ id: 't1', agent_name: 'Odin', title: 'Ferry plans' }]);
  expect(rebuilt).toEqual(upgraded);
});

test('the history tools show a given title', async () => {
  const [listed, read] = await withStore(
    Effect.gen(function* () {
      const store = yield* start.pipe(Effect.flatMap(() => ThreadStore));
      yield* store.execute(rename('Ferry plans'));
      const tools = historyTools({ store, agentName: agent.name });
      const listThreads = tools.find(({ name }) => name === 'list_threads')!;
      const readThread = tools.find(({ name }) => name === 'read_thread')!;
      const run = (tool: typeof listThreads, args: unknown) =>
        Effect.flatMap(tool.prepare(JSON.stringify(args)), ({ run }) => run);
      return [yield* run(listThreads, {}), yield* run(readThread, { threadId: 't1' })] as const;
    }),
  );

  expect(listed).toMatchObject({ threads: [{ threadId: 't1', title: 'Ferry plans' }] });
  expect(read).toMatchObject({ threadId: 't1', title: 'Ferry plans' });
});

test('a title with a control character is refused and the title stays', async () => {
  await withStore(start);
  await withStore(execute(rename('Ferry plans')));
  const before = await withStore(view);
  expect(await withStore(rejected(rename('Ferry\u001b[31m plans')))).toMatchObject({
    rule: 'InvalidTitle',
    message: 'Choose a title without control characters.',
  });
  expect(await withStore(view)).toEqual(before);
});
