import { Effect, Option } from 'effect';
import { expect, test } from 'vite-plus/test';
import type { Command } from '../src/thread-store/decider.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { agent, inForce, modelSelection, openTurn, owner, tempStoreRunner } from './fixtures.ts';
import { compactionCall, compactThread } from './fixtures/compaction.ts';

const withStore = tempStoreRunner();

function turn(id: number): ReadonlyArray<Command> {
  const inputId = `i${id}`;
  return [
    {
      _tag: 'ReceiveInput',
      threadId: 't1',
      inputId,
      principal: owner,
      input: { kind: 'chat', text: `Question ${id}` },
    },
    { _tag: 'StartRun', threadId: 't1', runId: `r${id}`, inputId, inForce },
  ];
}

const compact = {
  _tag: 'CompactThread',
  runId: 'r2',
  through: 3,
  next: 6,
  summary: 'The owner said hello.',
  modelCallId: 'c1',
} as const;

const { start: call, end } = compactionCall(compact);
const start = Effect.gen(function* () {
  const store = yield* ThreadStore;
  yield* store.executeAll([
    { _tag: 'ConfigureAgent', agent },
    ...openTurn,
    { _tag: 'CompleteRun', runId: 'r1' },
    ...turn(2),
  ]);
  yield* store.startModelCall(call);
  return store;
});

test('Compaction commits its Model call and the new Context together and replays without a step', async () => {
  await withStore(
    Effect.gen(function* () {
      const store = yield* start;
      expect(yield* store.workingBrief('t1')).toBeNull();
      const [record] = yield* store.endModelCall(end, [compact]);
      expect(record?.event).toEqual({ ...compact, _tag: 'ThreadCompacted', threadId: 't1' });
      const check = Effect.gen(function* () {
        expect(yield* store.workingBrief('t1')).toBe(compact.summary);
        expect(yield* store.contextPointer('t1')).toEqual(Option.some(6));
        expect((yield* store.contextMessages('t1')).map((m) => m.text)).toEqual(['Question 2']);
        expect((yield* store.threadMessages('t1')).map((m) => m.text)).toEqual([
          'Hello?',
          'Question 2',
        ]);
        expect(yield* store.run('r2')).toMatchObject({ value: { lastStep: 0, status: 'running' } });
        expect(yield* store.modelCalls('r2')).toMatchObject([
          { purpose: 'compaction', outcome: 'finished', events: [record?.eventId] },
        ]);
      });
      yield* check;
      yield* store.rebuildProjections;
      yield* check;
    }),
  );
});

test('a Compaction must advance to the very next Input after its covered messages', async () => {
  await withStore(
    Effect.gen(function* () {
      const store = yield* start;
      // A queued Input does not make the current Run eligible for Compaction.
      const [queued] = yield* store.execute(turn(3)[0]);
      for (const invalid of [
        { through: 4 }, // RunStarted, not a message.
        { next: 5 }, // RunCompleted, not an Input.
        { through: 6, next: queued.sequence },
        { summary: '   ' },
      ]) {
        expect(
          yield* Effect.flip(store.endModelCall(end, [{ ...compact, ...invalid }])),
        ).toMatchObject({
          rule: 'InvalidCompaction',
        });
      }
      expect(yield* store.modelCalls('r2')).toMatchObject([{ outcome: null, events: [] }]);
      expect(yield* store.workingBrief('t1')).toBeNull();
      expect(yield* store.contextPointer('t1')).toEqual(Option.some(2));
      yield* store.endModelCall(end, [compact]);
      expect(yield* Effect.flip(compactThread({ ...compact, modelCallId: 'c2' }))).toMatchObject({
        rule: 'InvalidCompaction',
      });
    }),
  );
});

const replyWithTool = {
  _tag: 'RecordAssistantMessage',
  runId: 'r1',
  modelCallId: 'reply',
  step: 1,
  messageId: 'reply',
  text: '',
  toolCalls: [{ id: 'call', name: 'read', arguments: '{}' }],
} as const;

