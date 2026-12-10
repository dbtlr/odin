import type { StreamChunk } from '@tanstack/ai';
import type { AIError } from '@tanstack/ai-effect';
import { Cause, Effect, Exit, Ref, Stream } from 'effect';
import type { CommandRejected } from './decider.ts';
import { ThreadStore } from './store.ts';
import type { StoreError } from './store.ts';

// The edge between TanStack AI's stream chunks and Odin's events (ADR-0002):
// chunks pass through to the client unchanged, and only complete pieces are
// recorded (ADR-0005). Text deltas are never stored.

const disconnected = 'The client disconnected before the Run finished.';

/** Where a Run's recording stands: the text of each unfinished message, and whether the Run has ended. */
interface Recording {
  readonly drafts: ReadonlyMap<string, string>;
  readonly ended: boolean;
}

/**
 * Passes a Run's chunks through and records it in the Thread store: each
 * finished message, then Run completed or Run failed. A Run whose stream stops
 * before the model finishes, such as when the client disconnects, is recorded
 * as failed, and its unfinished message is dropped.
 */
export function recordRun({
  runId,
  chunks,
}: {
  readonly runId: string;
  readonly chunks: Stream.Stream<StreamChunk, AIError>;
}): Stream.Stream<StreamChunk, AIError | StoreError | CommandRejected, ThreadStore> {
  return Stream.unwrap(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const recording = yield* Ref.make<Recording>({ drafts: new Map(), ended: false });

      const recordMessage = (messageId: string) =>
        Effect.gen(function* () {
          const { drafts } = yield* Ref.get(recording);
          const text = drafts.get(messageId);
          yield* Ref.update(recording, (state) => ({
            ...state,
            drafts: without(state.drafts, messageId),
          }));
          if (text !== undefined && text !== '') {
            yield* store.execute({ _tag: 'RecordAssistantMessage', runId, messageId, text });
          }
        });

      const end = (outcome: { readonly failed: string } | 'completed') =>
        Effect.gen(function* () {
          yield* Ref.update(recording, (state) => ({ ...state, ended: true }));
          yield* store.execute(
            outcome === 'completed'
              ? { _tag: 'CompleteRun', runId }
              : { _tag: 'FailRun', runId, reason: outcome.failed },
          );
        });

      const record = (chunk: StreamChunk): Effect.Effect<void, StoreError | CommandRejected> => {
        switch (chunk.type) {
          case 'TEXT_MESSAGE_CONTENT':
            return Ref.update(recording, (state) => ({
              ...state,
              drafts: new Map(state.drafts).set(
                chunk.messageId,
                (state.drafts.get(chunk.messageId) ?? '') + chunk.delta,
              ),
            }));
          case 'TEXT_MESSAGE_END':
            return recordMessage(chunk.messageId);
          case 'RUN_FINISHED':
            return Effect.gen(function* () {
              const { drafts } = yield* Ref.get(recording);
              yield* Effect.forEach(drafts.keys(), recordMessage, { discard: true });
              yield* end('completed');
            });
          case 'RUN_ERROR':
            return end({ failed: chunk.message });
          default:
            return Effect.void;
        }
      };

      // Records a failure for a stream that stopped before the Run ended.
      const onStop = <E>(exit: Exit.Exit<unknown, E>): Effect.Effect<void> =>
        Effect.gen(function* () {
          if ((yield* Ref.get(recording)).ended) {
            return;
          }
          const reason =
            Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
              ? failureReason(exit.cause)
              : disconnected;
          yield* end({ failed: reason });
        }).pipe(
          Effect.catch((error) =>
            Effect.sync(() => console.error(`Could not record the end of Run ${runId}:`, error)),
          ),
        );

      return chunks.pipe(Stream.tap(record), Stream.onExit(onStop));
    }),
  );
}

function failureReason(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : String(error);
}

function without<V>(map: ReadonlyMap<string, V>, key: string): ReadonlyMap<string, V> {
  const next = new Map(map);
  next.delete(key);
  return next;
}
