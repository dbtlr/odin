import { Effect, Option } from 'effect';
import { expect, test } from 'vite-plus/test';
import { ThreadStore } from '../src/thread-store/store.ts';
import { agent, openTurn, tempStoreRunner } from './fixtures.ts';

const withStore = tempStoreRunner();
const agentId = agent.name;
const create = { _tag: 'CreateTopic', agentId, topicId: 'fleet', name: ' Fleet ' } as const;
const pin = { _tag: 'SetThreadPin', agentId, threadId: 't1', pinned: true } as const;
const move = {
  _tag: 'MoveThread',
  agentId,
  threadId: 't1',
  from: null,
  topicId: 'fleet',
  source: 'owner',
} as const;
const read = Effect.flatMap(ThreadStore, (store) => store.chatView(agentId, 't1'));
const start = Effect.flatMap(ThreadStore, (store) =>
  store.executeAll([{ _tag: 'ConfigureAgent', agent }, ...openTurn]),
);

test('an old Thread can be pinned and filed during its Run without changing activity or transcript on replay', async () => {
  await withStore(start);
  const old = await withStore(read);
  expect(old.threads[0]).toMatchObject({ topicId: null, pinned: false });
  await withStore(Effect.flatMap(ThreadStore, (store) => store.executeAll([create, pin, move])));
  const filed = await withStore(read);
  expect(filed.topics).toEqual([
    { id: 'fleet', name: 'Fleet', revision: expect.any(String), members: 1 },
  ]);
  expect(filed.threads).toEqual([{ ...old.threads[0], topicId: 'fleet', pinned: true }]);
  expect(filed.transcript).toEqual(old.transcript);
  await withStore(Effect.flatMap(ThreadStore, (store) => store.rebuildProjections));
  expect(await withStore(read)).toEqual(filed);
});

test('a Topic counts every Thread filed in it, with one that holds nothing yet', async () => {
  await withStore(start);
  const view = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.executeAll([
        create,
        { ...create, topicId: 'empty', name: 'Empty' },
        move,
        { _tag: 'OpenThread', threadId: 'unused', agentName: agentId, topicId: 'fleet' },
      ]);
      return yield* read;
    }),
  );
  expect(view.threads.map((thread) => thread.threadId)).toEqual(['t1']);
  expect(view.topics).toMatchObject([
    { name: 'Empty', members: 0 },
    { name: 'Fleet', members: 2 },
  ]);
});

test('a stale removal cannot unfile a changed membership, and confirmed removal preserves live pins on replay', async () => {
  await withStore(start);
  await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.executeAll([create, pin, move]);
      const first = yield* read;
      const revision = first.topics[0].revision;
      const remove = { _tag: 'RemoveTopic', agentId, topicId: 'fleet', revision } as const;
      yield* store.executeAll([{ ...move, from: 'fleet', topicId: null }, move]);
      expect(yield* Effect.flip(store.execute(remove))).toMatchObject({ rule: 'StaleTopic' });
      const current = yield* read;
      expect(current.threads).toEqual(first.threads);
      yield* store.execute({ ...remove, revision: current.topics[0].revision });
      const after = yield* read;
      expect(after.topics).toEqual([]);
      expect(after.threads).toEqual([{ ...first.threads[0], topicId: null, pinned: true }]);
      expect(after.transcript).toEqual(first.transcript);
      yield* store.rebuildProjections;
      expect(yield* read).toEqual(after);
    }),
  );
});

test('Topics have stable ids, unique names per Agent and reject stale edits', async () => {
  await withStore(start);
  await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute(create);
      for (const name of ['   ', 'UNFILED', 'All threads', 'fleet', 'a\nb', 'a'.repeat(81)]) {
        expect(
          yield* Effect.flip(store.execute({ ...create, topicId: 'other', name })),
        ).toMatchObject({ rule: 'InvalidTopic' });
      }
      const revision = (yield* read).topics[0].revision;
      const rename = {
        _tag: 'RenameTopic',
        agentId,
        topicId: 'fleet',
        name: ' Operations ',
        revision,
      } as const;
      yield* store.execute(rename);
      expect(yield* Effect.flip(store.execute(rename))).toMatchObject({ rule: 'StaleTopic' });
      yield* store.rebuildProjections;
      expect((yield* read).topics[0]).toMatchObject({ id: 'fleet', name: 'Operations' });
      yield* store.execute({ _tag: 'ConfigureAgent', agent: { ...agent, name: 'Other' } });
      yield* store.execute({ ...create, agentId: 'Other', topicId: 'other', name: 'Operations' });
      expect(yield* Effect.flip(store.execute({ ...move, topicId: 'other' }))).toMatchObject({
        rule: 'StaleTopic',
      });
      expect(yield* Effect.flip(store.execute({ ...pin, agentId: 'Other' }))).toMatchObject({
        rule: 'ThreadNotFound',
      });
      expect((yield* store.chatView('Other')).threads).toEqual([]);
    }),
  );
});