test('a Compaction cannot split a tool exchange or cover a Run with a missing result', async () => {
  await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.executeAll([
        { _tag: 'ConfigureAgent', agent },
        ...openTurn,
        replyWithTool,
        { _tag: 'CompleteRun', runId: 'r1' },
        ...turn(2),
      ]);
      expect(
        yield* Effect.flip(
          compactThread({ ...compact, modelCallId: 'invalid1', through: 3, next: 5 }),
        ),
      ).toMatchObject({
        rule: 'InvalidCompaction',
      });
      expect(
        yield* Effect.flip(
          compactThread({ ...compact, modelCallId: 'invalid2', through: 5, next: 7 }),
        ),
      ).toMatchObject({
        rule: 'InvalidCompaction',
      });
    }),
  );
});

test('successive Compactions cover failed and stopped Runs, including a closed tool exchange', async () => {
  await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.executeAll([
        { _tag: 'ConfigureAgent', agent },
        ...openTurn,
        replyWithTool,
        { _tag: 'FailRun', runId: 'r1', reason: 'Connection lost.' },
        ...turn(2),
        { _tag: 'StopRun', runId: 'r2', principal: owner },
        { _tag: 'OpenThread', threadId: 'another', agentName: agent.name },
        ...turn(3),
      ]);
      const [input, reply, result, stopped, current] = yield* store.contextMessages('t1');
      expect(input.role).toBe('user');
      expect(result.role).toBe('tool');
      const first = { ...compact, runId: 'r3', through: result.sequence, next: stopped.sequence };
      // A result cannot be retained separately or skipped on the way to an Input.
      for (const next of [result, stopped]) {
        expect(
          yield* Effect.flip(
            compactThread({
              ...first,
              modelCallId: 'invalid' + next.sequence,
              through: reply.sequence,
              next: next.sequence,
            }),
          ),
        ).toMatchObject({ rule: 'InvalidCompaction' });
      }
      yield* compactThread(first);
      yield* compactThread({
        ...first,
        modelCallId: 'c2',
        through: stopped.sequence,
        next: current.sequence,
        summary: 'New brief.',
      });
      expect(yield* Effect.flip(compactThread({ ...first, modelCallId: 'c3' }))).toMatchObject({
        rule: 'InvalidCompaction',
      });
      yield* store.rebuildProjections;
      expect(yield* store.contextMessages('t1')).toEqual([current]);
      expect(yield* store.workingBrief('t1')).toBe('New brief.');
      expect(yield* store.workingBrief('another')).toBeNull();
    }),
  );
});

test('only the successful end of the matching Compaction call can advance the pointer', async () => {
  await withStore(
    Effect.gen(function* () {
      const store = yield* start;
      yield* store.executeAll([
        { _tag: 'OpenThread', threadId: 't2', agentName: 'Odin' },
        {
          _tag: 'ReceiveInput',
          threadId: 't2',
          inputId: 'i3',
          principal: owner,
          input: { kind: 'chat', text: 'Other.' },
        },
        { _tag: 'StartRun', threadId: 't2', runId: 'r3', inputId: 'i3', inForce },
      ]);
      for (const target of [
        { id: 'reply', runId: 'r2', threadId: 't1', purpose: 'reply' },
        { id: 'other', runId: 'r3', threadId: 't2', purpose: 'compaction' },
      ] as const) {
        yield* store.startModelCall({
          ...target,
          step: 1,
          ...modelSelection,
          startedAt: '2026-12-17T12:00:00Z',
        });
      }
      const attempt = (id: string) =>
        store.endModelCall({ ...end, id }, [{ ...compact, modelCallId: id }]);
      for (const invalid of [
        store.execute(compact),
        store.endModelCall({ ...end, outcome: 'failed' }, [compact]),
        store.endModelCall({ ...end, outcome: 'stopped' }, [compact]),
        store.endModelCall(end, [{ ...compact, modelCallId: 'reply' }]),
        store.endModelCall(end, [{ ...compact, summary: 'A different answer.' }]),
        attempt('missing'),
        attempt('reply'),
        attempt('other'),
      ]) {
        expect(yield* Effect.flip(invalid)).toMatchObject({ rule: 'InvalidCompaction' });
      }
      expect(yield* store.workingBrief('t1')).toBeNull();
      expect(yield* store.contextPointer('t1')).toEqual(Option.some(2));
      expect((yield* store.events).some(({ event }) => event._tag === 'ThreadCompacted')).toBe(
        false,
      );
      yield* store.endModelCall({ ...end, outcome: 'failed' }, []);
      expect(yield* Effect.flip(attempt('c1'))).toMatchObject({ rule: 'InvalidCompaction' });
    }),
  );
});
