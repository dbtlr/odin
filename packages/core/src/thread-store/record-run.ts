import { randomUUID } from 'node:crypto';
import { EventType } from '@tanstack/ai';
import type { FetchWrapper, StreamChunk } from '@tanstack/ai';
import type { AIError } from '@tanstack/ai-effect';
import { Cause, Clock, Deferred, Effect, Exit, Ref, Stream } from 'effect';
import type { Command, CommandRejected, RunStatus } from './decider.ts';
import type { Principal } from './events.ts';
import type { ModelCallEnd, ModelCallOutcome } from './model-calls.ts';
import { StoreError, ThreadStore } from './store.ts';

// The edge between TanStack AI's stream chunks and Odin's events (ADR-0002):
// chunks pass through to the client unchanged, and only the pieces that
// docs/thread-store.md names are recorded (ADR-0005). Text deltas are never
// stored. Each Model call has a record beside the log, with the Context it
// was sent (ADR-0009).

const interrupted = 'The Run was interrupted before it finished.';
const endedEarly = "The model's stream ended before the Run finished.";

/**
 * Where a Run's recording stands: the text of each message so far, whether
 * its Model call has begun and ended, whether that call finished cleanly, when
 * its first chunk came, and whether the Run's outcome is recorded.
 */
interface Recording {
  readonly drafts: ReadonlyMap<string, string>;
  readonly callStarted: boolean;
  readonly callEnded: boolean;
  readonly firstChunkAt: number | undefined;
  readonly ended: boolean;
}

/** The model a Model call asks: the provider's configured name and the model id. */
export interface ModelCallTarget {
  readonly provider: string;
  readonly model: string;
}

/**
 * The text of a request body as `fetch` was given it, when it is text or
 * bytes. The OpenAI-compatible adapter sends its JSON as a string.
 */
