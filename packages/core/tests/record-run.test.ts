import { fakeText } from '@tanstack/ai/testing';
import { Effect, Stream } from 'effect';
import { expect, test } from 'vite-plus/test';
import { startRun } from '../src/run.ts';
import { recordRun } from '../src/thread-store/record-run.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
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
      messages: yield* store.threadMessages('t1'),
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

test('a client that stops reading fails the Run and stores no partial reply', async () => {
  const result = await withStore(
    recordReply({
      responses: [{ text: 'Hello from Odin.' }],
      // Reads the first chunk only, as a client that disconnects does.
      consume: (stream) => Stream.runDrain(Stream.take(stream, 1)),
    }),
  );

  expect(result.messages).toEqual([{ role: 'user', text: 'Hello?' }]);
  expect(result.log.at(-1)).toMatchObject({
    _tag: 'RunFailed',
    reason: 'The client disconnected before the Run finished.',
  });
});
