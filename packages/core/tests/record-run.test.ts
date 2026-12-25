import { EventType } from '@tanstack/ai';
import type { StreamChunk } from '@tanstack/ai';
import { fakeText } from '@tanstack/ai/testing';
import { Deferred, Effect, Fiber, Stream } from 'effect';
import { expect, test } from 'vite-plus/test';
import { startRun } from '../src/run.ts';
import { makeRunStop, recordRun } from '../src/thread-store/record-run.ts';
import type { Command } from '../src/thread-store/decider.ts';
import { StoreError, ThreadStore } from '../src/thread-store/store.ts';
import type { ThreadMessage } from '../src/thread-store/store.ts';
import { agent, modelSelection, openTurn, owner, tempStoreRunner } from './fixtures.ts';

const withStore = tempStoreRunner();

/** The store methods a stand-in store does not use. */
const unusedStore = {
  consolidations: {
    start: () => Effect.die('unused'),
    read: () => Effect.die('unused'),
    startBatch: () => Effect.die('unused'),
    finishBatch: () => Effect.die('unused'),
    batches: () => Effect.die('unused'),
    finish: () => Effect.die('unused'),
  },
  logins: {
    add: () => Effect.die('unused'),
    lastUsed: () => Effect.die('unused'),
    use: () => Effect.die('unused'),
    remove: () => Effect.die('unused'),
    count: Effect.die('unused'),
  },
  agent: () => Effect.die('unused'),
  chatView: () => Effect.die('unused'),
  thread: () => Effect.die('unused'),
  run: () => Effect.die('unused'),
  runningRun: () => Effect.die('unused'),
  runningRuns: Effect.die('unused'),
  policyTable: Effect.die('unused'),
  judgeVerdicts: () => Effect.die('unused'),
  approvals: () => Effect.die('unused'),
  approval: () => Effect.die('unused'),
  threadMessages: () => Effect.die('unused'),
  threadAttachments: () => Effect.succeed([]),
  returnedAttachmentReads: () => Effect.succeed([]),
  contextMessages: () => Effect.succeed([]),
  contextPointer: () => Effect.die('unused'),
  workingBrief: () => Effect.succeed(null),
  // A Run with no tool calls has none open when it starts or after a reply.
  openToolCalls: () => Effect.succeed([]),
  runPrincipal: () => Effect.die('unused'),
  threadFiling: () => Effect.die('unused'),
  recordContext: () => Effect.die('unused'),
  // A Run that has made no Model call is under its limit.
  modelCalls: () => Effect.succeed([]),
  contextRequest: () => Effect.die('unused'),
  ownerMessages: () => Effect.die('unused'),
  attachmentContent: () => Effect.die('unused'),
  searchHistory: () => Effect.die('unused'),
  readThreadHistory: () => Effect.die('unused'),
  listThreads: () => Effect.die('unused'),
  revision: Effect.die('unused'),
  sections: Effect.die('unused'),
  hostedId: Effect.die('unused'),
  events: Effect.die('unused'),
  rebuildProjections: Effect.die('unused'),
  subscribe: Effect.die('unused'),
  schedule: () => Effect.die('unused'),
  schedules: () => Effect.die('unused'),
  execution: () => Effect.die('unused'),
  executions: () => Effect.die('unused'),
  skippedFirings: () => Effect.die('unused'),
  activeExecutions: Effect.die('unused'),
  pendingReports: Effect.die('unused'),
  callers: Effect.die('unused'),
  callerByKey: () => Effect.die('unused'),
  directCalls: () => Effect.die('unused'),
  request: () => Effect.die('unused'),
  requests: () => Effect.die('unused'),
  runToolCalls: () => Effect.die('unused'),
  failureReason: () => Effect.die('unused'),
  pointerAt: () => Effect.die('unused'),
} as const;