test('first filing is atomic and cannot refile an existing Thread on a later Input', async () => {
  await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      const open = {
        _tag: 'OpenThread',
        agentName: agentId,
        threadId: 't1',
        topicId: 'fleet',
      } as const;
      const turn = [open, ...openTurn.slice(1)];
      expect(yield* Effect.flip(store.executeAll(turn))).toMatchObject({ rule: 'StaleTopic' });
      expect((yield* read).threads).toEqual([]);
      yield* store.executeAll([create, ...turn]);
      expect((yield* read).threads[0]?.topicId).toBe('fleet');
      expect(yield* Effect.flip(store.execute(open))).toMatchObject({ rule: 'StaleFiling' });
      yield* store.executeAll([
        { ...create, topicId: 'two', name: 'Second' },
        pin,
        { ...move, from: 'fleet', topicId: 'two' },
      ]);
      expect((yield* read).threads[0]).toMatchObject({ pinned: true, topicId: 'two' });
      yield* store.execute({ ...pin, pinned: false });
      expect((yield* read).threads[0]).toMatchObject({ pinned: false, topicId: 'two' });
    }),
  );
});

test('the Topic directory sorts accented names alphabetically', async () => {
  await withStore(start);
  await withStore(
    Effect.flatMap(ThreadStore, (store) =>
      store.executeAll([
        { ...create, topicId: 'z', name: 'Zebra' },
        { ...create, topicId: 'e', name: 'Éclair' },
        { ...create, topicId: 'a', name: 'Alpha' },
      ]),
    ),
  );
  expect((await withStore(read)).topics.map((topic) => topic.name)).toEqual([
    'Alpha',
    'Éclair',
    'Zebra',
  ]);
});

// ---- The owner's Topic (docs/thread-store.md, "The owner's choices")

const topicByOwner = Effect.flatMap(ThreadStore, (store) =>
  Effect.map(
    store.threadFiling({ agentName: agentId, threadId: 't1' }),
    (filing) => Option.getOrThrow(filing).topicByOwner,
  ),
);
const rebuild = Effect.flatMap(ThreadStore, (store) => store.rebuildProjections);

test('the owner’s move records the owner as its source and makes the Topic the owner’s, through a rebuild', async () => {
  await withStore(start);
  expect(await withStore(topicByOwner)).toBe(false);

  const stored = await withStore(
    Effect.flatMap(ThreadStore, (store) => store.executeAll([create, move])),
  );

  expect(stored.at(-1)?.event).toEqual({
    _tag: 'ThreadMoved',
    threadId: 't1',
    topicId: 'fleet',
    source: 'owner',
  });
  expect(await withStore(topicByOwner)).toBe(true);
  await withStore(rebuild);
  expect(await withStore(topicByOwner)).toBe(true);
});

test('the owner’s move to Unfiled counts as the owner’s choice', async () => {
  await withStore(start);
  await withStore(
    Effect.flatMap(ThreadStore, (store) =>
      store.executeAll([
        create,
        { ...move, source: 'agent' },
        { ...move, from: 'fleet', topicId: null },
      ]),
    ),
  );

  expect(await withStore(topicByOwner)).toBe(true);
});

test('a new Thread’s Topic and the Agent’s move are not the owner’s choice', async () => {
  await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.executeAll([
        { _tag: 'ConfigureAgent', agent },
        create,
        { _tag: 'OpenThread', agentName: agentId, threadId: 't1', topicId: 'fleet' },
        ...openTurn.slice(1),
      ]);
      const opened = (yield* store.events).find(({ event }) => event._tag === 'ThreadMoved');
      expect(opened?.event).toMatchObject({ source: 'new-thread' });
      expect(yield* topicByOwner).toBe(false);

      yield* store.execute({ ...move, from: 'fleet', topicId: null });
      yield* store.execute({ ...move, source: 'agent' });
      expect(yield* topicByOwner).toBe(false);
    }),
  );
});

test('removing a Topic leaves a Thread the owner filed there the owner’s, now Unfiled', async () => {
  await withStore(start);
  await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.executeAll([create, move]);
      const revision = (yield* read).topics[0].revision;
      yield* store.execute({ _tag: 'RemoveTopic', agentId, topicId: 'fleet', revision });
      const filing = Option.getOrThrow(
        yield* store.threadFiling({ agentName: agentId, threadId: 't1' }),
      );
      expect(filing).toMatchObject({ topicId: null, topicByOwner: true });
      yield* rebuild;
      expect(yield* topicByOwner).toBe(true);
    }),
  );
});

test('a refused Topic name leaves the Topics and the filing as they were', async () => {
  await withStore(start);
  await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.executeAll([create, { ...create, topicId: 'two', name: 'Second' }, move]);
      const before = yield* read;
      const revision = before.topics.find((topic) => topic.id === 'two')!.revision;
      const stored = (yield* store.events).length;
      for (const name of ['Fle\u200bet', 'ＦＬＥＥＴ', 'Un\u200bfiled', 'a\u0007b']) {
        for (const command of [
          { ...create, topicId: 'three', name },
          { _tag: 'RenameTopic', agentId, topicId: 'two', name, revision } as const,
        ]) {
          expect(yield* Effect.flip(store.execute(command))).toMatchObject({
            rule: 'InvalidTopic',
          });
        }
      }
      expect((yield* store.events).length).toBe(stored);
      expect(yield* read).toEqual(before);
    }),
  );
});
