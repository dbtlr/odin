import { randomUUID } from 'node:crypto';
import { EventType } from '@tanstack/ai';
import type { FetchWrapper, StreamChunk } from '@tanstack/ai';
import type { AIError } from '@tanstack/ai-effect';
import { Cause, Clock, Deferred, Effect, Exit, Option, Ref, Stream } from 'effect';
import { toolRegistry, ToolError } from '../tools.ts';
import type { ToolRegistry } from '../tools.ts';
import { toolCallCutOff } from './decider.ts';
import type { Command, CommandRejected, RunStatus, ToolCallRecord } from './decider.ts';
import type { Principal } from './events.ts';
import type { ModelCallEnd, ModelCallOutcome, ResponseMessage } from './model-calls.ts';
import { StoreError, ThreadStore } from './store.ts';

// The edge between TanStack AI's stream chunks and Odin's events (ADR-0002):
// chunks pass through to the client unchanged, and only the pieces that
// docs/thread-store.md names are recorded (ADR-0005). Text deltas are never
// stored. Each Model call has a record beside the log, with the Context it
// was sent (ADR-0009).

const interrupted = 'The Run was interrupted before it finished.';
/**
 * The most Model calls one Run may make. A model that calls a tool every time
 * would otherwise never end its Run, and a Run can start with nobody present
 * to stop it.
 */
export const maxModelCallsPerRun = 50;

const reachedLimit = (limit: number) =>
  `The Run made ${limit} Model calls without finishing, which is the most a Run may make.`;

const endedEarly = "The model's stream ended before the Run finished.";

/** The tool calls a Model call made, by id in the order they began: each with its tool's name and its arguments so far. */
type DraftToolCalls = ReadonlyMap<string, { readonly name: string; readonly arguments: string }>;

/**
 * Where the Model call in progress stands: its id and step, the text of each
 * message so far, the tool calls it made, whether it has begun and ended, and
 * when it began and its first chunk came.
 */
interface CallRecording {
  readonly id: string;
  readonly step: number;
  readonly drafts: ReadonlyMap<string, string>;
  readonly toolCalls: DraftToolCalls;
  readonly started: boolean;
  readonly ended: boolean;
  readonly startedAt: number;
  readonly firstChunkAt: number | undefined;
}

/**
 * Where a Run's recording stands: its Model call in progress or last made,
 * the next step to record, whether its last reply called tools that run
 * before the next Model call, and whether the Run's outcome is recorded.
 */
interface Recording {
  readonly call: CallRecording;
  readonly nextStep: number;
  readonly toolsNext: boolean;
  readonly ended: boolean;
}

function newCall(step: number): CallRecording {
  return {
    id: randomUUID(),
    step,
    drafts: new Map(),
    toolCalls: new Map(),
    started: false,
    ended: false,
    startedAt: 0,
    firstChunkAt: undefined,
  };
}

/**
 * The messages a Model call produced, each with the text it has, and the tool
 * calls the call made on the last of them, or on a message of their own when
 * the call wrote no text. Tool calls count only for a call that finished.
 */
