import { threadModelMessages } from './model-messages.ts';
import { fixedTokens, prepareReply } from './compact.ts';
import type { Compaction } from '../compaction.ts';
import { bodyText } from '../model-answer.ts';
import { randomUUID } from 'node:crypto';
import { EventType } from '@tanstack/ai';
import type { FetchWrapper, ModelMessage, StreamChunk } from '@tanstack/ai';
import type { AIError } from '@tanstack/ai-effect';
import { Cause, Clock, Deferred, Effect, Exit, Option, Ref, Stream } from 'effect';
import { ConfigError } from '../agent-config.ts';
import { consultJudge, judgeCaseOf } from '../judge.ts';
import type { Judge } from '../judge.ts';
import { decidePolicy, policyPrincipalOf } from '../policy.ts';
import type { PolicyDecision, PolicyInForce } from '../policy.ts';
import { isToolOutput, toolRegistry } from '../tools.ts';
import type { OdinTool, ToolRegistry } from '../tools.ts';
import { toolCallCutOff } from './decider.ts';
import type {
  ApprovalState,
  Command,
  CommandRejected,
  RunStatus,
  ToolCallRecord,
} from './decider.ts';
import type { ApprovalReason, OwnerChoiceCheck, OwnerPrincipal, Principal } from './events.ts';
import type { ModelCallEnd, ModelCallOutcome, ResponseMessage } from './model-calls.ts';
import { StoreError, ThreadStore } from './store.ts';
import type { OwnerMessage } from './store.ts';
import { decideFixedCall } from '../schedules/fixed-call.ts';
import type { AdvanceApproval } from '../schedules/model.ts';

// The edge between TanStack AI's stream chunks and Odin's events:
// chunks pass through to the client unchanged, and only the pieces that
// docs/thread-store.md names are recorded. Text deltas are never
// stored. Odin records each Model call beside the log and captures its
// Context before sending the request.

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

/**
 * Why a Run fails when TanStack AI answers a tool call itself and goes on to a
 * second model turn inside one Model call, despite the one-turn limit.
 */
export const libraryAnsweredToolCall =
  'The model library answered a tool call on its own, so Odin failed the Run instead of sending the model a result no tool produced for it.';

/**
 * Makes the id Odin gives a tool call: `call_` and 24 hexadecimal digits, which
 * every provider accepts as a tool call id. The provider's own id is never a
 * key, because a provider can reuse it.
 */
export function odinToolCallId(): string {
  return `call_${randomUUID().replaceAll('-', '').slice(0, 24)}`;
}

/**
 * What the model is sent for a tool call the Policy denied, which never
 * reached its tool.
 */
export const toolCallRefused = {
  deny: 'The Policy denies this tool call, so Odin did not run it.',
} as const;

/**
 * The Judge of a Run given none: every call it reviews asks the owner, with
 * a reason that says its Model call failed. Its record names the Run's own
 * model, which is the Judge's when nothing else is configured.
 */
export function unconfiguredJudge(model: ModelCallTarget): Judge {
  return {
    model,
    timeoutMs: 30_000,
    chunks: () => Stream.fail(new ConfigError({ message: 'No Judge is configured for this Run.' })),
  };
}

/**
 * The name of the `CUSTOM` chunk that ends a Run's live output when the Run
 * waits for the owner. Its value names the Run and its unanswered
 * Approvals. It is not an error, and no client takes it for a finished Run.
 */
export const runWaitingNotice = 'odin.run-waiting';

/** How long an Approval waited, in words the model reads. */
export function waitedFor(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1000);
  const [count, unit] =
    seconds < 60
      ? [seconds, 'second']
      : seconds < 3600
        ? [Math.floor(seconds / 60), 'minute']
        : seconds < 86_400
          ? [Math.floor(seconds / 3600), 'hour']
          : [Math.floor(seconds / 86_400), 'day'];
  if (count === 0) {
    return 'less than a second';
  }
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

type Answered = Extract<ApprovalState, { kind: 'answered' }>;

/**
 * What the model is told about the owner's answer to an Approval, in the
 * result of the call it was for: when the answer came, how long after the
 * ask, and what Odin did with it.
 */
export const approvalAnswered = {
  approved: ({ answeredAt, waitedMs }: Answered) =>
    `The owner approved this tool call at ${answeredAt}, ${waitedFor(waitedMs)} after it was asked, and Odin ran it.`,
  declined: ({ answeredAt, waitedMs }: Answered) =>
    `The owner declined this tool call at ${answeredAt}, ${waitedFor(waitedMs)} after it was asked, so Odin did not run it.`,
  deniedSince: ({ answeredAt, waitedMs }: Answered) =>
    `The owner approved this tool call at ${answeredAt}, ${waitedFor(waitedMs)} after it was asked, but the Policy now denies it, so Odin did not run it.`,
} as const;

/**
 * What the loop does with the Policy's decision on a call: run it, refuse it
 * with what the model is told, have the Judge review it, or ask the owner,
 * saying why.
 */
type PolicyAction =
  | { readonly kind: 'run' }
  | { readonly kind: 'refuse'; readonly reason: string }
  | { readonly kind: 'review' }
  | { readonly kind: 'ask'; readonly why: ApprovalReason };

/**
 * What a tool's check read, as its call's decision records it: the check
 * raises the Policy's allow or review to ask when the call would change a
 * choice the owner made, and lowers nothing, so a deny stays a deny and the
 * Policy's own ask stays the Policy's.
 */
function checkRecord(
  read: OwnerChoiceCheck | null,
  outcome: PolicyDecision['outcome'],
): OwnerChoiceCheck | null {
  return read === null
    ? null
    : { ...read, raised: read.raised && (outcome === 'allow' || outcome === 'review') };
}

/**
 * The loop's action for each outcome, kept apart from the decision. Only a
 * review reaches the Judge, which runs the call or raises it to an ask
 * through the same path as the Policy's ask. A call its tool's check raised
 * asks with the owner's choice as the reason, and never reaches the Judge.
 */