/** Starts Run r1 on Thread t1, then streams a reply from the fake model through `recordRun`. */
function recordReply({
  responses,
  consume,
}: {
  readonly responses: Parameters<ReturnType<typeof fakeText>['setResponses']>[0];
  readonly consume: <A, E, R>(stream: Stream.Stream<A, E, R>) => Effect.Effect<unknown, E, R>;
}) {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    yield* store.execute({ _tag: 'ConfigureAgent', agent });
    yield* store.executeAll(openTurn);
    const model = fakeText();
    model.setResponses(responses);
    yield* consume(
      recordRun({
        runId: 'r1',
        threadId: 't1',
        model: modelSelection,
        chunks: (wrapFetch) =>
          startRun({
            agent,
            adapter: model,
            messages: [{ role: 'user', content: 'Hello?' }],
            threadId: 't1',
            runId: 'r1',
            wrapFetch,
          }),
      }),
    );
    return {
      run: yield* store.run('r1'),
      messages: conversation(yield* store.threadMessages('t1')),
      log: (yield* store.events).map(({ event }) => event),
    };
  });
}

test('a finished Run records the whole reply once and completes', async () => {
  const result = await withStore(
    recordReply({ responses: [{ text: 'Hello from Odin.' }], consume: Stream.runDrain }),
  );

  expect(result.messages).toEqual([
    { role: 'user', text: 'Hello?' },
    { role: 'assistant', text: 'Hello from Odin.' },
  ]);
  expect(result.run).toMatchObject({ value: { status: 'completed' } });
  expect(result.log.filter(({ _tag }) => _tag === 'AssistantMessageRecorded')).toHaveLength(1);
});

test('a model error fails the Run with its message and records no reply', async () => {
  const result = await withStore(
    recordReply({ responses: [{ error: 'model unavailable' }], consume: Stream.runDrain }),
  );

  expect(result.messages).toEqual([{ role: 'user', text: 'Hello?' }]);
  expect(result.log.at(-1)).toMatchObject({ _tag: 'RunFailed', reason: 'model unavailable' });
});

test('an interrupted Run fails and stores no partial reply', async () => {
  const result = await withStore(
    recordReply({
      responses: [{ text: 'Hello from Odin.' }],
      // Reads the first chunk, then interrupts the reading fiber.
      consume: (stream) =>
        Effect.gen(function* () {
          const firstChunk = yield* Deferred.make<void>();
          const reader = yield* stream.pipe(
            Stream.tap(() => Deferred.succeed(firstChunk, undefined)),
            Stream.runDrain,
            Effect.forkChild,
          );
          yield* Deferred.await(firstChunk);
          yield* Fiber.interrupt(reader);
        }),
    }),
  );

  expect(result.messages).toEqual([{ role: 'user', text: 'Hello?' }]);
  expect(result.log.at(-1)).toMatchObject({
    _tag: 'RunFailed',
    reason: 'The Run was interrupted before it finished.',
  });
});

/** A Run's chunks as the OpenAI-compatible adapter emits them when the model's response closes early. */
const truncatedReply: ReadonlyArray<StreamChunk> = [
  { type: EventType.RUN_STARTED, threadId: 't1', runId: 'r1', timestamp: 0 },
  { type: EventType.TEXT_MESSAGE_START, messageId: 'm1', role: 'assistant', timestamp: 0 },
  { type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'm1', delta: 'An unfinished', timestamp: 0 },
  { type: EventType.TEXT_MESSAGE_END, messageId: 'm1', timestamp: 0 },
  { type: EventType.RUN_ERROR, message: 'The stream ended without a finish reason.', timestamp: 0 },
];

test('a message that ends just before a Run error is not stored', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.executeAll(openTurn);
      yield* Stream.runDrain(
        recordRun({
          runId: 'r1',
          threadId: 't1',
          model: modelSelection,
          chunks: () => Stream.fromIterable(truncatedReply),
        }),
      );
      return {
        messages: conversation(yield* store.threadMessages('t1')),
        run: yield* store.run('r1'),
      };
    }),
  );

  expect(result.messages).toEqual([{ role: 'user', text: 'Hello?' }]);
  expect(result.run).toMatchObject({ value: { status: 'failed' } });
});

