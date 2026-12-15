import { Effect } from 'effect';
import { expect, test } from 'vite-plus/test';
import type { Command } from '../src/thread-store/decider.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { agent, inForce, openTurn, owner, tempStoreRunner } from './fixtures.ts';

const withStore = tempStoreRunner();
const agentId = agent.name;
const settle = { _tag: 'SettleThread', agentId, threadId: 't1' } as const;
const giveBack = { _tag: 'ReturnThread', agentId, threadId: 't1' } as const;
const create = { _tag: 'CreateTopic', agentId, topicId: 'fleet', name: 'Fleet' } as const;
const read = Effect.flatMap(ThreadStore, (store) => store.chatView(agentId, 't1'));
const start = Effect.flatMap(ThreadStore, (store) =>
  store.executeAll([{ _tag: 'ConfigureAgent', agent }, ...openTurn]),
);
const ending = (command: Command) => Effect.flatMap(ThreadStore, (store) => store.execute(command));

test('settling records the event time, and returning clears it', async () => {
  await withStore(start);
  await withStore(ending({ _tag: 'CompleteRun', runId: 'r1' }));
  expect((await withStore(read)).threads[0]?.settledAt).toBeNull();
  const [stored] = await withStore(ending(settle));
  expect((await withStore(read)).threads[0]?.settledAt).toBe(stored?.recordedAt);
  expect(await withStore(ending(settle))).toEqual([]);
  await withStore(ending(giveBack));
  expect((await withStore(read)).threads[0]?.settledAt).toBeNull();
  expect(await withStore(ending(giveBack))).toEqual([]);
});

test.each([
  ['completes', { _tag: 'CompleteRun', runId: 'r1' }],
  ['is stopped', { _tag: 'StopRun', runId: 'r1', principal: owner }],
  ['fails', { _tag: 'FailRun', runId: 'r1', reason: 'boom' }],
] as const)('settle is rejected while a Run is running and accepted once it %s', async (_, end) => {
  await withStore(start);
  expect(await withStore(Effect.flip(ending(settle)))).toMatchObject({ rule: 'ThreadRunning' });
  await withStore(ending(end));
  await withStore(ending(settle));
  expect((await withStore(read)).threads[0]?.settledAt).toEqual(expect.any(String));
});

test('settling and returning leave filing, activity, messages and revisions alone', async () => {
  await withStore(start);
  await withStore(ending({ _tag: 'CompleteRun', runId: 'r1' }));
  await withStore(
    Effect.flatMap(ThreadStore, (store) =>
      store.executeAll([
        create,
        { _tag: 'SetThreadPin', agentId, threadId: 't1', pinned: true },
        {
          _tag: 'MoveThread',
          agentId,
          threadId: 't1',
          from: null,
          topicId: 'fleet',
          source: 'owner',
        },
      ]),
    ),
  );
  const before = await withStore(read);
  const messages = Effect.flatMap(ThreadStore, (store) => store.threadMessages('t1'));
  const messagesBefore = await withStore(messages);
  await withStore(ending(settle));
  const settled = await withStore(read);
  expect(settled.threads).toEqual([{ ...before.threads[0], settledAt: expect.any(String) }]);
  expect(settled.topics).toEqual(before.topics);
  expect(settled.transcript).toEqual(before.transcript);
  expect(await withStore(messages)).toEqual(messagesBefore);
  await withStore(Effect.flatMap(ThreadStore, (store) => store.rebuildProjections));
  expect(await withStore(read)).toEqual(settled);
  await withStore(ending(giveBack));
  expect(await withStore(read)).toEqual(before);
});

test('an Input on a settled Thread returns it in the same transaction, and a rejection does not', async () => {
  await withStore(start);
  await withStore(ending({ _tag: 'CompleteRun', runId: 'r1' }));
  await withStore(ending(settle));
  const input = {
    _tag: 'ReceiveInput',
    threadId: 't1',
    inputId: 'i2',
    principal: owner,
    input: { kind: 'chat', text: 'Again' },
  } as const;
  const rejected = await withStore(
    Effect.flip(
      Effect.flatMap(ThreadStore, (store) =>
        store.executeAll([
          input,
          { _tag: 'StartRun', threadId: 't1', runId: 'r1', inputId: 'i2', inForce },
        ]),
      ),
    ),
  );
  expect(rejected).toMatchObject({ rule: 'RunExists' });
  expect((await withStore(read)).threads[0]?.settledAt).toEqual(expect.any(String));
  const stored = await withStore(
    Effect.flatMap(ThreadStore, (store) =>
      store.executeAll([
        input,
        { _tag: 'StartRun', threadId: 't1', runId: 'r2', inputId: 'i2', inForce },
      ]),
    ),
  );
  expect(stored.map(({ event }) => event._tag)).toEqual([
    'InputReceived',
    'ThreadReturned',
    'RunStarted',
  ]);
  expect((await withStore(read)).threads[0]?.settledAt).toBeNull();
});