function actionFor(decision: PolicyDecision, checked: OwnerChoiceCheck | null): PolicyAction {
  if (checked?.raised === true) {
    return { kind: 'ask', why: { source: 'owner-choice', choice: checked.choice } };
  }
  const { outcome } = decision;
  switch (outcome) {
    case 'allow':
      return { kind: 'run' };
    case 'deny':
      return { kind: 'refuse', reason: toolCallRefused.deny };
    case 'review':
      return { kind: 'review' };
    case 'ask':
      return {
        kind: 'ask',
        why: {
          source: 'policy',
          rule: decision.rule,
          raisedForUnreadableRule: decision.raisedForUnreadableRule,
        },
      };
    default: {
      const _exhaustive: never = outcome;
      return _exhaustive;
    }
  }
}

/**
 * A call's decision as the loop acts on it: the commands that record it, what
 * the tool's check read, what the loop does, and the version an advance
 * approval binds the call to, which the tool enforces.
 */
interface Decided {
  readonly commands: ReadonlyArray<Command>;
  readonly checked: OwnerChoiceCheck | null;
  readonly action: PolicyAction;
  readonly expectedVersion: string | undefined;
}

/**
 * How a review ended: its verdict committed with the call's decision, or the
 * owner saved a table that decided the call again with another outcome.
 */
type Judged =
  | { readonly kind: 'judged'; readonly decided: Decided }
  | { readonly kind: 'decided again'; readonly decided: Decided };

/** Whether a newer Policy table superseded a decision or an approved call’s start check. */
const isTableChanged = (error: StoreError | CommandRejected): boolean =>
  error._tag === 'CommandRejected' && error.rule === 'PolicyTableNotRecorded';

const isApprovalChanged = (error: StoreError | CommandRejected): boolean =>
  error._tag === 'CommandRejected' && error.rule === 'StaleAdvanceApproval';

const noPolicyTable = new StoreError({
  message:
    'Thread store: no Policy table is recorded, so no tool call can be decided. The server records one when it opens the store.',
});

/** How a tool call ends, as End tool call records it. */
type ToolCallEnd = Omit<Extract<Command, { _tag: 'EndToolCall' }>, '_tag' | 'runId' | 'step'>;

/** A call's end with `note`, when given, leading the content the model is sent. */
function withNote(note: string | undefined, ended: ToolCallEnd): ToolCallEnd {
  return note === undefined ? ended : { ...ended, content: `${note}\n${ended.content}` };
}

/** The chunk that carries an ended call's result to the Run's live output. */
function resultChunk({ toolCallId, content }: ToolCallEnd): StreamChunk {
  return {
    type: EventType.TOOL_CALL_RESULT,
    messageId: `${toolCallId}-result`,
    toolCallId,
    content,
    role: 'tool',
    timestamp: Date.now(),
  };
}

/** A call that failed before its tool started, including a grant revoked since the model saw it. */
function notStarted(call: Pick<ToolCallRecord, 'id'>, reason: string): ToolCallEnd {
  return { toolCallId: call.id, outcome: 'failed', content: reason, durationMs: null };
}

/**
 * One tool call a Model call began, as the stream shows it: Odin's id for it,
 * the provider's id, its tool's name and the argument text streamed for it.
 * An argument chunk names only the provider's id, so the text is whatever
 * arrived under that id while the call was the last one begun with it.
 */
interface DraftToolCall {
  readonly id: string;
  readonly providerId: string;
  readonly name: string;
  readonly arguments: string;
}

/**
 * The tool calls a Model call began, in the order they began. Two calls that
 * arrive with the same provider id are two calls.
 */
type DraftToolCalls = ReadonlyArray<DraftToolCall>;

/** The call that a chunk with the provider's `providerId` continues: the last one begun with that id. */
function continuedCall(toolCalls: DraftToolCalls, providerId: string): number {
  return toolCalls.findLastIndex((call) => call.providerId === providerId);
}

/**
 * What the stream said when a tool call ended: the provider's id and, when the
 * adapter sends them, the tool's name and the call's whole argument text. The
 * OpenAI-compatible adapter assembles both by the call's place in the reply,
 * so they are the call's own even when two calls share an id. The library
 * tidies that text: empty text, null and a bare string, number or boolean
 * become `{}`, an array stays, and a null is dropped where the library itself
 * widened an optional field to allow it.
 */
interface EndedToolCall {
  readonly providerId: string;
  readonly name: string | undefined;
  readonly arguments: string | undefined;
}

const textOrNone = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

function endedToolCall(chunk: Extract<StreamChunk, { type: 'TOOL_CALL_END' }>): EndedToolCall {
  const sent: unknown = chunk.metadata?.['tanstack'];
  const details = typeof sent === 'object' && sent !== null ? sent : {};
  return {
    providerId: chunk.toolCallId,
    name: 'toolCallName' in details ? textOrNone(details.toolCallName) : undefined,
    arguments: 'args' in details ? textOrNone(details.args) : undefined,
  };
}

/**
 * What the model is sent for a call whose arguments Odin cannot tell from
 * another call's, because one reply used one id for the calls to `tools`.
 */
export const toolCallsNotTellable = (tools: ReadonlyArray<string>) =>
  `This reply used one tool call id for more than one call (${tools.join(', ')}), so Odin cannot tell which arguments belong to which call and ran none of them.`;

/**
 * A tool call of a finished reply. `notTellable` is why the call fails without
 * starting when Odin cannot tell its arguments from another call's. Its
 * `arguments` are then only the text streamed under its id.
 */
interface ReplyToolCall extends DraftToolCall {
  readonly notTellable: string | null;
}

/**
 * The arguments of each call begun under one provider id, in the order begun,
 * or none when they cannot be told apart.
 *
 * One call under an id keeps the text streamed for it: the model's own, from
 * the point where the call's id and name were both known. It cannot be told
 * when the id ended more than once or its end names another tool: two calls
 * were merged, or one call's name changed. A merge that ends under the tool
 * it began with looks like one call and is not seen.
 *
 * Several calls under an id are told apart only by their ends. Each end must
 * state its tool and arguments, and the ends must name the same tools as the
 * calls begun. Each call first takes an end of its tool that states its
 * streamed text, tidied or not. When every call finds one, the calls arrived
 * one after another: the streamed text is each call's own, and the calls keep
 * it, in the order they began. When a call finds none, pieces of the calls
 * were interleaved, and each call takes its end's text. A call left without
 * an end takes the next one of its tool, which decides only the order those
 * calls run in. The ends come in the order the adapter first saw each call's
 * place, not the order the calls began, so the streamed text is preferred
 * wherever it can be trusted.
 */
