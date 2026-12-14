import { Effect } from 'effect';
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
const rename = (title: string, threadId = 't1'): Command => ({
  _tag: 'RenameThread',
  agentId: agent.name,
  threadId,
  principal: owner,
  title,
});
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
    { _tag: 'ThreadRenamed', threadId: 't1', principal: owner, title: 'Ferry plans' },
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
    { _tag: 'MoveThread', agentId: agent.name, threadId: 't1', from: null, topicId: 'fleet' },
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

// ---- The migration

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