function replyOf(call: CallRecording, finished: boolean): Array<ResponseMessage> {
  const toolCalls = finished
    ? [...call.toolCalls].map(([id, { name, arguments: text }]) => ({
        id,
        name,
        arguments: text,
      }))
    : [];
  const messages = [...call.drafts].flatMap(([messageId, text]): Array<ResponseMessage> =>
    text === '' ? [] : [{ messageId, text }],
  );
  if (toolCalls.length === 0) {
    return messages;
  }
  const last = messages.pop() ?? { messageId: call.id, text: '' };
  return [...messages, { ...last, toolCalls }];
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
 * Passes a Run's chunks through and records it in the Thread store, step by
 * step, from step `step` (ADR-0009). This is Odin's tool loop (ADR-0011):
 * each Model call is one `chunks` stream, offered the tools without their
 * implementations, and Odin runs the tools the model called between Model
 * calls. A Model call's record is written as the call begins, and its Context
 * as its first request goes out through the `wrapFetch` that `chunks`
 * receives.
 *
 * When the model finishes a call cleanly, its reply commits with its tool
 * calls and the Model call's end in one transaction. A reply that called no
 * tool ends the Run, and Run completed commits next. Otherwise each tool call
 * is recorded as started, with its Tool class and the Principal of the Run's
 * Input, before its tool runs, and its result or error after, with the time it
 * took; then the next Model call is made. A Run that continues starts by
 * running the tool calls its last reply made that have no result.
 *
 * When `stop` stops the Run, the stream is interrupted, along with a tool that
 * is running; the text of each message so far commits with Run stopped, and
 * every tool call with no result is recorded as cut off or not run. The Run's
 * chunks end with a `RUN_ERROR` that says who stopped it. A Run that ends any
 * other way is recorded as failed and its call records no reply: a model
 * error, a failed stream, a stream that stops early or is interrupted, or an
 * outcome that could not be recorded. A client that disconnects does not stop
 * the stream (ADR-0006).
 */
export function recordRun({
  runId,
  threadId,
  step = 1,
  model,
  chunks,
  tools = toolRegistry([]),
  stop,
  maxModelCalls = maxModelCallsPerRun,
}: {
  readonly runId: string;
  readonly threadId: string;
  /** The step of the Run its first record takes: one after its last recorded step. */
  readonly step?: number;
  readonly model: ModelCallTarget;
  /** One Model call, on the Thread's stored messages as they are when it is made. */
  readonly chunks: (
    wrapFetch: FetchWrapper,
  ) => Stream.Stream<StreamChunk, AIError | StoreError, ThreadStore>;
  /** The tools the Run can call. None by default. */
  readonly tools?: ToolRegistry;
  readonly stop?: RunStop;
  /** The most Model calls the Run may make, counted across restarts and including one a restart cut off. */
  readonly maxModelCalls?: number;
}): Stream.Stream<StreamChunk, AIError | StoreError | CommandRejected, ThreadStore> {
  return Stream.unwrap(
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const control = stop ?? (yield* makeRunStop);
      const recording = yield* Ref.make<Recording>({
        call: newCall(step),
        nextStep: step,
        toolsNext: false,
        ended: false,
      });
      const now = Clock.currentTimeMillis;
      const updateCall = (update: (call: CallRecording) => CallRecording) =>
        Ref.update(recording, (state) => ({ ...state, call: update(state.call) }));
      /** The next step of the Run, which the caller records. */
      const takeStep = Ref.modify(recording, (state) => [
        state.nextStep,
        { ...state, nextStep: state.nextStep + 1 },
      ]);

      const startCall = Effect.gen(function* () {
        const call = newCall(yield* takeStep);
        const startedAt = yield* now;
        yield* Ref.update(recording, (state) => ({ ...state, call, toolsNext: false }));
        yield* store.startModelCall({
          id: call.id,
          runId,
          threadId,
          step: call.step,
          purpose: 'reply',
          provider: model.provider,
          model: model.model,
          startedAt: new Date(startedAt).toISOString(),
        });
        yield* updateCall((current) => ({ ...current, started: true, startedAt }));
        return call.id;
      });

      const markEnded = (status: RunStatus) =>
        Ref.update(recording, (state) => ({ ...state, ended: true })).pipe(
          Effect.andThen(Deferred.succeed(control.outcome, status)),
        );

      // The Run counts as ended only once its outcome has committed, so a
      // failed write still reaches `settle`, which records Run failed.
      const end = (commands: ReadonlyArray<Command>, status: RunStatus) =>
        store.executeAll(commands).pipe(Effect.andThen(markEnded(status)));

      // The call's reply as this call's step: each message that has text, and
      // the tool calls of a call that finished.
      const replies = (finished: boolean) =>
        Effect.map(Ref.get(recording), ({ call }) =>
          replyOf(call, finished).map(({ messageId, text, toolCalls }): Command => ({
            _tag: 'RecordAssistantMessage',
            runId,
            step: call.step,
            modelCallId: call.id,
            messageId,
            text,
            toolCalls: toolCalls ?? [],
          })),
        );

      /** Ends the Model call with `commands` in one transaction, when it began and has not ended. */
      const endCall = (
        outcome: ModelCallOutcome,
        details: Pick<ModelCallEnd, 'usage' | 'finishReason' | 'error'>,
        commands: ReadonlyArray<Command>,
      ) =>
        Effect.gen(function* () {
          const { call } = yield* Ref.get(recording);
          if (!call.started || call.ended) {
            return yield* store.executeAll(commands);
          }
          const endedAt = yield* now;
          const stored = yield* store.endModelCall(
            {
              id: call.id,
              endedAt: new Date(endedAt).toISOString(),
              outcome,
              firstChunkMs:
                call.firstChunkAt === undefined ? null : call.firstChunkAt - call.startedAt,
              ...details,
              response:
                outcome === 'finished'
                  ? replyOf(call, true)
                  : [...call.drafts].map(([messageId, text]) => ({ messageId, text })),
            },
            commands,
          );
          yield* updateCall((current) => ({ ...current, ended: true }));
          return stored;
        });

      // The reply commits on its own: ahead of Run completed, or of the tool
      // calls it made.
      const finish = (chunk: Extract<StreamChunk, { type: 'RUN_FINISHED' }>) =>
        Effect.gen(function* () {
          // chat() moves a call's finish reason into its TanStack metadata.
          const finishReason = chunk.finishReason ?? chunk.metadata?.tanstack?.finishReason ?? null;
          const reply = yield* replies(true);
          yield* endCall(
            'finished',
            { usage: chunk.usage ?? null, finishReason, error: null },
            reply,
          );
          if ((yield* Ref.get(recording)).call.toolCalls.size > 0) {
            return yield* Ref.update(recording, (state) => ({ ...state, toolsNext: true }));
          }
          yield* end([{ _tag: 'CompleteRun', runId }], 'completed');
        });

      const stopped = (principal: Principal) =>
        Effect.gen(function* () {
          const recorded = (yield* Ref.get(recording)).call.ended ? [] : yield* replies(false);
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
          if ((yield* Ref.get(recording)).call.firstChunkAt === undefined) {
            const at = yield* now;
            yield* updateCall((call) => ({ ...call, firstChunkAt: at }));
          }
          switch (chunk.type) {
            case 'TEXT_MESSAGE_CONTENT':
              return yield* updateCall((call) => ({
                ...call,
                drafts: new Map(call.drafts).set(
                  chunk.messageId,
                  (call.drafts.get(chunk.messageId) ?? '') + chunk.delta,
                ),
              }));
            case 'TOOL_CALL_START':
              return yield* updateCall((call) => ({
                ...call,
                toolCalls: new Map(call.toolCalls).set(chunk.toolCallId, {
                  name: chunk.toolCallName,
                  arguments: '',
                }),
              }));
            case 'TOOL_CALL_ARGS':
              return yield* updateCall((call) => {
                const started = call.toolCalls.get(chunk.toolCallId);
                return started === undefined
                  ? call
                  : {
                      ...call,
                      toolCalls: new Map(call.toolCalls).set(chunk.toolCallId, {
                        ...started,
                        arguments: started.arguments + chunk.delta,
                      }),
                    };
              });
            case 'RUN_FINISHED':
              return yield* finish(chunk);
            case 'RUN_ERROR':
              return yield* fail(chunk.message);
            default:
              return;
          }
        });

      // One Model call, with its record begun before its request goes out.
      const modelCall = Stream.unwrap(
        Effect.map(startCall, (modelCallId) => {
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
          return chunks(wrapFetch).pipe(Stream.tap(record));
        }),
      );

      // Runs the tool calls of the Run's last reply that have no result, in
      // the order the model made them, and passes on each one's result.
      const toolPhase = Stream.unwrap(
        Effect.gen(function* () {
          const open = yield* store.openToolCalls(runId);
          if (open.length === 0) {
            return Stream.empty;
          }
          const principal = yield* Effect.flatMap(store.runPrincipal(runId), (found) =>
            Option.match(found, {
              onNone: () =>
                Effect.fail(
                  new StoreError({ message: `Thread store: Run ${runId} has no Input.` }),
                ),
              onSome: Effect.succeed,
            }),
          );
          return Stream.fromIterable(open).pipe(
            Stream.mapEffect((call) => runToolCall(call, principal)),
          );
        }),
      );

      /** Runs one tool call and records it, and answers the chunk that carries its result. */
      const runToolCall = (call: ToolCallRecord, principal: Principal) =>
        Effect.gen(function* () {
          const tool = tools.get(call.name);
          const prepared = yield* Effect.exit(
            tool === undefined
              ? Effect.fail(new ToolError({ message: `No tool named ${call.name} is available.` }))
              : tool.prepare(call.arguments),
          );
          let ended: Omit<Extract<Command, { _tag: 'EndToolCall' }>, '_tag' | 'runId' | 'step'>;
          if (Exit.isFailure(prepared) || tool === undefined) {
            // A call whose tool is unknown, or whose arguments do not fit, never starts.
            ended = {
              toolCallId: call.id,
              outcome: 'failed',
              content: Exit.isFailure(prepared) ? failureReason(prepared.cause) : '',
              durationMs: null,
            };
          } else if (call.started && call.toolClass !== 'read') {
            // Recovery records such a call as cut off; it never runs twice.
            ended = {
              toolCallId: call.id,
              outcome: 'cut-off',
              content: toolCallCutOff.restart,
              durationMs: null,
            };
          } else {
            if (!call.started) {
              yield* store.execute({
                _tag: 'StartToolCall',
                runId,
                step: yield* takeStep,
                toolCallId: call.id,
                toolClass: tool.toolClass,
                principal,
              });
            }
            const startedAt = yield* now;
            const result = yield* Effect.exit(prepared.value.run);
            const durationMs = (yield* now) - startedAt;
            ended = Exit.isSuccess(result)
              ? {
                  toolCallId: call.id,
                  outcome: 'returned',
                  content: JSON.stringify(result.value) ?? 'null',
                  durationMs,
                }
              : {
                  toolCallId: call.id,
                  outcome: 'failed',
                  content: failureReason(result.cause),
                  durationMs,
                };
          }
          yield* store.execute({ _tag: 'EndToolCall', runId, step: yield* takeStep, ...ended });
          return {
            type: EventType.TOOL_CALL_RESULT,
            messageId: `${call.id}-result`,
            toolCallId: call.id,
            content: ended.content,
            role: 'tool',
            timestamp: Date.now(),
          } satisfies StreamChunk;
        });

      // Fails a Run that has made as many Model calls as a Run may, before
      // the tool calls of its last reply run, and tells its followers why. A
      // call that a restart cut off counts: it was made.
      const atLimit = Effect.gen(function* () {
        const made = (yield* store.modelCalls(runId)).filter(
          ({ purpose }) => purpose === 'reply',
        ).length;
        if (made < maxModelCalls) {
          return Option.none<StreamChunk>();
        }
        const reason = reachedLimit(maxModelCalls);
        yield* fail(reason);
        return Option.some<StreamChunk>({
          type: EventType.RUN_ERROR,
          message: reason,
          timestamp: Date.now(),
        });
      });

      // One round: the open tool calls, then a Model call.
      const round = toolPhase.pipe(Stream.concat(modelCall));

      // The loop: a round, again while the model calls tools and the Run has
      // not ended. The limit is checked before every round, the first of a
      // Run that continues included, so no restart lets a Run past it.
      const loop: Stream.Stream<StreamChunk, AIError | StoreError | CommandRejected, ThreadStore> =
        Stream.unwrap(
          Effect.map(atLimit, (notice) =>
            Option.match(notice, {
              onSome: (chunk) => Stream.make(chunk),
              onNone: () =>
                round.pipe(
                  Stream.concat(
                    Stream.unwrap(
                      Effect.map(Ref.get(recording), ({ ended, toolsNext }) =>
                        !ended && toolsNext ? loop : Stream.empty,
                      ),
                    ),
                  ),
                ),
            }),
          ),
        );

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

      return loop.pipe(
        // Interrupting the stream aborts the model request (run.ts) and a running tool.
        Stream.interruptWhen(Deferred.await(control.requested)),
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