function argumentsUnderId(
  begun: DraftToolCalls,
  ended: ReadonlyArray<EndedToolCall>,
): ReadonlyArray<string> | undefined {
  const [only] = begun;
  if (begun.length === 1 && only !== undefined) {
    const [end] = ended;
    const merged = ended.length > 1 || (end?.name !== undefined && end.name !== only.name);
    return merged ? undefined : [only.arguments];
  }
  if (ended.length !== begun.length) {
    return undefined;
  }
  const left = [...ended];
  /** Takes the first end left that names `call`'s tool and whose text `fits`, and answers that text. */
  const take = (call: DraftToolCall, fits: (text: string) => boolean) => {
    const at = left.findIndex(
      ({ name, arguments: text }) => name === call.name && text !== undefined && fits(text),
    );
    return at === -1 ? undefined : left.splice(at, 1)[0]?.arguments;
  };
  const stated = begun.map((call) => take(call, (text) => tidied(text) === tidied(call.arguments)));
  if (!stated.includes(undefined)) {
    return begun.map((call) => call.arguments);
  }
  const told = begun.map((call, index) => stated[index] ?? take(call, () => true));
  return told.every((text) => text !== undefined) ? told : undefined;
}

/**
 * Argument text as the library's tidying leaves it, near enough to compare
 * the text streamed for a call with the text of an end: nulls dropped, a
 * value that is no object or array turned into `{}`, and text that is no
 * JSON left as it is.
 */
function tidied(text: string): string {
  try {
    const value: unknown = JSON.parse(text, (_key, part: unknown) =>
      part === null ? undefined : part,
    );
    return JSON.stringify(typeof value === 'object' && value !== null ? value : {});
  } catch {
    return text === '' ? '{}' : text;
  }
}

/**
 * The tool calls of a finished reply, in the order they began, each with its
 * own arguments or the reason they cannot be told (docs/thread-store.md, "The
 * tool loop").
 */
function replyToolCalls(
  begun: DraftToolCalls,
  ended: ReadonlyArray<EndedToolCall>,
): ReadonlyArray<ReplyToolCall> {
  const settled = new Map<string, ReplyToolCall>();
  for (const providerId of new Set(begun.map((call) => call.providerId))) {
    const underId = begun.filter((call) => call.providerId === providerId);
    const endedUnderId = ended.filter((end) => end.providerId === providerId);
    const told = argumentsUnderId(underId, endedUnderId);
    const tools = [
      ...new Set([
        ...underId.map(({ name }) => name),
        ...endedUnderId.flatMap(({ name }) => (name === undefined ? [] : [name])),
      ]),
    ];
    for (const [index, call] of underId.entries()) {
      const text = told?.[index];
      settled.set(
        call.id,
        text === undefined
          ? { ...call, notTellable: toolCallsNotTellable(tools) }
          : { ...call, arguments: text, notTellable: null },
      );
    }
  }
  return begun.flatMap((call) => settled.get(call.id) ?? []);
}

/**
 * Where the Model call in progress stands: its id and step, the text of each
 * message so far, the tool calls it began and what the stream said at each
 * one's end, whether it has begun and ended, and when it began and its first
 * chunk came.
 */
interface CallRecording {
  readonly id: string;
  readonly step: number;
  readonly drafts: ReadonlyMap<string, string>;
  readonly toolCalls: DraftToolCalls;
  readonly endedToolCalls: ReadonlyArray<EndedToolCall>;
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
    toolCalls: [],
    endedToolCalls: [],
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
 * Each call carries Odin's id, or the provider's for the response as received.
 * A call that cannot be told from another carries no arguments under Odin's
 * id, and the text streamed under its id in the response as received.
 */
function replyOf(
  call: CallRecording,
  finished: boolean,
  ids: 'odin' | 'provider' = 'odin',
): Array<ResponseMessage> {
  const toolCalls = finished
    ? replyToolCalls(call.toolCalls, call.endedToolCalls).map(
        ({ id, providerId, name, arguments: text, notTellable }) =>
          ids === 'odin'
            ? { id, name, arguments: notTellable === null ? text : '' }
            : { id: providerId, name, arguments: text },
      )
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
    principal: OwnerPrincipal,
  ) => Effect.Effect<RunStopResult, StoreError | CommandRejected>;
  readonly requested: Deferred.Deferred<OwnerPrincipal>;
  readonly outcome: Deferred.Deferred<RunStatus, StoreError | CommandRejected>;
}

/** How a stop went: whether it ended the Run, and the status the Run ended with. */
export interface RunStopResult {
  readonly tookHold: boolean;
  readonly status: RunStatus;
}

