import type { FetchWrapper } from '@tanstack/ai';
import { Deferred, Effect, Fiber, Option, Stream } from 'effect';
import { expect, test } from 'vite-plus/test';
import { configuredCompaction } from '../src/compaction.ts';
import { startRun } from '../src/run.ts';
import { replyContext } from '../src/thread-store/model-messages.ts';
import { makeRunStop, recordRun } from '../src/thread-store/record-run.ts';
import { ThreadStore } from '../src/thread-store/store.ts';
import { agent, modelSelection, openTurn, owner, tempStoreRunner } from './fixtures.ts';
import { scriptedCompletions } from './fixtures/chat-completions.ts';
import { turn } from './fixtures/history.ts';

const withStore = tempStoreRunner();
const partial = 'Partial observations from the provider.';

/** A provider answer that sends `text` as one delta, then holds the response open. */
function holdAfter(text: string | undefined, held: Deferred.Deferred<void>): FetchWrapper {
  return () => async () => {
    let first = true;
    const delta = {
      id: 'draft',
      object: 'chat.completion.chunk',
      model: 'test-model',
      choices: [
        { index: 0, delta: { role: 'assistant', content: text ?? '' }, finish_reason: null },
      ],
    };
    return new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          if (first && text !== undefined) {
            first = false;
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(delta)}\n\n`));
            return;
          }
          // The stream has asked for more: the delta, if any, was consumed.
          Effect.runSync(Deferred.succeed(held, undefined));
          return new Promise(() => {});
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  };
}

/** Starts a Run that must compact, stops it while the brief streams, and reports what was kept. */
function stopCompaction(text: string | undefined) {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    const stop = yield* makeRunStop;
    yield* store.executeAll([
      { _tag: 'ConfigureAgent', agent },
      ...turn({ thread: 't1', n: 1, said: 'Old question', replied: 'content. '.repeat(4500) }),
      ...openTurn,
    ]);
    const before = yield* replyContext('t1');
    const held = yield* Deferred.make<void>();
    const compaction = configuredCompaction({
      config: { agent, compaction: { windows: [{ ...modelSelection, tokens: 12_000 }] } },
      agent,
      provider: 'Default',
      env: { TEST_KEY: 'test' },
    });
    const replyModel = scriptedCompletions([{ text: 'Done.' }]);
    const running = yield* Stream.runDrain(
      recordRun({
        runId: 'r1',
        threadId: 't1',
        model: modelSelection,
        stop,
        compaction: {
          ...compaction,
          instructions: agent.instructions,
          summarize: (history, record, hearing) =>
            compaction.summarize(history, (base) => record(holdAfter(text, held)(base)), hearing),
        },
        chunks: (record, messages) =>
          startRun({
            agent,
            adapter: replyModel.adapter,
            threadId: 't1',
            runId: 'r1',
            messages,
            wrapFetch: replyModel.wrapFetch(record),
          }),
      }),
    ).pipe(Effect.forkChild);
    yield* Deferred.await(held);
    // Let the adapter hand the delta to the collector before stopping.
    yield* Effect.sleep(100);
    yield* stop.stop(owner);
    yield* Fiber.join(running);
    const calls = yield* store.modelCalls('r1');
    const [call] = calls;
    return {
      store,
      before,
      calls,
      call,
      hasContext: Option.isSome(yield* store.contextRequest(call.id)),
      after: yield* replyContext('t1'),
      replyRequests: replyModel.state.requests,
    };
  });
}

test('a stopped Compaction call keeps the text and first-chunk timing it received, and its Context', async () => {
  await withStore(
    Effect.gen(function* () {
      const kept = yield* stopCompaction(partial);
      expect(kept.call).toMatchObject({ purpose: 'compaction', outcome: 'stopped' });
      expect((kept.call.response ?? []).map((m) => m.text).join('')).toBe(partial);
      expect(kept.call.firstChunkMs).toBeGreaterThanOrEqual(0);
      expect(kept.hasContext).toBe(true);
    }),
  );
});

test('a stopped Compaction publishes no working brief and does not advance the context pointer', async () => {
  await withStore(
    Effect.gen(function* () {
      const kept = yield* stopCompaction(partial);
      expect(yield* kept.store.workingBrief('t1')).toBeNull();
      expect(kept.after.summary).toBeNull();
      expect(kept.after.messages).toEqual(kept.before.messages);
    }),
  );
});

test('stopping Compaction before its first delta records no output and no timing', async () => {
  await withStore(
    Effect.gen(function* () {
      const kept = yield* stopCompaction(undefined);
      expect(kept.call).toMatchObject({ outcome: 'stopped', response: [], firstChunkMs: null });
      expect(kept.hasContext).toBe(true);
    }),
  );
});

test('no reply starts after a stopped Compaction', async () => {
  await withStore(
    Effect.gen(function* () {
      const kept = yield* stopCompaction(partial);
      expect(kept.calls.map((c) => c.purpose)).toEqual(['compaction']);
      expect(kept.replyRequests).toBe(0);
      expect(kept.after.history.filter((row) => row.role === 'assistant').length).toBe(
        kept.before.history.filter((row) => row.role === 'assistant').length,
      );
    }),
  );
});
