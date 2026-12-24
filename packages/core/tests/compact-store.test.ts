import { Effect, Option } from 'effect';
import { expect, test } from 'vite-plus/test';
import { defaultPolicy } from '../src/policy.ts';
import type { Command } from '../src/thread-store/decider.ts';
import { recoverRuns } from '../src/thread-store/recovery.ts';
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

/** Ends Run r2 without a reply: by a failure, or by two restarts. */
const endings = {
  failed: Effect.flatMap(ThreadStore, (store) =>
    store.execute({ _tag: 'FailRun', runId: 'r2', reason: 'The model was unavailable.' }),
  ),
  'cut-off': Effect.forEach(['o2', 'o3'], (id) =>
    recoverRuns({ agent, inForce, newLiveOutputId: () => id, ownRuns: new Set() }),
  ),
};

test.each(['failed', 'cut-off'] as const)(
  'the chat view of a %s Run carries the brief it committed, and never an attempt that was interrupted',
  async (status) => {
    await withStore(
      Effect.gen(function* () {
        const store = yield* start;
        yield* store.endModelCall(end, [compact]);
        // A second attempt that the Run's end interrupts before it commits.
        yield* store.startModelCall({ ...call, id: 'c2' });
        yield* endings[status];
        const read = Effect.map(store.chatView(agent.name, 't1'), (view) => view.transcript.at(-1));
        const committed = { at: expect.any(String), summary: compact.summary, afterTools: 0 };
        const shown = yield* read;
        expect(shown).toMatchObject({ runId: 'r2', status, compactions: [committed] });
        yield* store.rebuildProjections;
        expect(yield* read).toEqual(shown);
      }),
    );
  },
);

test.each(['failed', 'cut-off'] as const)(
  'the chat view of a %s Run whose only Compaction was interrupted carries no brief',
  async (status) => {
    await withStore(
      Effect.gen(function* () {
        const store = yield* start;
        yield* endings[status];
        const shown = (yield* store.chatView(agent.name, 't1')).transcript.at(-1);
        expect(shown).toMatchObject({ runId: 'r2', status });
        expect(shown).not.toHaveProperty('compactions');
      }),
    );
  },
);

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

/** The commands that give `replyWithTool`'s call its result: the Policy allows it, it starts and returns. */
const callReturns = [
  {
    _tag: 'RecordPolicyTable',
    tableId: defaultPolicy.id,
    table: defaultPolicy.table,
    source: 'file',
  },
  {
    _tag: 'DecideToolCall',
    runId: 'r1',
    toolCallId: 'call',
    toolClass: 'read',
    principal: owner,
    outcome: 'allow',
    rule: { source: 'default', row: 'owner-read' },
    tableId: defaultPolicy.id,
    raisedForUnreadableRule: false,
  },
  {
    _tag: 'StartToolCall',
    runId: 'r1',
    step: 2,
    toolCallId: 'call',
    toolClass: 'read',
    principal: owner,
  },
  {
    _tag: 'EndToolCall',
    runId: 'r1',
    step: 3,
    toolCallId: 'call',
    outcome: 'returned',
    content: '{}',
    durationMs: 1,
  },
] as const satisfies ReadonlyArray<Command>;

test('a Compaction cannot split a tool exchange', async () => {
  await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.executeAll([
        { _tag: 'ConfigureAgent', agent },
        ...openTurn,
        replyWithTool,
        ...callReturns,
        { _tag: 'CompleteRun', runId: 'r1' },
        ...turn(2),
      ]);
      const [, reply, result] = yield* store.contextMessages('t1');
      expect(
        yield* Effect.flip(
          compactThread({
            ...compact,
            modelCallId: 'invalid1',
            through: reply.sequence,
            next: result.sequence,
          }),
        ),
      ).toMatchObject({ rule: 'InvalidCompaction' });
    }),
  );
});

test('a Run cannot complete with a tool call without a result, so a later Run compacts a whole exchange', async () => {
  await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.executeAll([{ _tag: 'ConfigureAgent', agent }, ...openTurn, replyWithTool]);
      const eventsBefore = (yield* store.events).length;
      const messagesBefore = yield* store.contextMessages('t1');

      // Rejected whole: no event is written and the projections stay as they were.
      expect(yield* Effect.flip(store.execute({ _tag: 'CompleteRun', runId: 'r1' }))).toMatchObject(
        { rule: 'ToolCallOpen' },
      );
      expect((yield* store.events).length).toBe(eventsBefore);
      expect(yield* store.contextMessages('t1')).toEqual(messagesBefore);

      yield* store.executeAll([...callReturns, { _tag: 'CompleteRun', runId: 'r1' }, ...turn(2)]);
      const [input, reply, result, next] = yield* store.contextMessages('t1');
      expect([input.role, reply.role, result.role]).toEqual(['user', 'assistant', 'tool']);
      const compacted = {
        ...compact,
        modelCallId: 'whole',
        through: result.sequence,
        next: next.sequence,
      };
      const [record] = yield* compactThread(compacted);
      expect(record?.event).toMatchObject({ _tag: 'ThreadCompacted', threadId: 't1' });
      expect(yield* store.workingBrief('t1')).toBe(compact.summary);

      // The log alone rebuilds a history in which every tool call has a result.
      yield* store.rebuildProjections;
      const rebuilt = yield* store.threadMessages('t1');
      const calls = rebuilt.flatMap(({ toolCalls }) => toolCalls.map(({ id }) => id));
      const results = rebuilt.flatMap(({ toolCallId }) =>
        toolCallId === null ? [] : [toolCallId],
      );
      expect(calls).toEqual(['call']);
      expect(results).toEqual(['call']);
      expect(yield* store.workingBrief('t1')).toBe(compact.summary);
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