export const makeRunStop: Effect.Effect<RunStop> = Effect.gen(function* () {
  const requested = yield* Deferred.make<OwnerPrincipal>();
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

/** The scheduler's fixed call of a Schedule's execution, as `recordRun` takes it. */
export interface FixedCall {
  readonly id: string;
  /** A direct report carries the tool's result without commentary for a model. */
  readonly direct: boolean;
  /** The tool the action names, or none when no tool of that name is available now. */
  readonly tool: OdinTool | undefined;
  readonly approval: AdvanceApproval | null;
}

/** What the Judge reads beyond the call itself. */
export interface JudgeEvidence {
  readonly ownerMessages: ReadonlyArray<OwnerMessage>;
  readonly approvedAction: AdvanceApproval | null;
}

/**
 * Passes a Run's chunks through and records it in the Thread store, step by
 * step, from step `step`. This is Odin's tool loop:
 * each Model call is one `chunks` stream, offered the tools without their
 * implementations, and Odin runs the tools the model called between Model
 * calls. A Model call's record is written as the call begins, and its Context
 * as its first request goes out through the `wrapFetch` that `chunks`
 * receives.
 *
 * When the model finishes a call cleanly, its reply commits with its tool
 * calls and the Model call's end in one transaction. Each tool call gets an id
 * from `newToolCallId`, used everywhere after; the provider's id stays only in
 * the Model call's record of the response. Calls of one reply that share a
 * provider id take their arguments from the chunks that end them, and fail
 * in the reply's transaction, without starting, when those chunks cannot
 * tell them apart. A reply that called no
 * tool ends the Run, and Run completed commits next. Otherwise the Policy
 * decides each tool call before it starts, under the table the
 * store recorded last, from the Tool class and the Principal of the Run's
 * Input, and the decision commits with the call's start, its refusal, or its
 * Approval. When the owner saved another table before that commit, the call
 * is decided again under it. A call the Policy reviews goes to
 * `judge`, whose verdict runs it or asks the owner. A call that runs is
 * recorded as started before its tool runs, and its result or error after,
 * with the time it took; a call that the Policy does not allow reaches its
 * tool only when the Judge lets a reviewed call run or the owner approves it.
 * Then the next Model call is made, unless a call still waits for the owner:
 * then the Run's chunks end on the waiting notice and the Run is recorded as
 * waiting, not failed. A Run that continues starts by running the
 * tool calls its last reply made that have no result.
 *
 * When `stop` stops the Run, the stream is interrupted, along with a tool that
 * is running; the text of each message so far commits with Run stopped, and
 * every tool call with no result is recorded as cut off or not run. The Run's
 * chunks end with a `RUN_ERROR` that says who stopped it. A Run that ends any
 * other way is recorded as failed and its call records no reply: a model
 * error, a failed stream, a stream that stops early or is interrupted, or an
 * outcome that could not be recorded. A client that disconnects does not stop
 * the stream.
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
  newToolCallId = odinToolCallId,
  newApprovalId = randomUUID,
  judge = unconfiguredJudge(model),
  compaction,
  fixedCall,
  canInvoke,
  modelAfterTools = Effect.succeed(true),
  contextPrefix = Effect.succeed([]),
  judgeEvidence,
}: {
  readonly runId: string;
  readonly threadId: string;
  /** The step of the Run its first record takes: one after its last recorded step. */
  readonly step?: number;
  readonly model: ModelCallTarget;
  /** One Model call, on the Thread's stored messages as they are when it is made. */
  readonly chunks: (
    wrapFetch: FetchWrapper,
    messages: Array<ModelMessage>,
  ) => Stream.Stream<StreamChunk, AIError | StoreError, ThreadStore>;
  /** The tools the Run can call. None by default. */
  readonly tools?: ToolRegistry;
  readonly stop?: RunStop;
  /** The most Model calls the Run may make, counted across restarts and including one a restart cut off. */
  readonly maxModelCalls?: number;
  /** Makes the id Odin gives each tool call the model makes. `odinToolCallId` by default. */
  readonly newToolCallId?: () => string;
  /** Makes the id of each Approval the Run asks for. A random UUID by default. */
  readonly newApprovalId?: () => string;
  /** The Judge that reviews the calls the Policy marks review. With none, each such call asks the owner. */
  readonly judge?: Judge;
  readonly compaction?: Compaction & { readonly instructions: string };
  /**
   * The scheduler's fixed call in a Schedule's execution: its id,
   * the tool it invokes, which the model is never offered through it, and
   * the advance approval the call may use. No other call can use it.
   */
  readonly fixedCall?: FixedCall;
  /** Recheck a scheduled Agent's grant after any review or wait, just before the call starts. */
  readonly canInvoke?: (tool: OdinTool) => Effect.Effect<boolean, StoreError>;
  /**
   * Whether the Run makes a Model call once its open tool calls have
   * results. A Run that makes none completes there: a fixed action reported
   * directly needs no model. True by default.
   */
  readonly modelAfterTools?: Effect.Effect<boolean, StoreError, ThreadStore>;
  /** Messages each Model call is sent before the Thread's own, such as a Schedule's history snapshot. */
  readonly contextPrefix?: Effect.Effect<ReadonlyArray<ModelMessage>, StoreError, ThreadStore>;
  /**
   * What the Judge may read beyond the call, when it is not the Thread's
   * owner messages: a Schedule's permitted snapshot and its approved action.
   */
  readonly judgeEvidence?: Effect.Effect<JudgeEvidence, StoreError, ThreadStore>;
}): Stream.Stream<StreamChunk, AIError | StoreError | CommandRejected, ThreadStore> {
  /** The scheduler's own fixed call is independent of the Agent's grants. */
  const revokedCall = (call: ToolCallRecord, tool: OdinTool) =>
    canInvoke && call.id !== fixedCall?.id
      ? Effect.map(canInvoke(tool), (granted) =>
          granted
            ? undefined
            : notStarted(call, `${tool.name} is no longer granted to this Schedule.`),
        )
      : Effect.succeed(undefined);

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
              // The response as received: each tool call with the provider's id,
              // in the order of the reply's record, which holds Odin's.
              response:
                outcome === 'finished'
                  ? replyOf(call, true, 'provider')
                  : [...call.drafts].map(([messageId, text]) => ({ messageId, text })),
            },
            commands,
          );
          yield* updateCall((current) => ({ ...current, ended: true }));
          return stored;
        });

      // The reply commits on its own: ahead of Run completed, or of the tool
      // calls it made. Answers the calls that ended with it.
      const finish = (chunk: Extract<StreamChunk, { type: 'RUN_FINISHED' }>) =>
        Effect.gen(function* () {
          // chat() moves a call's finish reason into its TanStack metadata.
          const finishReason = chunk.finishReason ?? chunk.metadata?.tanstack?.finishReason ?? null;
          const reply = yield* replies(true);
          const { call } = yield* Ref.get(recording);
          // A call that cannot be told from another fails with the reply, so
          // no restart finds it open and runs it.
          const failed = replyToolCalls(call.toolCalls, call.endedToolCalls).flatMap((made) =>
            made.notTellable === null ? [] : [notStarted(made, made.notTellable)],
          );
          const ends: Array<Command> = [];
          for (const ended of failed) {
            ends.push({ _tag: 'EndToolCall', runId, step: yield* takeStep, ...ended });
          }
          yield* endCall('finished', { usage: chunk.usage ?? null, finishReason, error: null }, [
            ...reply,
            ...ends,
          ]);
          yield* call.toolCalls.length > 0
            ? Ref.update(recording, (state) => ({ ...state, toolsNext: true }))
            : end([{ _tag: 'CompleteRun', runId }], 'completed');
          return failed;
        });

      const stopped = (principal: OwnerPrincipal) =>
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

      /** Records one chunk of a Model call, and answers the tool calls that ended with it. */
      const record = (
        chunk: StreamChunk,
      ): Effect.Effect<ReadonlyArray<ToolCallEnd>, StoreError | CommandRejected> =>
        Effect.gen(function* () {
          if ((yield* Ref.get(recording)).call.firstChunkAt === undefined) {
            const at = yield* now;
            yield* updateCall((call) => ({ ...call, firstChunkAt: at }));
          }
          switch (chunk.type) {
            case 'TEXT_MESSAGE_CONTENT':
              yield* updateCall((call) => ({
                ...call,
                drafts: new Map(call.drafts).set(
                  chunk.messageId,
                  (call.drafts.get(chunk.messageId) ?? '') + chunk.delta,
                ),
              }));
              break;
            case 'TOOL_CALL_START': {
              const id = newToolCallId();
              yield* updateCall((call) => ({
                ...call,
                toolCalls: [
                  ...call.toolCalls,
                  { id, providerId: chunk.toolCallId, name: chunk.toolCallName, arguments: '' },
                ],
              }));
              break;
            }
            case 'TOOL_CALL_ARGS':
              yield* updateCall((call) => {
                const at = continuedCall(call.toolCalls, chunk.toolCallId);
                return at === -1
                  ? call
                  : {
                      ...call,
                      toolCalls: call.toolCalls.map((started, index) =>
                        index === at
                          ? { ...started, arguments: started.arguments + chunk.delta }
                          : started,
                      ),
                    };
              });
              break;
            case 'TOOL_CALL_END':
              yield* updateCall((call) => ({
                ...call,
                endedToolCalls: [...call.endedToolCalls, endedToolCall(chunk)],
              }));
              break;
            case 'RUN_FINISHED':
              return yield* finish(chunk);
            case 'RUN_ERROR':
              yield* fail(chunk.message);
              break;
            default:
              break;
          }
          return [];
        });

      /**
       * Records one chunk of a Model call and answers the chunks to pass on,
       * and whether the call ends there. Only Odin answers tool calls,
       * and each Model call is one chat() limited to one model
       * turn (run.ts). So:
       * - A tool result never comes from Odin's Model call. It is the
       *   library's own answer to a call: its error for a tool it was not
       *   offered, or a result in its input with the call's id. Odin answers
       *   every call itself, so the library's result is dropped, wherever it
       *   arrives: neither recorded nor passed on.
       * - After the turn's RUN_FINISHED, chat() closes its loop with a second
       *   RUN_FINISHED marked `loopStopped`, which carries no reply. It is
       *   dropped too.
       * - Anything else after the turn finished means the library went on by
       *   itself with a second model turn, on a result no tool of Odin's
       *   produced. That turn never reaches the record: the Run fails.
       */
      const passOn = (chunk: StreamChunk) =>
        Effect.gen(function* () {
          const { call, ended } = yield* Ref.get(recording);
          if (ended) {
            return { pass: [], last: true };
          }
          if (
            chunk.type === 'TOOL_CALL_RESULT' ||
            (call.ended &&
              chunk.type === 'RUN_FINISHED' &&
              chunk.metadata?.tanstack?.loopStopped === true)
          ) {
            return { pass: [], last: false };
          }
          if (call.ended) {
            yield* fail(libraryAnsweredToolCall);
            const notice: StreamChunk = {
              type: EventType.RUN_ERROR,
              message: libraryAnsweredToolCall,
              timestamp: Date.now(),
            };
            return { pass: [notice], last: true };
          }
          const results = (yield* record(chunk)).map(resultChunk);
          return { pass: [chunk, ...results], last: false };
        });

      /**
       * Keeps the exact request of Model call `modelCallId` as its Context
       * before it goes out. The model client sends the same request again
       * after a 429, a 5xx or a dropped connection, so only the first attempt
       * records it.
       */
      const contextRecorder = (modelCallId: string): FetchWrapper => {
        let contextRecorded = false;
        return (next) => async (input, init) => {
          const body = bodyText(init);
          if (body !== undefined && !contextRecorded) {
            contextRecorded = true;
            await Effect.runPromise(store.recordContext({ modelCallId, threadId, body }));
          }
          return next(input, init);
        };
      };

      const fixed = compaction ? fixedTokens(compaction.instructions, tools) : 0;
      // One Model call, with its record begun before its request goes out.
      const modelCall = Stream.unwrap(
        Effect.gen(function* () {
          const messages = compaction
            ? yield* prepareReply({
                threadId,
                runId,
                model: compaction,
                fixed,
                step: (yield* Ref.get(recording)).nextStep,
                record: contextRecorder,
                stopping: Deferred.isDone(control.requested),
              })
            : [...(yield* contextPrefix), ...(yield* threadModelMessages(threadId))];
          if (typeof messages === 'string') {
            yield* fail(messages);
            return Stream.make<Array<StreamChunk>>({
              type: EventType.RUN_ERROR,
              message: messages,
              timestamp: Date.now(),
            });
          }
          const modelCallId = yield* startCall;
          const wrapFetch = contextRecorder(modelCallId);
          return chunks(wrapFetch, messages).pipe(
            Stream.mapEffect(passOn),
            Stream.takeUntil(({ last }) => last),
            Stream.flatMap(({ pass }) => Stream.fromIterable(pass)),
          );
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
            Stream.flatMap((chunk) => Stream.fromIterable(Option.toArray(chunk))),
          );
        }),
      );

      /** Records `commands` and then the call's end, as the Run's next step, in one transaction. */
      const endWith = (commands: ReadonlyArray<Command>, ended: ToolCallEnd) =>
        Effect.gen(function* () {
          yield* store.executeAll([
            ...commands,
            { _tag: 'EndToolCall', runId, step: yield* takeStep, ...ended },
          ]);
          return ended;
        });

      // A retry can lose the execution’s approval but never acquire a new one.
      let fixedApproval = fixedCall?.approval ?? null;

      /** The Policy table in force now: the last one the store recorded. */
      const tableInForce: Effect.Effect<PolicyInForce, StoreError> = Effect.flatMap(
        store.policyTable,
        Option.match({
          onNone: () => Effect.fail(noPolicyTable),
          onSome: ({ tableId, table }) => Effect.succeed({ id: tableId, table }),
        }),
      );

      /**
       * Decides an open call under the table in force now: the Policy's
       * outcome, the scheduler's advance approval for its own fixed call, and
       * what the tool's check reads, which can only raise the outcome. The
       * commands record the decision, naming the table, and commit with what
       * the loop does with it.
       */
      const decideCall = (
        call: ToolCallRecord,
        tool: OdinTool,
        principal: Principal,
      ): Effect.Effect<Decided, StoreError, ThreadStore> =>
        Effect.gen(function* () {
          const policy = yield* tableInForce;
          // The tool's check reads the store beside the Policy, which reads no
          // arguments, and can only raise the Policy's outcome.
          const policyCall = {
            table: policy.table,
            principal: policyPrincipalOf(principal),
            tool,
          };
          // Only the scheduler's own call can use the Schedule's advance approval.
          const { advanceApproval, ...decision } =
            fixedCall !== undefined && call.id === fixedCall.id
              ? decideFixedCall({
                  ...policyCall,
                  argumentsText: call.arguments,
                  approval: fixedApproval,
                })
              : { ...decidePolicy(policyCall), advanceApproval: null };
          const checked = checkRecord(yield* tool.check(call.arguments), decision.outcome);
          const raised = checked?.raised === true;
          return {
            commands: [
              {
                _tag: 'DecideToolCall',
                runId,
                toolCallId: call.id,
                toolClass: tool.toolClass,
                principal,
                tableId: policy.id,
                ...decision,
                outcome: raised ? 'ask' : decision.outcome,
                ownerChoice: checked,
                advanceApproval: raised ? null : advanceApproval,
                // A Policy retry can keep review but switch from a default
                // to an explicit rule. The verdict still relies on its evidence.
                ...(!raised &&
                  decision.outcome === 'review' &&
                  fixedApproval && {
                    approvalShownToJudge: fixedApproval,
                  }),
              },
            ],
            checked,
            action: actionFor(decision, checked),
            expectedVersion: raised ? undefined : advanceApproval?.version,
          };
        });

      /**
       * Runs `attempt`, and runs it again from the step it started at while
       * the store rejects a stale Policy table or advance approval.
       * The rejected transaction consumed no step.
       */
      const retryStaleDecision = <A, R>(
        attempt: Effect.Effect<A, StoreError | CommandRejected, R>,
      ): Effect.Effect<A, StoreError | CommandRejected, R> =>
        Effect.gen(function* () {
          const { nextStep } = yield* Ref.get(recording);
          return yield* attempt.pipe(
            Effect.catchIf(
              (error) => isTableChanged(error) || isApprovalChanged(error),
              (error) => {
                if (isApprovalChanged(error)) {
                  fixedApproval = null;
                }
                return Effect.andThen(
                  Ref.update(recording, (state) => ({ ...state, nextStep })),
                  retryStaleDecision(attempt),
                );
              },
            ),
          );
        });

      /**
       * Runs a call the Policy or the owner allowed, after recording
       * `commands` with its start when `start` is true. A call whose arguments
       * do not fit never starts. `recorded` is what its decision's check read,
       * which the tool runs against, and the tool is told whether the owner
       * approved the call. `note`, when given, leads the content the model is
       * sent as the result.
       */
      const runAllowed = (
        call: ToolCallRecord,
        tool: OdinTool,
        principal: Principal,
        commands: ReadonlyArray<Command>,
        {
          start,
          approvedTableId,
          recorded,
          note: modelNote,
          expectedVersion = call.advanceApproval?.version,
        }: {
          readonly start: boolean;
          readonly approvedTableId?: string;
          readonly recorded: OwnerChoiceCheck | null;
          readonly note?: string;
          /** The version an advance approval binds the call to, which the tool enforces. */
          readonly expectedVersion?: string | undefined;
        },
      ) =>
        Effect.gen(function* () {
          const note = fixedCall?.direct && fixedCall.id === call.id ? undefined : modelNote;
          const approved =
            call.approval?.state.kind === 'answered' && call.approval.state.answer === 'approved';
          const prepared = yield* Effect.exit(
            tool.prepare(call.arguments, recorded, approved, expectedVersion),
          );
          if (Exit.isFailure(prepared)) {
            return yield* endWith(
              commands,
              withNote(note, notStarted(call, failureReason(prepared.cause))),
            );
          }
          const revoked = yield* revokedCall(call, tool);
          if (revoked) {
            return yield* endWith(commands, revoked);
          }
          if (start) {
            yield* store.executeAll([
              ...commands,
              {
                _tag: 'StartToolCall',
                ...(approvedTableId !== undefined && { tableId: approvedTableId }),
                runId,
                step: yield* takeStep,
                toolCallId: call.id,
                toolClass: tool.toolClass,
                principal,
              },
            ]);
          }
          const startedAt = yield* now;
          const result = yield* Effect.exit(prepared.value.run);
          const durationMs = (yield* now) - startedAt;
          return yield* endWith(
            [],
            withNote(
              note,
              Exit.isSuccess(result)
                ? {
                    toolCallId: call.id,
                    outcome: 'returned',
                    // A tool that answers with text, as a Connection's does,
                    // is recorded as that text; any other result as its JSON.
                    content: isToolOutput(result.value)
                      ? result.value.text
                      : typeof result.value === 'string'
                        ? result.value
                        : (JSON.stringify(result.value) ?? 'null'),
                    durationMs,
                    nothingToReport: isToolOutput(result.value) && result.value.nothingToReport,
                  }
                : {
                    toolCallId: call.id,
                    outcome: 'failed',
                    content: failureReason(result.cause),
                    durationMs,
                  },
            ),
          );
        });

      /**
       * Asks the owner before a call runs: records `commands`, then
       * the Approval with the text the tool writes from the call's arguments
       * and `why` it asks, in one transaction. The call then waits for the
       * answer, and the Run waits once every other call has its result. The
       * Policy's ask comes here; the Judge's ask records its Approval in
       * `review`, in the verdict's transaction. A call whose arguments do not
       * fit fails without asking.
       */
      const askOwner = (
        call: ToolCallRecord,
        tool: OdinTool,
        commands: ReadonlyArray<Command>,
        why: ApprovalReason,
        recorded: OwnerChoiceCheck | null,
      ) =>
        Effect.gen(function* () {
          const prepared = yield* Effect.exit(tool.prepare(call.arguments, recorded));
          if (Exit.isFailure(prepared)) {
            return Option.some(
              yield* endWith(commands, notStarted(call, failureReason(prepared.cause))),
            );
          }
          yield* store.executeAll([
            ...commands,
            {
              _tag: 'RequestApproval',
              runId,
              toolCallId: call.id,
              approvalId: newApprovalId(),
              text: prepared.value.approval,
              why,
            },
          ]);
          return Option.none<ToolCallEnd>();
        });

      /**
       * Has the Judge review a call the Policy decided review. The
       * Judge's Model call is recorded like any other, with the purpose
       * `judge`, its own Context and the step of the reply that made the
       * call; it is no step of the Run, and its request and answer never
       * enter a reply's context. Its end commits in one transaction with
       * the decision, the verdict and the start, failure or Approval of the
       * call, so only one verdict commits. When the owner saved another
       * table since the call was decided, the call is decided again: a review
       * keeps the verdict, which the table does not change, and any other
       * outcome ends the Judge's Model call with no verdict and is acted on.
       * A withdrawn advance approval discards the verdict and retries without it.
       * A call whose arguments do not fit fails without a Judge. A call cut
       * off by a stop or a restart before that commit has no decision, so a
       * Run that continues judges it again.
       */
      const review = (
        call: ToolCallRecord,
        tool: OdinTool,
        principal: Principal,
        decided: Decided,
      ): Effect.Effect<Option.Option<ToolCallEnd>, StoreError | CommandRejected, ThreadStore> =>
        Effect.gen(function* () {
          const prepared = yield* Effect.exit(tool.prepare(call.arguments, decided.checked));
          if (Exit.isFailure(prepared)) {
            return Option.some(
              yield* endWith(decided.commands, notStarted(call, failureReason(prepared.cause))),
            );
          }
          const modelCallId = randomUUID();
          const startedAt = yield* now;
          const committed = yield* Ref.make(false);
          const judging = Effect.gen(function* () {
            yield* store.startModelCall({
              id: modelCallId,
              runId,
              threadId,
              step: call.replyStep,
              purpose: 'judge',
              provider: judge.model.provider,
              model: judge.model.model,
              startedAt: new Date(startedAt).toISOString(),
            });
            const evidence =
              judgeEvidence === undefined
                ? { ownerMessages: yield* store.ownerMessages(threadId), approvedAction: null }
                : yield* judgeEvidence;
            const judgeCase = judgeCaseOf({
              tool,
              argumentsText: call.arguments,
              principal,
              ownerMessages: evidence.ownerMessages,
              approvedAction: fixedCall === undefined ? evidence.approvedAction : fixedApproval,
            });
            const { heard, reading } = yield* consultJudge({
              judge,
              judgeCase,
              threadId,
              runId,
              wrapFetch: contextRecorder(modelCallId),
            });
            const { verdict } = reading;
            // Recovery treats a recorded write start as a possible effect. If the
            // owner revoked the grant during review, record the failure instead.
            const revoked = verdict === 'run' ? yield* revokedCall(call, tool) : undefined;
            const endedAt = yield* now;
            /** Ends the Judge's Model call and records `commands`, in one transaction. */
            const endJudge = (commands: ReadonlyArray<Command>) =>
              Effect.uninterruptible(
                store
                  .endModelCall(
                    {
                      id: modelCallId,
                      endedAt: new Date(endedAt).toISOString(),
                      outcome: heard.finished ? 'finished' : 'failed',
                      firstChunkMs:
                        heard.firstChunkAt === undefined ? null : heard.firstChunkAt - startedAt,
                      usage: heard.usage,
                      finishReason: heard.finishReason,
                      error: heard.error,
                      response: [...heard.texts].map(([messageId, answer]) => ({
                        messageId,
                        text: answer,
                      })),
                    },
                    commands,
                  )
                  .pipe(Effect.andThen(Ref.set(committed, true))),
              );
            /** Records the verdict with `current`'s decision and the call's next step. */
            const recordVerdict = (
              current: Decided,
            ): Effect.Effect<Judged, StoreError | CommandRejected, ThreadStore> =>
              Effect.gen(function* () {
                const { nextStep } = yield* Ref.get(recording);
                const next: Command = revoked
                  ? { _tag: 'EndToolCall', runId, step: yield* takeStep, ...revoked }
                  : verdict === 'run'
                    ? {
                        _tag: 'StartToolCall',
                        runId,
                        step: yield* takeStep,
                        toolCallId: call.id,
                        toolClass: tool.toolClass,
                        principal,
                      }
                    : {
                        _tag: 'RequestApproval',
                        runId,
                        toolCallId: call.id,
                        approvalId: newApprovalId(),
                        text: prepared.value.approval,
                        why: { source: 'judge', reason: reading.reason },
                      };
                const verdictRecorded: Command = {
                  _tag: 'RecordJudgeVerdict',
                  runId,
                  toolCallId: call.id,
                  verdict,
                  reason: reading.reason,
                  failure: reading.failure,
                  modelCallId,
                };
                return yield* endJudge([...current.commands, verdictRecorded, next]).pipe(
                  Effect.as<Judged>({ kind: 'judged', decided: current }),
                  // A verdict based on a withdrawn approval cannot be reused.
                  Effect.catchIf(isApprovalChanged, (error) =>
                    Effect.andThen(endJudge([]), Effect.fail(error)),
                  ),
                  Effect.catchIf(isTableChanged, () =>
                    Effect.gen(function* () {
                      yield* Ref.update(recording, (state) => ({ ...state, nextStep }));
                      const again = yield* decideCall(call, tool, principal);
                      if (again.action.kind === 'review') {
                        return yield* recordVerdict(again);
                      }
                      yield* endJudge([]);
                      return { kind: 'decided again', decided: again } satisfies Judged;
                    }),
                  ),
                );
              });
            return { judged: yield* recordVerdict(decided), verdict, revoked };
          });
          // A stop, or any other interruption, ends the Judge's Model call
          // with no verdict; the stop records the call as not run.
          const { judged, verdict, revoked } = yield* judging.pipe(
            Effect.onInterrupt(() =>
              Effect.gen(function* () {
                if (yield* Ref.get(committed)) {
                  return;
                }
                const stopping = yield* Deferred.isDone(control.requested);
                yield* store
                  .endModelCall(
                    {
                      id: modelCallId,
                      endedAt: new Date(yield* now).toISOString(),
                      outcome: stopping ? 'stopped' : 'failed',
                      firstChunkMs: null,
                      usage: null,
                      finishReason: null,
                      error: stopping ? null : interrupted,
                      response: [],
                    },
                    [],
                  )
                  .pipe(Effect.ignore);
              }),
            ),
          );
          if (judged.kind === 'decided again') {
            return yield* act(call, tool, principal, judged.decided);
          }
          if (revoked) {
            return Option.some(revoked);
          }
          return verdict === 'run'
            ? Option.some(
                yield* runAllowed(call, tool, principal, [], {
                  start: false,
                  recorded: judged.decided.checked,
                  expectedVersion: judged.decided.expectedVersion,
                }),
              )
            : Option.none<ToolCallEnd>();
        });

      /**
       * Takes an asked call on from the owner's answer: it keeps waiting while
       * the Approval is unanswered, is refused when the owner declined, and
       * otherwise runs exactly as approved, once. A deny in the table in force
       * when the call would start refuses it, and that deny is
       * recorded as a decision with the refusal, so the record names the rule
       * and the table. Any other outcome leaves the owner's answer standing,
       * and the call is not decided again.
       */
      const afterAnswer = (
        call: ToolCallRecord,
        tool: OdinTool,
        principal: Principal,
        state: ApprovalState,
      ) =>
        Effect.gen(function* () {
          if (state.kind !== 'answered') {
            return Option.none<ToolCallEnd>();
          }
          const refused = (commands: ReadonlyArray<Command>, content: string) =>
            Effect.map(
              endWith(commands, {
                toolCallId: call.id,
                outcome: 'refused',
                content,
                durationMs: null,
              }),
              Option.some,
            );
          if (state.answer === 'declined') {
            return yield* refused([], approvalAnswered.declined(state));
          }
          const policy = yield* tableInForce;
          const decision = decidePolicy({
            table: policy.table,
            principal: policyPrincipalOf(principal),
            tool,
          });
          if (decision.outcome === 'deny') {
            return yield* refused(
              [
                {
                  _tag: 'DecideToolCall',
                  runId,
                  toolCallId: call.id,
                  toolClass: tool.toolClass,
                  principal,
                  tableId: policy.id,
                  ...decision,
                },
              ],
              approvalAnswered.deniedSince(state),
            );
          }
          return Option.some(
            yield* runAllowed(call, tool, principal, [], {
              start: true,
              approvedTableId: policy.id,
              recorded: call.ownerChoice,
              note: approvalAnswered.approved(state),
            }),
          );
        });

      /**
       * Takes one open tool call to its end, or to a wait for the owner's
       * answer, when it ends nothing. A call that started, has no result and is
       * no read is cut off, whether or not its tool is still available: after a
       * restart recovery has already done so, and here the store could not
       * record the result. A call to a tool the registry does not hold fails
       * without a decision. A read that started was decided then, and runs
       * again. A call that asked the owner goes on from the answer. Every other call is
       * decided by the Policy before anything else, and the decision commits
       * with what the loop does with it.
       */
      const endToolCall = (
        call: ToolCallRecord,
        principal: Principal,
      ): Effect.Effect<Option.Option<ToolCallEnd>, StoreError | CommandRejected, ThreadStore> =>
        Effect.gen(function* () {
          // Before the tool is looked up: a write that started may have taken
          // effect, whether or not its tool is still available.
          if (call.started && call.toolClass !== 'read') {
            return Option.some(
              yield* endWith([], {
                toolCallId: call.id,
                outcome: 'cut-off',
                content: toolCallCutOff.unrecorded,
                durationMs: null,
              }),
            );
          }
          const fixed = fixedCall !== undefined && call.id === fixedCall.id;
          const tool = fixed ? fixedCall.tool : tools.get(call.name);
          if (tool === undefined) {
            return Option.some(
              yield* endWith([], notStarted(call, `No tool named ${call.name} is available.`)),
            );
          }
          const { approval } = call;
          if (call.started) {
            const note =
              approval?.state.kind === 'answered'
                ? approvalAnswered.approved(approval.state)
                : undefined;
            return Option.some(
              yield* runAllowed(call, tool, principal, [], {
                start: false,
                recorded: call.ownerChoice,
                note,
              }),
            );
          }
          if (approval !== null) {
            return yield* afterAnswer(call, tool, principal, approval.state);
          }
          return yield* act(call, tool, principal, yield* decideCall(call, tool, principal));
        }).pipe(retryStaleDecision);

      /** Does what `decided` says with a call, and commits its decision with that. */
      const act = (
        call: ToolCallRecord,
        tool: OdinTool,
        principal: Principal,
        decided: Decided,
      ): Effect.Effect<Option.Option<ToolCallEnd>, StoreError | CommandRejected, ThreadStore> =>
        Effect.gen(function* () {
          const { action, commands, checked, expectedVersion } = decided;
          switch (action.kind) {
            case 'run':
              return Option.some(
                yield* runAllowed(call, tool, principal, commands, {
                  start: true,
                  recorded: checked,
                  expectedVersion,
                }),
              );
            case 'refuse':
              return Option.some(
                yield* endWith(commands, {
                  toolCallId: call.id,
                  outcome: 'refused',
                  content: action.reason,
                  durationMs: null,
                }),
              );
            case 'review':
              return yield* review(call, tool, principal, decided);
            case 'ask':
              return yield* askOwner(call, tool, commands, action.why, checked);
            default: {
              const _exhaustive: never = action;
              return _exhaustive;
            }
          }
        });

      /**
       * Runs, refuses or asks about one tool call and records it, and answers
       * the chunk that carries its result, or none while it waits for the owner.
       */
      const runToolCall = (call: ToolCallRecord, principal: Principal) =>
        Effect.map(endToolCall(call, principal), Option.map(resultChunk));

      // Parks the Run when calls of its last reply still wait for the owner,
      // once every other call has its result, and tells its
      // followers which Approvals it waits on. The Run has not ended, so its
      // stream ends with a notice that is no error and no finish.
      const waitOrCall = Stream.unwrap(
        Effect.gen(function* () {
          const waiting = yield* store.openToolCalls(runId);
          if (waiting.length === 0) {
            if (yield* modelAfterTools) {
              return modelCall;
            }
            yield* end([{ _tag: 'CompleteRun', runId }], 'completed');
            return Stream.empty;
          }
          yield* end([{ _tag: 'WaitForOwner', runId }], 'waiting');
          return Stream.make<Array<StreamChunk>>({
            type: 'CUSTOM',
            name: runWaitingNotice,
            value: {
              runId,
              approvals: waiting.flatMap(({ approval }) =>
                approval === null ? [] : [approval.id],
              ),
            },
            timestamp: Date.now(),
          });
        }),
      );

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

      // One round: the open tool calls, then a Model call, or a wait for the owner.
      const round = toolPhase.pipe(Stream.concat(waitOrCall));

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
