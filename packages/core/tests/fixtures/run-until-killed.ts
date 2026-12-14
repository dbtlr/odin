// Run by tests/recovery.test.ts in a child process: starts Run r1 on Thread t1
// in the Thread store at argv[2], streams part of a reply through recordRun,
// prints "streaming" once the partial reply is in flight, and then waits for
// the parent to kill the process.
import { EventType } from '@tanstack/ai';
import type { StreamChunk } from '@tanstack/ai';
import { Effect, Stream } from 'effect';
import { recordRun } from '../../src/thread-store/record-run.ts';
import { ThreadStore, threadStoreLayer } from '../../src/thread-store/store.ts';
import { agent, modelSelection, openTurn } from './store-commands.ts';

const file = process.argv[2];
if (file === undefined) {
  throw new Error('Name the Thread store file.');
}

// Stream.never holds no timer, so this keeps the process alive until it is killed.
setInterval(() => {}, 60_000);

const partialReply: ReadonlyArray<StreamChunk> = [
  { type: EventType.RUN_STARTED, threadId: 't1', runId: 'r1', timestamp: 0 },
  { type: EventType.TEXT_MESSAGE_START, messageId: 'm1', role: 'assistant', timestamp: 0 },
  { type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'm1', delta: 'An unfinished', timestamp: 0 },
];

const program = Effect.gen(function* () {
  const store = yield* ThreadStore;
  yield* store.execute({ _tag: 'ConfigureAgent', agent });
  yield* store.executeAll(openTurn);
  yield* recordRun({
    runId: 'r1',
    threadId: 't1',
    model: modelSelection,
    chunks: () => Stream.concat(Stream.fromIterable(partialReply), Stream.never),
  }).pipe(
    Stream.tap((chunk) =>
      chunk.type === EventType.TEXT_MESSAGE_CONTENT
        ? Effect.sync(() => process.stdout.write('streaming\n'))
        : Effect.void,
    ),
    Stream.runDrain,
  );
});

await Effect.runPromise(program.pipe(Effect.provide(threadStoreLayer({ file }))));