test('a Run whose outcome cannot be recorded is recorded as failed', async () => {
  const executed: Array<ReadonlyArray<Command>> = [];
  // A store whose first write of a Run's completion fails, as SQLite does when
  // another process holds the write lock past its busy timeout.
  const store = ThreadStore.of({
    execute: (command) => store.executeAll([command]),
    startModelCall: () => Effect.void,
    endModelCall: (_call, commands) => store.executeAll(commands),
    executeAll: (commands) =>
      Effect.suspend(() => {
        const completes = commands.some(({ _tag }) => _tag === 'CompleteRun');
        if (
          completes &&
          !executed.some((batch) => batch.some(({ _tag }) => _tag === 'CompleteRun'))
        ) {
          executed.push(commands);
          return Effect.fail(new StoreError({ message: 'database is locked' }));
        }
        executed.push(commands);
        return Effect.succeed([]);
      }),
    ...unusedStore,
  });
  const model = fakeText();
  model.setResponses([{ text: 'Hello from Odin.' }]);

  await Effect.runPromise(
    Stream.runDrain(
      recordRun({
        runId: 'r1',
        threadId: 't1',
        model: modelSelection,
        chunks: () =>
          startRun({
            agent,
            adapter: model,
            messages: [{ role: 'user', content: 'Hello?' }],
            threadId: 't1',
            runId: 'r1',
          }),
      }),
    ).pipe(Effect.ignore, Effect.provideService(ThreadStore, store)),
  );

  expect(executed.at(-1)).toEqual([{ _tag: 'FailRun', runId: 'r1', reason: 'database is locked' }]);
});

test('a stream that ends before the model finishes fails the Run with that reason', async () => {
  const unfinished = truncatedReply.slice(0, 3);

  const result = await withStore(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      yield* store.execute({ _tag: 'ConfigureAgent', agent });
      yield* store.executeAll(openTurn);
      yield* Stream.runDrain(
        recordRun({
          runId: 'r1',
          threadId: 't1',
          model: modelSelection,
          chunks: () => Stream.fromIterable(unfinished),
        }),
      );
      return (yield* store.events).map(({ event }) => event).at(-1);
    }),
  );

  expect(result).toMatchObject({
    _tag: 'RunFailed',
    reason: "The model's stream ended before the Run finished.",
  });
});

/**
 * Records Run r1 from `chunks` followed by a model that never answers again,
 * and stops it `stopCount` times at once once `stopAfter` chunks have passed
 * through. Reports what each stop answered, what the store holds, what a
 * client read, and whether the model stream was interrupted.
 */
function stopReply({
  chunks,
  stopAfter,
  stopCount = 1,
}: {
  readonly chunks: ReadonlyArray<StreamChunk>;
  readonly stopAfter: number;
  readonly stopCount?: number;
}) {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    yield* store.execute({ _tag: 'ConfigureAgent', agent });
    yield* store.executeAll(openTurn);
    let modelInterrupted = false;
    const model = Stream.fromIterable(chunks).pipe(
      Stream.concat(Stream.never),
      Stream.onExit(() =>
        Effect.sync(() => {
          modelInterrupted = true;
        }),
      ),
    );
    const stop = yield* makeRunStop;
    const seen = yield* Deferred.make<void>();
    let count = 0;
    const reader = yield* recordRun({
      runId: 'r1',
      threadId: 't1',
      model: modelSelection,
      chunks: () => model,
      stop,
    }).pipe(
      Stream.tap(() => {
        count += 1;
        return count >= stopAfter ? Deferred.succeed(seen, undefined) : Effect.void;
      }),
      Stream.runCollect,
      Effect.forkChild,
    );
    if (stopAfter > 0) {
      yield* Deferred.await(seen);
    }
    const stops = yield* Effect.all(
      Array.from({ length: stopCount }, () => stop.stop(owner)),
      { concurrency: 'unbounded' },
    );
    const read = yield* Fiber.join(reader);
    return {
      stops,
      modelInterrupted,
      read: [...read],
      run: yield* store.run('r1'),
      messages: conversation(yield* store.threadMessages('t1')),
      log: (yield* store.events).map(({ event }) => event),
    };
  });
}

const partialReply: ReadonlyArray<StreamChunk> = truncatedReply.slice(0, 3);

