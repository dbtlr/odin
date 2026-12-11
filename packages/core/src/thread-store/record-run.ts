import { EventType } from '@tanstack/ai';
import type { StreamChunk } from '@tanstack/ai';
import type { AIError } from '@tanstack/ai-effect';
import { Cause, Deferred, Effect, Exit, Ref, Stream } from 'effect';
import type { Command, CommandRejected, RunStatus } from './decider.ts';
import type { Principal } from './events.ts';
import { StoreError, ThreadStore } from './store.ts';

// The edge between TanStack AI's stream chunks and Odin's events (ADR-0002):
// chunks pass through to the client unchanged, and only the pieces that
// docs/thread-store.md names are recorded (ADR-0005). Text deltas are never stored.

const interrupted = 'The Run was interrupted before it finished.';
const endedEarly = "The model's stream ended before the Run finished.";

/** Where a Run's recording stands: the text of each message so far, and whether the Run's outcome is recorded. */
interface Recording {
  readonly drafts: ReadonlyMap<string, string>;
  readonly ended: boolean;
}

/**
 * Lets a caller stop a Run that `recordRun` is recording, and learn how the
 * Run ended (docs/thread-store.md, "Stopping a Run").
 */
export interface RunStop {
  /**
   * Asks the Run to stop on behalf of `principal`, then waits until the Run's
   * outcome is recorded. It answers the status the Run ended with, and whether
   * this stop is the one that ended it: a stop takes no hold when the Run
   * ended another way, or another stop was asked for, first. It fails with the
   * store's error when the stop, or any outcome, could not be recorded.
   */
  readonly stop: (
    principal: Principal,
  ) => Effect.Effect<RunStopResult, StoreError | CommandRejected>;
  readonly requested: Deferred.Deferred<Principal>;
  readonly outcome: Deferred.Deferred<RunStatus, StoreError | CommandRejected>;
}

/** How a stop went: whether it ended the Run, and the status the Run ended with. */
export interface RunStopResult {
  readonly tookHold: boolean;
  readonly status: RunStatus;
}

export const makeRunStop: Effect.Effect<RunStop> = Effect.gen(function* () {
  const requested = yield* Deferred.make<Principal>();
  const outcome = yield* Deferred.make<RunStatus, StoreError | CommandRejected>();
  return {
    requested,
    outcome,
    stop: (principal) =>
      Effect.gen(function* () {
        // Only the first stop asked for is the one that can be recorded.
        const first = yield* Deferred.succeed(requested, principal);
        const status = yield* Deferred.await(outcome);
        return { tookHold: first && status === 'stopped', status };
      }),
  };
});

/**
 * Passes a Run's chunks through and records it in the Thread store. When the
 * model finishes the Run, its messages and Run completed commit together in
 * one transaction. When `stop` stops the Run, the model stream is interrupted,
 * the text of each message so far commits with Run stopped, and the Run's
 * chunks end with a `RUN_ERROR` that says who stopped it. A Run that ends any
 * other way is recorded as failed and none of its messages are stored: a
 * model error, a failed stream, a stream that stops early or is interrupted,
 * or an outcome that could not be recorded. A client that disconnects does
 * not stop the stream (ADR-0006).
 */
export function recordRun({
  runId,
  chunks,
  stop,
}: {
  readonly runId: string;
  readonly chunks: Stream.Stream<StreamChunk, AIError>;
  readonly stop?: RunStop;
}): Stream.Stream<StreamChunk, AIError | StoreError | CommandRejected, ThreadStore> {
  return Stream.unwrap(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const control = stop ?? (yield* makeRunStop);
      const recording = yield* Ref.make<Recording>({ drafts: new Map(), ended: false });

      // The Run counts as ended only once its outcome has committed, so a
      // failed write still reaches `settle`, which records Run failed.
      const end = (commands: ReadonlyArray<Command>, status: RunStatus) =>
        store
          .executeAll(commands)
          .pipe(
            Effect.andThen(Ref.update(recording, (state) => ({ ...state, ended: true }))),
            Effect.andThen(Deferred.succeed(control.outcome, status)),
          );

      // Each message that has text, with its text so far.
      const messages = Effect.map(Ref.get(recording), ({ drafts }) =>
        [...drafts].flatMap(([messageId, text]): Array<Command> =>
          text === '' ? [] : [{ _tag: 'RecordAssistantMessage', runId, messageId, text }],
        ),
      );

      const complete = Effect.flatMap(messages, (recorded) =>
        end([...recorded, { _tag: 'CompleteRun', runId }], 'completed'),
      );

      const stopped = (principal: Principal) =>
        Effect.flatMap(messages, (recorded) =>
          end([...recorded, { _tag: 'StopRun', runId, principal }], 'stopped'),
        );

      const fail = (reason: string) => end([{ _tag: 'FailRun', runId, reason }], 'failed');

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

      // Records the outcome of a stream that stopped before the Run ended: Run
      // stopped when a stop was asked for, and otherwise Run failed.
      const settle = <E>(exit: Exit.Exit<unknown, E>): Effect.Effect<void> =>
        Effect.gen(function* () {
          if ((yield* Ref.get(recording)).ended) {
            return;
          }
          if (yield* Deferred.isDone(control.requested)) {
            const principal = yield* Deferred.await(control.requested);
            // A stop that cannot be recorded fails the Run, and the stop reports why.
            yield* stopped(principal).pipe(
              Effect.catch((error) =>
                Deferred.fail(control.outcome, error).pipe(Effect.andThen(fail(error.message))),
              ),
            );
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
          // A Run whose outcome could not be recorded is still `running`.
          Effect.ensuring(
            Deferred.fail(
              control.outcome,
              new StoreError({ message: `Could not record how Run ${runId} ended.` }),
            ),
          ),
        );

      // Tells every client that follows the Run who stopped it.
      const stoppedNotice = Stream.unwrap(
        Effect.gen(function* () {
          const outcome = yield* Effect.exit(Deferred.await(control.outcome));
          if (Exit.isFailure(outcome) || outcome.value !== 'stopped') {
            return Stream.empty;
          }
          const principal = yield* Deferred.await(control.requested);
          return Stream.make<Array<StreamChunk>>({
            type: EventType.RUN_ERROR,
            message: `The ${principal.kind} stopped the Run.`,
            timestamp: Date.now(),
          });
        }),
      );

      return chunks.pipe(
        // Interrupting the model stream aborts the model request (run.ts).
        Stream.interruptWhen(Deferred.await(control.requested)),
        Stream.tap(record),
        Stream.onExit(settle),
        Stream.concat(stoppedNotice),
      );
    }),
  );
}

function failureReason(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : String(error);
}
