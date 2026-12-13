import { Effect } from 'effect';
import { expect, test } from 'vite-plus/test';
import { ThreadStore } from '../src/thread-store/store.ts';
import { agent, openTurn, tempStoreRunner } from './fixtures.ts';

const withStore = tempStoreRunner();
const agentId = agent.name;
const create = { _tag: 'CreateTopic', agentId, topicId: 'fleet', name: ' Fleet ' } as const;
const pin = { _tag: 'SetThreadPin', agentId, threadId: 't1', pinned: true } as const;
const move = { _tag: 'MoveThread', agentId, threadId: 't1', from: null, topicId: 'fleet' } as const;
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
  expect(filed.topics).toEqual([{ id: 'fleet', name: 'Fleet', revision: expect.any(String) }]);
  expect(filed.threads).toEqual([{ ...old.threads[0], topicId: 'fleet', pinned: true }]);
  expect(filed.transcript).toEqual(old.transcript);
  await withStore(Effect.flatMap(ThreadStore, (store) => store.rebuildProjections));
  expect(await withStore(read)).toEqual(filed);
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