test('a stopped Run records its reply so far and who stopped it', async () => {
  const result = await withStore(stopReply({ chunks: partialReply, stopAfter: 3 }));

  expect(result.stops).toEqual([{ tookHold: true, status: 'stopped' }]);
  expect(result.modelInterrupted).toBe(true);
  expect(result.run).toMatchObject({ value: { status: 'stopped' } });
  expect(result.messages).toEqual([
    { role: 'user', text: 'Hello?' },
    { role: 'assistant', text: 'An unfinished' },
  ]);
  expect(result.log.at(-1)).toEqual({
    _tag: 'RunStopped',
    threadId: 't1',
    runId: 'r1',
    principal: owner,
  });
  expect(result.read.at(-1)).toMatchObject({
    type: EventType.RUN_ERROR,
    message: 'The owner stopped the Run.',
  });
});

test('a Run stopped before the model answers records Run stopped alone', async () => {
  const result = await withStore(stopReply({ chunks: [], stopAfter: 0 }));

  expect(result.stops).toEqual([{ tookHold: true, status: 'stopped' }]);
  expect(result.modelInterrupted).toBe(true);
  expect(result.messages).toEqual([{ role: 'user', text: 'Hello?' }]);
  expect(result.log.at(-1)).toMatchObject({ _tag: 'RunStopped', runId: 'r1' });
});

test('of two stops at once, only one takes hold, and the other learns the Run had stopped', async () => {
  const result = await withStore(stopReply({ chunks: partialReply, stopAfter: 3, stopCount: 2 }));

  expect(result.stops).toEqual([
    { tookHold: true, status: 'stopped' },
    { tookHold: false, status: 'stopped' },
  ]);
  expect(result.log.filter(({ _tag }) => _tag === 'RunStopped')).toHaveLength(1);
});

test('stopping a Run that has completed changes nothing and reports that it completed', async () => {
  const finished: ReadonlyArray<StreamChunk> = [
    ...partialReply,
    { type: EventType.TEXT_MESSAGE_END, messageId: 'm1', timestamp: 0 },
    { type: EventType.RUN_FINISHED, threadId: 't1', runId: 'r1', timestamp: 0 },
  ];

  const result = await withStore(stopReply({ chunks: finished, stopAfter: finished.length }));

  expect(result.stops).toEqual([{ tookHold: false, status: 'completed' }]);
  expect(result.log.at(-1)).toMatchObject({ _tag: 'RunCompleted', runId: 'r1' });
  expect(result.messages.at(-1)).toEqual({ role: 'assistant', text: 'An unfinished' });
  expect(result.read.at(-1)).toMatchObject({ type: EventType.RUN_FINISHED });
});

test('a stop that cannot be recorded fails the Run, and the stop reports why', async () => {
  const executed: Array<ReadonlyArray<Command>> = [];
  // A store that cannot write Run stopped, as when the database is locked.
  const store = ThreadStore.of({
    execute: (command) => store.executeAll([command]),
    startModelCall: () => Effect.void,
    endModelCall: (_call, commands) => store.executeAll(commands),
    executeAll: (commands) =>
      Effect.suspend(() => {
        executed.push(commands);
        return commands.some(({ _tag }) => _tag === 'StopRun')
          ? Effect.fail(new StoreError({ message: 'database is locked' }))
          : Effect.succeed([]);
      }),
    ...unusedStore,
  });

  const result = await Effect.runPromise(
    Effect.gen(function* () {
      const stop = yield* makeRunStop;
      const reader = yield* recordRun({
        runId: 'r1',
        threadId: 't1',
        model: modelSelection,
        chunks: () => Stream.concat(Stream.fromIterable(partialReply), Stream.never),
        stop,
      }).pipe(Stream.runDrain, Effect.forkChild);
      const stopped = yield* Effect.flip(stop.stop(owner));
      yield* Fiber.await(reader);
      return stopped;
    }).pipe(Effect.provideService(ThreadStore, store)),
  );

  expect(result).toMatchObject({ _tag: 'StoreError', message: 'database is locked' });
  expect(executed.at(-1)).toEqual([{ _tag: 'FailRun', runId: 'r1', reason: 'database is locked' }]);
});

/** A Thread's messages as the model sees them: role and text, in order. */
function conversation(messages: ReadonlyArray<ThreadMessage>) {
  return messages.map(({ role, text }) => ({ role, text }));
}