function bodyText(init: RequestInit | undefined): string | undefined {
  const body = init?.body;
  if (typeof body === 'string') {
    return body;
  }
  return ArrayBuffer.isView(body) ? new TextDecoder().decode(body) : undefined;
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
 * Passes a Run's chunks through and records it in the Thread store, as one
 * Model call that records step `step` of the Run. The Model call's record is
 * written as the call begins, and its Context as its request goes out through
 * the `wrapFetch` that `chunks` receives.
 *
 * When the model finishes cleanly, its reply commits with the Model call's end
 * in one transaction, and Run completed in the next: the Run calls no tool
 * yet, so its reply ends it. When `stop` stops the Run, the model stream is
 * interrupted, the text of each message so far commits with Run stopped, and
 * the Run's chunks end with a `RUN_ERROR` that says who stopped it. A Run
 * that ends any other way is recorded as failed and its call records no
 * reply: a model error, a failed stream, a stream that stops early or is
 * interrupted, or an outcome that could not be recorded. A client that
 * disconnects does not stop the stream (ADR-0006).
 */
export function recordRun({
  runId,
  threadId,
  step = 1,
  model,
  chunks,
  stop,
}: {
  readonly runId: string;
  readonly threadId: string;
  /** The step of the Run this call records: one after its last recorded step. */
  readonly step?: number;
  readonly model: ModelCallTarget;
  readonly chunks: (wrapFetch: FetchWrapper) => Stream.Stream<StreamChunk, AIError>;
  readonly stop?: RunStop;
}): Stream.Stream<StreamChunk, AIError | StoreError | CommandRejected, ThreadStore> {
  return Stream.unwrap(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const control = stop ?? (yield* makeRunStop);
      const modelCallId = randomUUID();
      const recording = yield* Ref.make<Recording>({
        drafts: new Map(),
        callStarted: false,
        callEnded: false,
        firstChunkAt: undefined,
        ended: false,
      });
      const now = Clock.currentTimeMillis;
      let startedAt = 0;

      const startCall = Effect.gen(function* () {
        startedAt = yield* now;
        yield* store.startModelCall({
          id: modelCallId,
          runId,
          threadId,
          step,
          purpose: 'reply',
          provider: model.provider,
          model: model.model,
          startedAt: new Date(startedAt).toISOString(),
        });
        yield* Ref.update(recording, (state) => ({ ...state, callStarted: true }));
      });

      // Keeps the exact request as the call's Context before it goes out. The
      // model client sends the same request again after a 429, a 5xx or a
      // dropped connection, so only the first attempt records it.
      let contextRecorded = false;
      const wrapFetch: FetchWrapper = (next) => async (input, init) => {
        const body = bodyText(init);
        if (body !== undefined && !contextRecorded) {
          contextRecorded = true;
          await Effect.runPromise(store.recordContext({ modelCallId, threadId, body }));
        }
        return next(input, init);
      };

      const markEnded = (status: RunStatus) =>
        Ref.update(recording, (state) => ({ ...state, ended: true })).pipe(
          Effect.andThen(Deferred.succeed(control.outcome, status)),
        );

      // The Run counts as ended only once its outcome has committed, so a
      // failed write still reaches `settle`, which records Run failed.
      const end = (commands: ReadonlyArray<Command>, status: RunStatus) =>
        store.executeAll(commands).pipe(Effect.andThen(markEnded(status)));

      // Each message that has text, with its text so far, as this call's step.
      const replies = Effect.map(Ref.get(recording), ({ drafts }) =>
        [...drafts].flatMap(([messageId, text]): Array<Command> =>
          text === ''
            ? []
            : [{ _tag: 'RecordAssistantMessage', runId, step, modelCallId, messageId, text }],
        ),
      );

      /** Ends the Model call with `commands` in one transaction, when it began and has not ended. */
      const endCall = (
        outcome: ModelCallOutcome,
        details: Pick<ModelCallEnd, 'usage' | 'finishReason' | 'error'>,
        commands: ReadonlyArray<Command>,
      ) =>
        Effect.gen(function* () {
          const state = yield* Ref.get(recording);
          if (!state.callStarted || state.callEnded) {
            return yield* store.executeAll(commands);
          }
          const endedAt = yield* now;
          const stored = yield* store.endModelCall(
            {
              id: modelCallId,
              endedAt: new Date(endedAt).toISOString(),
              outcome,
              firstChunkMs:
                state.firstChunkAt === undefined ? null : state.firstChunkAt - startedAt,
              ...details,
              response: [...state.drafts].map(([messageId, text]) => ({ messageId, text })),
            },
            commands,
          );
          yield* Ref.update(recording, (current) => ({ ...current, callEnded: true }));
          return stored;
        });

      // The reply commits on its own, ahead of Run completed.
      const finish = (chunk: Extract<StreamChunk, { type: 'RUN_FINISHED' }>) =>
        Effect.gen(function* () {
          // chat() moves a call's finish reason into its TanStack metadata.
          const finishReason = chunk.finishReason ?? chunk.metadata?.tanstack?.finishReason ?? null;
          yield* endCall(
            'finished',
            { usage: chunk.usage ?? null, finishReason, error: null },
            yield* replies,
          );
          yield* end([{ _tag: 'CompleteRun', runId }], 'completed');
        });

      const stopped = (principal: Principal) =>
        Effect.gen(function* () {
          const recorded = (yield* Ref.get(recording)).callEnded ? [] : yield* replies;
          yield* endCall('stopped', { usage: null, finishReason: null, error: null }, [
            ...recorded,
            { _tag: 'StopRun', runId, principal },
          ]);
          yield* markEnded('stopped');
        });

      const fail = (reason: string) =>
        endCall('failed', { usage: null, finishReason: null, error: reason }, [
          { _tag: 'FailRun', runId, reason },
        ]).pipe(Effect.andThen(markEnded('failed')));

      const record = (chunk: StreamChunk): Effect.Effect<void, StoreError | CommandRejected> =>
        Effect.gen(function* () {
          if ((yield* Ref.get(recording)).firstChunkAt === undefined) {
            const at = yield* now;
            yield* Ref.update(recording, (state) => ({ ...state, firstChunkAt: at }));
          }
          switch (chunk.type) {
            case 'TEXT_MESSAGE_CONTENT':
              return yield* Ref.update(recording, (state) => ({
                ...state,
                drafts: new Map(state.drafts).set(
                  chunk.messageId,
                  (state.drafts.get(chunk.messageId) ?? '') + chunk.delta,
                ),
              }));
            case 'RUN_FINISHED':
              return yield* finish(chunk);
            case 'RUN_ERROR':
              return yield* fail(chunk.message);
            default:
              return;
          }
        });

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

      return Stream.fromEffect(startCall).pipe(
        Stream.drain,
        Stream.concat(chunks(wrapFetch)),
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
