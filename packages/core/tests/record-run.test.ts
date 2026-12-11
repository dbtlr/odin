import { EventType } from '@tanstack/ai';
import type { StreamChunk } from '@tanstack/ai';
import { fakeText } from '@tanstack/ai/testing';
import { Deferred, Effect, Fiber, Stream } from 'effect';
import { expect, test } from 'vite-plus/test';
import { startRun } from '../src/run.ts';
import { recordRun } from '../src/thread-store/record-run.ts';
import type { Command } from '../src/thread-store/decider.ts';
import { StoreError, ThreadStore } from '../src/thread-store/store.ts';
import type { ThreadMessage } from '../src/thread-store/store.ts';
import { agent, openTurn, tempStoreRunner } from './fixtures.ts';

const withStore = tempStoreRunner();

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
        chunks: startRun({
          agent,
          adapter: model,
          messages: [{ role: 'user', content: 'Hello?' }],
          threadId: 't1',
          runId: 'r1',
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
        recordRun({ runId: 'r1', chunks: Stream.fromIterable(truncatedReply) }),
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
    agent: () => Effect.die('unused'),
    thread: () => Effect.die('unused'),
    run: () => Effect.die('unused'),
    runningRun: () => Effect.die('unused'),
    runningRuns: Effect.die('unused'),
    threadMessages: () => Effect.die('unused'),
    events: Effect.die('unused'),
    rebuildProjections: Effect.die('unused'),
    subscribe: Effect.die('unused'),
  });
  const model = fakeText();
  model.setResponses([{ text: 'Hello from Odin.' }]);

  await Effect.runPromise(
    Stream.runDrain(
      recordRun({
        runId: 'r1',
        chunks: startRun({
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
      yield* Stream.runDrain(recordRun({ runId: 'r1', chunks: Stream.fromIterable(unfinished) }));
      return (yield* store.events).map(({ event }) => event).at(-1);
    }),
  );

  expect(result).toMatchObject({
    _tag: 'RunFailed',
    reason: "The model's stream ended before the Run finished.",
  });
});

/** A Thread's messages as the model sees them: role and text, in order. */
function conversation(messages: ReadonlyArray<ThreadMessage>) {
  return messages.map(({ role, text }) => ({ role, text }));
}