/** A finished reply with the usage and finish reason the model reported. */
const finishedReply: ReadonlyArray<StreamChunk> = [
  ...truncatedReply.slice(0, 4),
  {
    type: EventType.RUN_FINISHED,
    threadId: 't1',
    runId: 'r1',
    finishReason: 'stop',
    usage: { promptTokens: 12, completionTokens: 3, totalTokens: 15 },
    timestamp: 0,
  },
];

test('the reply commits with its Model call end in its own transaction, ahead of Run completed', async () => {
  const writes: Array<string> = [];
  const store = ThreadStore.of({
    execute: (command) => store.executeAll([command]),
    executeAll: (commands) =>
      Effect.sync(() => {
        writes.push(`executeAll ${commands.map(({ _tag }) => _tag).join(',')}`);
        return [];
      }),
    startModelCall: (call) => Effect.sync(() => void writes.push(`start step ${call.step}`)),
    endModelCall: (call, commands) =>
      Effect.sync(() => {
        writes.push(`end ${call.outcome} ${commands.map(({ _tag }) => _tag).join(',')}`);
        return [];
      }),
    ...unusedStore,
  });

  await Effect.runPromise(
    Stream.runDrain(
      recordRun({
        runId: 'r1',
        threadId: 't1',
        model: modelSelection,
        chunks: () => Stream.fromIterable(finishedReply),
      }),
    ).pipe(Effect.provideService(ThreadStore, store)),
  );

  expect(writes).toEqual([
    'start step 1',
    'end finished RecordAssistantMessage',
    'executeAll CompleteRun',
  ]);
});

/** Records Run r1 from literal chunks as step `step`, and reads back its Model calls and log. */
function recordChunks(chunks: ReadonlyArray<StreamChunk>, step = 1) {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    yield* store.execute({ _tag: 'ConfigureAgent', agent });
    yield* store.executeAll(openTurn);
    yield* Stream.runDrain(
      recordRun({
        runId: 'r1',
        threadId: 't1',
        step,
        model: modelSelection,
        chunks: () => Stream.fromIterable(chunks),
      }),
    );
    return { calls: yield* store.modelCalls('r1'), log: yield* store.events };
  });
}

test('a finished Model call records its step, model, timing, usage, finish reason, response and the reply it produced', async () => {
  const { calls, log } = await withStore(recordChunks(finishedReply));
  const reply = log.find(({ event }) => event._tag === 'AssistantMessageRecorded');

  expect(calls).toEqual([
    {
      id: expect.any(String),
      runId: 'r1',
      threadId: 't1',
      step: 1,
      purpose: 'reply',
      provider: 'Default',
      model: 'test-model',
      parameters: null,
      startedAt: expect.any(String),
      endedAt: expect.any(String),
      outcome: 'finished',
      firstChunkMs: expect.any(Number),
      usage: { promptTokens: 12, completionTokens: 3, totalTokens: 15 },
      finishReason: 'stop',
      error: null,
      response: [{ messageId: 'm1', text: 'An unfinished' }],
      events: [reply?.eventId],
    },
  ]);
  expect(reply?.event).toMatchObject({ step: 1, modelCallId: calls[0]?.id });
});

test('a Model call that errors records its error and produces no history event', async () => {
  const { calls } = await withStore(recordChunks(truncatedReply));

  expect(calls).toMatchObject([
    {
      outcome: 'failed',
      error: 'The stream ended without a finish reason.',
      finishReason: null,
      events: [],
    },
  ]);
});

test('a stopped Model call records the text so far as its response and the reply it produced', async () => {
  const result = await withStore(
    Effect.gen(function* () {
      yield* stopReply({ chunks: partialReply, stopAfter: 3 });
      const store = yield* ThreadStore;
      return { calls: yield* store.modelCalls('r1'), log: yield* store.events };
    }),
  );
  const reply = result.log.find(({ event }) => event._tag === 'AssistantMessageRecorded');

  expect(result.calls).toMatchObject([
    {
      outcome: 'stopped',
      response: [{ messageId: 'm1', text: 'An unfinished' }],
      events: [reply?.eventId],
    },
  ]);
});
