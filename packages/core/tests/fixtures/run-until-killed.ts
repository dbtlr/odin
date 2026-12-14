// Run by tests/recovery.test.ts in a child process: starts Run r1 on Thread t1
// in the Thread store at argv[2], records it through recordRun, prints
// "streaming" once the Run reaches the point that argv[3] names, and then
// waits for the parent to kill the process. The points:
//
// - reply (the default): a partial reply is in flight.
// - read-tool: the read tool lookup_word is running.
// - write-tool: the consequential tool send_note is running.
// - after-result: lookup_word returned, and the next Model call's partial reply is in flight.
import { EventType } from '@tanstack/ai';
import type { StreamChunk } from '@tanstack/ai';
import { Effect, Stream } from 'effect';
import { startRun } from '../../src/run.ts';
import { threadModelMessages } from '../../src/thread-store/model-messages.ts';
import { recordRun } from '../../src/thread-store/record-run.ts';
import { ThreadStore, threadStoreLayer } from '../../src/thread-store/store.ts';
import { toolRegistry } from '../../src/tools.ts';
import { scriptedCompletions } from './chat-completions.ts';
import { agent, modelSelection, openTurn } from './store-commands.ts';
import { allowConsequential, lookupWord, sendNote, toolCallIds } from './test-tools.ts';

const [file, point = 'reply'] = process.argv.slice(2);
if (file === undefined) {
  throw new Error('Name the Thread store file.');
}

// Stream.never holds no timer, so this keeps the process alive until it is killed.
setInterval(() => {}, 60_000);

const streaming = Effect.sync(() => process.stdout.write('streaming\n'));

const partialReply: ReadonlyArray<StreamChunk> = [
  { type: EventType.RUN_STARTED, threadId: 't1', runId: 'r1', timestamp: 0 },
  { type: EventType.TEXT_MESSAGE_START, messageId: 'm1', role: 'assistant', timestamp: 0 },
  { type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'm1', delta: 'An unfinished', timestamp: 0 },
];

/** The Run of `point`: its tools, the model's script, and when the Run has reached the point. */
function scenario() {
  switch (point) {
    case 'read-tool':
      return {
        tools: [lookupWord(() => streaming.pipe(Effect.andThen(Effect.never)))],
        replies: [
          { toolCalls: [{ id: 'call-1', name: 'lookup_word', arguments: '{"word":"Run"}' }] },
        ],
        reached: () => false,
      };
    case 'write-tool':
      return {
        tools: [sendNote(() => streaming.pipe(Effect.andThen(Effect.never)))],
        replies: [{ toolCalls: [{ id: 'call-1', name: 'send_note', arguments: '{"note":"hi"}' }] }],
        reached: () => false,
      };
    case 'after-result':
      return {
        tools: [lookupWord((word) => Effect.succeed({ word, found: true }))],
        replies: [
          { toolCalls: [{ id: 'call-1', name: 'lookup_word', arguments: '{"word":"Run"}' }] },
          { text: 'A Run is', hang: true },
        ],
        reached: (chunk: StreamChunk) => chunk.type === EventType.TEXT_MESSAGE_CONTENT,
      };
    default:
      return undefined;
  }
}

const program = Effect.gen(function* () {
  const store = yield* ThreadStore;
  yield* store.execute({ _tag: 'ConfigureAgent', agent });
  yield* store.executeAll(openTurn);
  const run = scenario();
  if (run === undefined) {
    return yield* recordRun({
      runId: 'r1',
      threadId: 't1',
      model: modelSelection,
      chunks: () => Stream.concat(Stream.fromIterable(partialReply), Stream.never),
    }).pipe(
      Stream.tap((chunk) =>
        chunk.type === EventType.TEXT_MESSAGE_CONTENT ? streaming : Effect.void,
      ),
      Stream.runDrain,
    );
  }
  const tools = toolRegistry(run.tools);
  const model = scriptedCompletions(run.replies);
  yield* recordRun({
    runId: 'r1',
    threadId: 't1',
    model: modelSelection,
    tools,
    policy: allowConsequential,
    newToolCallId: toolCallIds(),
    chunks: (wrapFetch) =>
      Stream.unwrap(
        Effect.map(threadModelMessages('t1'), (messages) =>
          startRun({
            agent,
            adapter: model.adapter,
            messages,
            threadId: 't1',
            runId: 'r1',
            tools,
            wrapFetch: model.wrapFetch(wrapFetch),
          }),
        ),
      ),
  }).pipe(
    Stream.tap((chunk) => (run.reached(chunk) ? streaming : Effect.void)),
    Stream.runDrain,
  );
});

await Effect.runPromise(program.pipe(Effect.provide(threadStoreLayer({ file }))));
