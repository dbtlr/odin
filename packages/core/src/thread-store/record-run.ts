import type { StreamChunk } from '@tanstack/ai';
import type { AIError } from '@tanstack/ai-effect';
import { Cause, Effect, Exit, Ref, Stream } from 'effect';
import type { Command, CommandRejected } from './decider.ts';
import { ThreadStore } from './store.ts';
import type { StoreError } from './store.ts';

// The edge between TanStack AI's stream chunks and Odin's events (ADR-0002):
// chunks pass through to the client unchanged, and only complete pieces are
// recorded (ADR-0005). Text deltas are never stored.

const interrupted = 'The Run was interrupted before it finished.';
const endedEarly = "The model's stream ended before the Run finished.";

/** Where a Run's recording stands: the text of each message so far, and whether the Run's outcome is recorded. */
interface Recording {
  readonly drafts: ReadonlyMap<string, string>;
  readonly ended: boolean;
}

/**
 * Passes a Run's chunks through and records it in the Thread store. When the
 * model finishes the Run, its messages and Run completed commit together in
 * one transaction. A Run that ends any other way is recorded as failed and
 * none of its messages are stored: a model error, a failed stream, a stream
 * that stops early or is interrupted, or an outcome that could not be recorded.
 * A client that disconnects does not stop the stream (ADR-0006).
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

      // The Run counts as ended only once its outcome has committed, so a
      // failed write still reaches `onStop`, which records Run failed.
      const end = (commands: ReadonlyArray<Command>) =>
        store
          .executeAll(commands)
          .pipe(Effect.andThen(Ref.update(recording, (state) => ({ ...state, ended: true }))));

      const complete = Effect.gen(function* () {
        const { drafts } = yield* Ref.get(recording);
        const messages = [...drafts].flatMap(([messageId, text]): Array<Command> =>
          text === '' ? [] : [{ _tag: 'RecordAssistantMessage', runId, messageId, text }],
        );
        yield* end([...messages, { _tag: 'CompleteRun', runId }]);
      });

      const fail = (reason: string) => end([{ _tag: 'FailRun', runId, reason }]);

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
          case 'RUN_FINISHED':
            return complete;
          case 'RUN_ERROR':
            return fail(chunk.message);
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
          const reason = Exit.isSuccess(exit)
            ? endedEarly
            : Cause.hasInterruptsOnly(exit.cause)
              ? interrupted
              : failureReason(exit.cause);
          yield* fail(reason);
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
