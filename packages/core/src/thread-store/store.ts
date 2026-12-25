import { createHash, randomUUID } from 'node:crypto';
import { SqliteClient, SqliteMigrator } from '@effect/sql-sqlite-node';
import { Clock, Context, Data, Effect, Layer, Option, PubSub, Result, Schema } from 'effect';
import type { Scope } from 'effect';
import { SqlClient } from 'effect/sql';
import type { SqlError } from 'effect/sql/SqlError';
import type { AttachmentRef } from '../attachments.ts';
import { inlineTextLimit, textContentType } from '../attachments.ts';
import type { CallerCommand, CallerRecord, DirectCallRecord } from '../callers/decide.ts';
import { makeCallerRecords } from './callers.ts';
import { makeRequestRecords } from './requests.ts';
import type { RequestCommand, RequestRecord } from '../requests/decide.ts';
import { chatViewOf } from './chat-view.ts';
import type { ChatView } from './chat-view.ts';
import { CommandRejected, decide, emptyDecisionState } from './decider.ts';
import type { ExecutionRecord, ScheduleCommand, ScheduleRecord } from '../schedules/decide.ts';
import { makeScheduleRecords } from './schedules.ts';
import { AdvanceApproval } from '../schedules/model.ts';
import { ScheduleRule } from '../schedules/rules.ts';
import type {
  AgentRecord,
  ApprovalState,
  AttachmentInput,
  Command,
  DecisionState,
  HeldContent,
  InputRecord,
  RunRecord,
  ThreadRecord,
  ToolCallRecord,
  Topic,
} from './decider.ts';
import {
  ApprovalReason,
  decodeStoredEvent,
  encodeEventPayload,
  InputContent,
  JudgeVerdict,
  OwnerChoiceCheck,
  PolicyOutcome,
  PolicyRuleRef,
  PolicyTable,
  policyStream,
  Principal,
  RequestedToolCall,
  streamIdOf,
  ToolCallOutcome,
  ToolClass,
} from './events.ts';
import type { ApprovalText, OdinEvent, PolicyTableSource, StoredEvent } from './events.ts';
import { makeHistoryPages, titleOfThread } from './history-pages.ts';
import type { ThreadHistory, ThreadListing } from './history-pages.ts';
import { makeHistorySearch } from './history-search.ts';
import type { HistoryPassages } from './history-search.ts';
import { threadStoreMigrations } from './migrations.ts';
import { consolidationRecords } from './consolidations.ts';
import { ownerLogins } from './owner-logins.ts';
import { makeModelCallRecords } from './model-calls.ts';
import { makeJudgeVerdicts } from './judge-verdicts.ts';
import type { JudgeVerdictEntry } from './judge-verdicts.ts';
import type { ModelCallEnd, ModelCallRecord, ModelCallStart } from './model-calls.ts';

/** The Thread store could not read or write its database. */
export class StoreError extends Data.TaggedError('StoreError')<{ readonly message: string }> {}

/** A newer version of Odin has migrated the Thread store further than this one knows. */
export class StoreTooNew extends Data.TaggedError('StoreTooNew')<{ readonly file: string }> {}

/**
 * One entry of the conversation the model sees: an Input, a reply, or the
 * result of a tool call, whose role is `tool`.
 */
export interface ThreadMessage {
  /** The sequence number of the event that recorded the message. */
  readonly sequence: number;
  readonly role: 'user' | 'assistant' | 'tool' | 'report';
  readonly text: string;
  /** A `user` message's attachments, in the order the owner added them. */
  readonly attachments: ReadonlyArray<AttachmentRef>;
  /** An `assistant` message's tool calls, in the order the model made them. */
  readonly toolCalls: ReadonlyArray<RequestedToolCall>;
  /** For a `tool` message, the tool call it is the result of. */
  readonly toolCallId: string | null;
  /** For a Request's `user` message, the name of the Caller that sent it. */
  readonly caller: string | null;
  /** For a `report` message, the Schedule and execution that delivered it. */
  readonly report: DeliveredReport | null;
}

/** Where a delivered report came from, and who wrote it. */
export interface DeliveredReport {
  readonly scheduleId: string;
  readonly scheduleName: string;
  readonly executionId: string;
  readonly author: 'scheduler' | 'agent';
}

/** A tool call of a Run with how it was decided and how it ended, for an execution's private record. */
export interface RunToolCall {
  readonly id: string;
  readonly name: string;
  readonly toolClass: ToolClass | null;
  readonly arguments: string;
  readonly replyStep: number;
  readonly decision: PolicyOutcome | null;
  readonly verdict: JudgeVerdict | null;
  readonly advanceApproval: AdvanceApproval | null;
  readonly outcome: ToolCallOutcome | null;
  readonly content: string | null;
  readonly nothingToReport: boolean;
  readonly durationMs: number | null;
}

/** A Policy table as the store recorded it (docs/thread-store.md, "The Policy's records"). */
export interface RecordedPolicyTable {
  readonly tableId: string;
  readonly table: PolicyTable;
  readonly source: PolicyTableSource;
  /** When the table was recorded, as an ISO time. */
  readonly recordedAt: string;
}

/**
 * One chat message of the owner in a Thread: its text and its attachments,
 * in the order the owner added them.
 */
export interface OwnerMessage {
  readonly text: string;
  readonly attachments: ReadonlyArray<AttachmentRef>;
}

/**
 * An Approval as the store holds it: the tool call it is for, what the owner
 * is asked, why, and where it stands.
 */
export interface Approval {
  readonly id: string;
  readonly threadId: string;
  readonly runId: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly text: ApprovalText;
  readonly why: ApprovalReason;
  /** When the Approval was requested, as an ISO time. */
  readonly requestedAt: string;
  readonly state: ApprovalState;
}

/**
 * What filing a Thread takes: the title it shows, its Topic, whether each is
 * the owner's choice, and the Agent's Topics.
 */
export interface ThreadFiling {
  readonly title: string;
  /** Whether the owner made the latest change to the title (docs/thread-store.md, "The owner's choices"). */
  readonly titleByOwner: boolean;
  /** The id of the Thread's Topic, or null for Unfiled. */
  readonly topicId: string | null;
  /** Whether the owner made the latest move of the Thread. */
  readonly topicByOwner: boolean;
  readonly topics: ReadonlyArray<Topic>;
}

/** An attachment's stored bytes and the content type the server checked. */
export interface AttachmentContent {
  readonly contentType: string;
  readonly bytes: Uint8Array;
}

/**
 * Odin's record of its Agents, Threads, Inputs, and Runs (docs/thread-store.md).
 * Every change is a command, decided and committed in one transaction.
 */
export class ThreadStore extends Context.Service<
  ThreadStore,
  {
    readonly consolidations: ReturnType<typeof consolidationRecords>;
    readonly logins: ReturnType<typeof ownerLogins>;
    /** Decides and commits one command, and returns the events it recorded. */
    readonly execute: (
      command: Command,
    ) => Effect.Effect<ReadonlyArray<StoredEvent>, CommandRejected | StoreError>;
    /** Decides and commits commands in order in one transaction. A rejection records none of them. */
    readonly executeAll: (
      commands: ReadonlyArray<Command>,
    ) => Effect.Effect<ReadonlyArray<StoredEvent>, CommandRejected | StoreError>;
    readonly agent: (name: string) => Effect.Effect<Option.Option<AgentRecord>, StoreError>;
    readonly thread: (id: string) => Effect.Effect<Option.Option<ThreadRecord>, StoreError>;
    readonly run: (id: string) => Effect.Effect<Option.Option<RunRecord>, StoreError>;
    /** The Thread's Run that is `running`, if it has one. */
    readonly runningRun: (threadId: string) => Effect.Effect<Option.Option<RunRecord>, StoreError>;
    /** The Approvals of a Thread's Runs, in the order they were requested. */
    readonly approvals: (threadId: string) => Effect.Effect<ReadonlyArray<Approval>, StoreError>;
    /** One Approval by its id. */
    readonly approval: (id: string) => Effect.Effect<Option.Option<Approval>, StoreError>;
    /** Every Run that is `running`, on any Thread. */
    readonly runningRuns: Effect.Effect<ReadonlyArray<RunRecord>, StoreError>;
    /** One attachment's bytes by content id, when the store holds them. */
    readonly attachmentContent: (
      id: string,
    ) => Effect.Effect<Option.Option<AttachmentContent>, StoreError>;
    /** A Thread's messages in log order, with their attachment refs. */
    readonly threadMessages: (
      threadId: string,
    ) => Effect.Effect<ReadonlyArray<ThreadMessage>, StoreError>;
    /** All Inputs with Attachments in log order, including those covered by Compaction. */
    readonly threadAttachments: (
      threadId: string,
    ) => Effect.Effect<ReadonlyArray<Pick<ThreadMessage, 'sequence' | 'attachments'>>, StoreError>;
    /** The latest Run's read_attachment tool call ids with a returned result. */
    readonly returnedAttachmentReads: (
      threadId: string,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly id: string; readonly contentId: string }>,
      StoreError
    >;
    /** The Thread's messages from its context pointer on: the history the model's context is built from. */
    readonly contextMessages: (
      threadId: string,
    ) => Effect.Effect<ReadonlyArray<ThreadMessage>, StoreError>;
    /**
     * The owner's chat messages in a Thread, in log order, from the Thread's
     * start: only Inputs whose Principal is the owner. The Judge reads these.
     */
    readonly ownerMessages: (
      threadId: string,
    ) => Effect.Effect<ReadonlyArray<OwnerMessage>, StoreError>;
    /** The tool calls of a Run that have no recorded result, in the order its replies made them. */
    readonly openToolCalls: (
      runId: string,
    ) => Effect.Effect<ReadonlyArray<ToolCallRecord>, StoreError>;
    /**
     * What filing a Thread takes: the title it shows, the id of its Topic or
     * null for Unfiled, and the Agent's Topics. None when the Agent has no
     * Thread with that id: another Agent's reads as absent.
     */
    readonly threadFiling: (read: {
      readonly agentName: string;
      readonly threadId: string;
    }) => Effect.Effect<Option.Option<ThreadFiling>, StoreError>;
    /** The Principal of the Input that started a Run. */
    readonly runPrincipal: (runId: string) => Effect.Effect<Option.Option<Principal>, StoreError>;
    /** The sequence of the event the Thread's context pointer is at. */
    readonly contextPointer: (threadId: string) => Effect.Effect<Option.Option<number>, StoreError>;
    /** The Thread's latest working brief, or null before its first Compaction. */
    readonly workingBrief: (threadId: string) => Effect.Effect<string | null, StoreError>;
    /** Writes a Model call's record as it begins. Not an event. */
    readonly startModelCall: (call: ModelCallStart) => Effect.Effect<void, StoreError>;
    /**
     * Keeps `body`, the exact request a Model call sent, as its Context. The
     * bytes of the Thread's Attachments in it are named by content id.
     */
    readonly recordContext: (call: {
      readonly modelCallId: string;
      readonly threadId: string;
      readonly body: string;
    }) => Effect.Effect<void, StoreError>;
    /**
     * Ends a Model call: in one transaction, decides and commits `commands`,
     * the history events the call produced, and records the call's end with
     * the ids of the events it produced.
     */
    readonly endModelCall: (
      call: ModelCallEnd,
      commands: ReadonlyArray<Command>,
    ) => Effect.Effect<ReadonlyArray<StoredEvent>, CommandRejected | StoreError>;
    /** A Run's Model calls in the order they began. */
    readonly modelCalls: (
      runId: string,
    ) => Effect.Effect<ReadonlyArray<ModelCallRecord>, StoreError>;
    /** The exact request body a Model call's Context reproduces, when it has a Context. */
    readonly contextRequest: (
      modelCallId: string,
    ) => Effect.Effect<Option.Option<string>, StoreError>;
    /**
     * The messages of the Agent's Threads that match `query`'s words, best
     * first, `limit` of them after `skip` (docs/thread-store.md, "History
     * search"). A message of another Agent's Thread is never found.
     */
    readonly searchHistory: (search: {
      readonly agentName: string;
      readonly query: string;
      readonly limit?: number;
      readonly skip?: number;
    }) => Effect.Effect<HistoryPassages, StoreError>;
    /**
     * `limit` entries of the Agent's Thread after `skip`, in log order from
     * the Thread's start, whatever its context pointer is. None when the Agent
     * has no Thread with that id: another Agent's reads as absent.
     */
    readonly readThreadHistory: (read: {
      readonly agentName: string;
      readonly threadId: string;
      readonly limit?: number;
      readonly skip?: number;
    }) => Effect.Effect<Option.Option<ThreadHistory>, StoreError>;
    /**
     * The Agent's Threads, the latest activity first, with the Topic named
     * `topic` (or `Unfiled`) and settled or not as asked. None when `topic`
     * names no Topic.
     */
    readonly listThreads: (list: {
      readonly agentName: string;
      readonly topic?: string;
      readonly settled?: boolean;
      readonly limit?: number;
      readonly skip?: number;
    }) => Effect.Effect<
      Option.Option<{ readonly rows: ReadonlyArray<ThreadListing>; readonly more: boolean }>,
      StoreError
    >;
    readonly chatView: (
      agentName: string,
      selected?: string,
    ) => Effect.Effect<ChatView, StoreError>;
    /** Last committed event id, for cheap revalidation of an unchanged view. */
    readonly revision: Effect.Effect<string, StoreError>;
    /** Latest settings events, one per section, in a single read. */
    readonly sections: Effect.Effect<ReadonlyArray<StoredEvent>, StoreError>;
    readonly hostedId: Effect.Effect<Option.Option<string>, StoreError>;
    /** The whole log in sequence order. */
    readonly events: Effect.Effect<ReadonlyArray<StoredEvent>, StoreError>;
    /**
     * The Policy table in force: the last one recorded, with where it came
     * from and when. None before the server sets the table up.
     */
    readonly policyTable: Effect.Effect<Option.Option<RecordedPolicyTable>, StoreError>;
    /**
     * The Judge's `limit` latest verdicts on the calls of Agent `agentName`,
     * 20 by default, newest first: in its Threads and in its Schedules'
     * executions (docs/thread-store.md, "Editing the Policy").
     */
    readonly judgeVerdicts: (read: {
      readonly agentName: string;
      readonly limit?: number;
    }) => Effect.Effect<ReadonlyArray<JudgeVerdictEntry>, StoreError>;
    /** A Schedule by its id. A deleted Schedule reads as absent. */
    readonly schedule: (id: string) => Effect.Effect<Option.Option<ScheduleRecord>, StoreError>;
    /** An Agent's Schedules, deleted ones left out, in the order they were created. */
    readonly schedules: (
      agentName: string,
    ) => Effect.Effect<ReadonlyArray<ScheduleRecord>, StoreError>;
    /** One execution of any Schedule by its id. */
    readonly execution: (id: string) => Effect.Effect<Option.Option<ExecutionRecord>, StoreError>;
    /** A Schedule's executions, newest first: `limit` after `skip`. */
    readonly executions: (read: {
      readonly scheduleId: string;
      readonly limit?: number;
      readonly skip?: number;
    }) => Effect.Effect<ReadonlyArray<ExecutionRecord>, StoreError>;
    /** The firings a Schedule skipped, newest first. */
    readonly skippedFirings: (
      scheduleId: string,
      limit?: number,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly dueAt: string; readonly skippedAt: string }>,
      StoreError
    >;
    /** Executions of every Schedule that have not ended: running, or waiting for the owner. */
    readonly activeExecutions: Effect.Effect<ReadonlyArray<ExecutionRecord>, StoreError>;
    /** Why a failed Run failed, or null for a Run that did not fail. */
    readonly failureReason: (runId: string) => Effect.Effect<string | null, StoreError>;
    /** Every tool call of a Run, decided, started or ended, in the order its replies made them. */
    readonly runToolCalls: (runId: string) => Effect.Effect<ReadonlyArray<RunToolCall>, StoreError>;
    /**
     * Where a Thread's history stood at message sequence `through`: the
     * context pointer and working brief of its last Compaction up to then,
     * or its first event and no brief.
     */
    readonly pointerAt: (
      threadId: string,
      through: number,
    ) => Effect.Effect<{ readonly from: number; readonly summary: string | null }, StoreError>;
    /** Ended executions whose report waits for delivery, oldest first. */
    readonly pendingReports: Effect.Effect<ReadonlyArray<ExecutionRecord>, StoreError>;
    /** Every Caller by name, those whose key is revoked included. */
    readonly callers: Effect.Effect<ReadonlyArray<CallerRecord>, StoreError>;
    /** The paired Caller whose current key has this SHA-256 hash. */
    readonly callerByKey: (
      keyHash: string,
    ) => Effect.Effect<Option.Option<CallerRecord>, StoreError>;
    /** A Caller's direct calls, newest first: `limit` after `skip`. */
    readonly directCalls: (
      caller: string,
      page?: { readonly limit?: number; readonly skip?: number },
    ) => Effect.Effect<ReadonlyArray<DirectCallRecord>, StoreError>;
    /** One Request of a Caller by its id. Another Caller's reads as absent. */
    readonly request: (read: {
      readonly caller: string;
      readonly id: string;
    }) => Effect.Effect<Option.Option<RequestRecord>, StoreError>;
    /** A Caller's `limit` newest Requests, newest first. */
    readonly requests: (read: {
      readonly caller: string;
      readonly limit: number;
    }) => Effect.Effect<ReadonlyArray<RequestRecord>, StoreError>;
    /** Clears every projection and applies the whole log again. */
    readonly rebuildProjections: Effect.Effect<void, StoreError>;
    /** Committed events, in log order, from the moment of subscribing. */
    readonly subscribe: Effect.Effect<PubSub.Subscription<StoredEvent>, never, Scope.Scope>;
  }
>()('@odin/core/ThreadStore') {}

const AgentRow = Schema.Struct({
  name: Schema.String,
  instructions: Schema.String,
  model: Schema.fromJsonString(
    Schema.Struct({
      provider: Schema.Literal('openai-compatible'),
      baseURL: Schema.String,
      model: Schema.String,
      apiKeyEnv: Schema.String,
    }),
  ),
});
const SectionRow = Schema.Struct({
  agentId: Schema.String,
  section: Schema.String,
  revision: Schema.String,
});
// SQLite NOCASE only folds ASCII letters.
const topicOrder = new Intl.Collator('en');
const TopicRow = Schema.Struct({ id: Schema.String, name: Schema.String, revision: Schema.String });
const FilingRow = Schema.Struct({
  threadId: Schema.String,
  topicId: Schema.NullOr(Schema.String),
  pinned: Schema.Number,
  settledAt: Schema.NullOr(Schema.String),
  autoSettledSequence: Schema.NullOr(Schema.Number),
});
function filingOf(row: typeof FilingRow.Type | undefined) {
  return {
    topicId: row?.topicId ?? null,
    pinned: row?.pinned === 1,
    settledAt: row?.settledAt ?? null,
    ...(row &&
      row.autoSettledSequence !== null && { autoSettledSequence: row.autoSettledSequence }),
  };
}
const TitleRow = Schema.Struct({ title: Schema.String });
const ShownTitleRow = Schema.Struct({
  title: Schema.String,
  titleByOwner: Schema.Number,
  topicByOwner: Schema.Number,
});
const GivenTitleRow = Schema.Struct({ threadId: Schema.String, title: Schema.String });
/** The execution's start and the rule it ran under, for a report in the transcript. */
const ReportRunRow = Schema.Struct({
  id: Schema.String,
  startedAt: Schema.String,
  rule: Schema.fromJsonString(ScheduleRule),
});
const WaitingCallRow = Schema.Struct({
  runId: Schema.String,
  toolCallId: Schema.String,
  arguments: Schema.String,
});
const ThreadRow = Schema.Struct({ id: Schema.String, agent_name: Schema.String });
const InputRow = Schema.Struct({
  id: Schema.String,
  thread_id: Schema.String,
  run_id: Schema.NullOr(Schema.String),
});
const RunRow = Schema.Struct({
  id: Schema.String,
  thread_id: Schema.String,
  input_id: Schema.String,
  status: Schema.Literals(['running', 'waiting', 'completed', 'stopped', 'failed']),
  live_output: Schema.String,
  last_step: Schema.Number,
  last_reply_step: Schema.Number,
  continued_at_step: Schema.NullOr(Schema.Number),
});
function toRunRecord(row: typeof RunRow.Type): RunRecord {
  return {
    id: row.id,
    threadId: row.thread_id,
    inputId: row.input_id,
    status: row.status,
    liveOutput: row.live_output,
    lastStep: row.last_step,
    lastReplyStep: row.last_reply_step,
    continuedAtStep: row.continued_at_step,
  };
}
const runColumns =
  'id, thread_id, input_id, status, live_output, last_step, last_reply_step, continued_at_step';
const ToolCallRow = Schema.Struct({
  id: Schema.String,
  runId: Schema.String,
  name: Schema.String,
  arguments: Schema.String,
  replyStep: Schema.Number,
  toolClass: Schema.NullOr(ToolClass),
  decision: Schema.NullOr(PolicyOutcome),
  verdict: Schema.NullOr(JudgeVerdict),
  ownerChoice: Schema.NullOr(Schema.fromJsonString(OwnerChoiceCheck)),
  advanceApproval: Schema.NullOr(Schema.fromJsonString(AdvanceApproval)),
  started: Schema.Number,
  ended: Schema.Number,
  approvalId: Schema.NullOr(Schema.String),
  approvalState: Schema.NullOr(Schema.Literals(['waiting', 'approved', 'declined', 'retired'])),
  requestedAt: Schema.NullOr(Schema.String),
  answeredAt: Schema.NullOr(Schema.String),
  waitedMs: Schema.NullOr(Schema.Number),
});
function toToolCallRecord({
  approvalId,
  approvalState,
  requestedAt,
  answeredAt,
  waitedMs,
  ...row
}: typeof ToolCallRow.Type): ToolCallRecord {
  return {
    ...row,
    started: row.started === 1,
    ended: row.ended === 1,
    approval:
      approvalId === null || approvalState === null || requestedAt === null
        ? null
        : {
            id: approvalId,
            runId: row.runId,
            toolCallId: row.id,
            requestedAt,
            state: approvalStateOf(approvalState, answeredAt, waitedMs),
          },
  };
}
/** An Approval's state from its row: `answered_at` and `waited_ms` are set once it is answered. */
function approvalStateOf(
  state: 'waiting' | 'approved' | 'declined' | 'retired',
  answeredAt: string | null,
  waitedMs: number | null,
): ApprovalState {
  switch (state) {
    case 'waiting':
    case 'retired':
      return { kind: state };
    case 'approved':
    case 'declined':
      return {
        kind: 'answered',
        answer: state,
        answeredAt: answeredAt ?? '',
        waitedMs: waitedMs ?? 0,
      };
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
}
const ApprovalRow = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  runId: Schema.String,
  toolCallId: Schema.String,
  toolName: Schema.String,
  request: Schema.String,
  approve: Schema.String,
  deny: Schema.String,
  why: Schema.fromJsonString(ApprovalReason),
  requestedAt: Schema.String,
  state: Schema.Literals(['waiting', 'approved', 'declined', 'retired']),
  answeredAt: Schema.NullOr(Schema.String),
  waitedMs: Schema.NullOr(Schema.Number),
});
function toApproval(row: typeof ApprovalRow.Type): Approval {
  const { request, approve, deny, state, answeredAt, waitedMs, ...rest } = row;
  return {
    ...rest,
    text: { request, approve, deny },
    state: approvalStateOf(state, answeredAt, waitedMs),
  };
}
const approvalColumns = `id, thread_id AS threadId, run_id AS runId, tool_call_id AS toolCallId,
  tool_name AS toolName, request, approve, deny, why, requested_at AS requestedAt, state,
  answered_at AS answeredAt, waited_ms AS waitedMs`;
const RequestedToolCalls = Schema.Array(RequestedToolCall);
const encodeToolCalls = Schema.encodeSync(Schema.fromJsonString(RequestedToolCalls));
const AttachmentRefs = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    contentType: Schema.String,
    size: Schema.Number,
  }),
);
const encodeAttachmentRefs = Schema.encodeSync(Schema.fromJsonString(AttachmentRefs));
const ReportRef = Schema.Struct({
  scheduleId: Schema.String,
  scheduleName: Schema.String,
  executionId: Schema.String,
  author: Schema.Literals(['scheduler', 'agent']),
});
const encodeReportRef = Schema.encodeSync(Schema.fromJsonString(ReportRef));
const MessageRow = Schema.Struct({
  sequence: Schema.Number,
  role: Schema.Literals(['user', 'assistant', 'tool', 'report']),
  text: Schema.String,
  attachments: Schema.fromJsonString(AttachmentRefs),
  toolCalls: Schema.fromJsonString(RequestedToolCalls),
  toolCallId: Schema.NullOr(Schema.String),
  caller: Schema.NullOr(Schema.String),
  report: Schema.NullOr(Schema.fromJsonString(ReportRef)),
});
const RunToolCallRow = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  toolClass: Schema.NullOr(ToolClass),
  arguments: Schema.String,
  replyStep: Schema.Number,
  decision: Schema.NullOr(PolicyOutcome),
  verdict: Schema.NullOr(JudgeVerdict),
  advanceApproval: Schema.NullOr(Schema.fromJsonString(AdvanceApproval)),
  outcome: Schema.NullOr(ToolCallOutcome),
  content: Schema.NullOr(Schema.String),
  nothingToReport: Schema.Number,
  durationMs: Schema.NullOr(Schema.Number),
});
const HeldContentRow = Schema.Struct({
  id: Schema.String,
  contentType: Schema.String,
  size: Schema.Number,
});
const ContentRow = Schema.Struct({ contentType: Schema.String, bytes: Schema.Uint8Array });
const EventRow = Schema.Struct({
  sequence: Schema.Number,
  event_id: Schema.String,
  stream_id: Schema.String,
  stream_version: Schema.Number,
  type: Schema.String,
  version: Schema.Number,
  recorded_at: Schema.String,
  payload: Schema.String,
});
const StreamVersionRow = Schema.Struct({ version: Schema.Number });

const encodePrincipal = Schema.encodeSync(Schema.fromJsonString(Principal));
const encodePolicyRule = Schema.encodeSync(Schema.fromJsonString(PolicyRuleRef));
const encodePolicyTable = Schema.encodeSync(Schema.fromJsonString(PolicyTable));
const encodeApprovalReason = Schema.encodeSync(Schema.fromJsonString(ApprovalReason));
const encodeOwnerChoice = Schema.encodeSync(Schema.fromJsonString(OwnerChoiceCheck));
const encodeAdvanceApproval = Schema.encodeSync(Schema.fromJsonString(AdvanceApproval));
const PolicyTableIdRow = Schema.Struct({ id: Schema.String });
const encodeInputContent = Schema.encodeSync(Schema.fromJsonString(InputContent));
const encodeModel = Schema.encodeSync(AgentRow.fields.model);

function toStoreError(
  error: SqlError | Schema.SchemaError | { readonly message: string },
): StoreError {
  return new StoreError({ message: `Thread store: ${error.message}` });
}

/** Reads rows and decodes them with `row`. */
const rows = <S extends Schema.Constraint>(
  row: S,
  query: Effect.Effect<ReadonlyArray<unknown>, SqlError>,
): Effect.Effect<ReadonlyArray<S['Type']>, StoreError, S['DecodingServices']> =>
  query.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(row))),
    Effect.mapError(toStoreError),
  );

const first = <S extends Schema.Constraint>(
  row: S,
  query: Effect.Effect<ReadonlyArray<unknown>, SqlError>,
) => Effect.map(rows(row, query), (found) => Option.fromNullishOr(found[0]));

/** Builds the Thread store on the SqlClient in context. Migrations must already have run. */
export const makeThreadStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const committed = yield* PubSub.unbounded<StoredEvent>();
  const modelCallRecords = makeModelCallRecords(sql);
  const historySearch = makeHistorySearch(sql);
  const historyPages = makeHistoryPages(sql);
  const scheduleRecords = makeScheduleRecords(sql);
  const callerRecords = makeCallerRecords(sql);
  const requestRecords = makeRequestRecords(sql);
  const judgeVerdicts = makeJudgeVerdicts(sql);

  const agent = (name: string) =>
    first(AgentRow, sql`SELECT name, instructions, model FROM agents WHERE name = ${name}`);
  const thread = (id: string) =>
    Effect.map(
      first(ThreadRow, sql`SELECT id, agent_name FROM threads WHERE id = ${id}`),
      Option.map((row): ThreadRecord => ({ id: row.id, agentName: row.agent_name })),
    );
  const topics = (agentId: string, newId?: string) =>
    rows(
      TopicRow,
      sql`SELECT id,name,revision FROM topics WHERE agent_id=${agentId} OR id=${newId ?? null}`,
    );
  const input = (id: string) =>
    Effect.map(
      first(InputRow, sql`SELECT id, thread_id, run_id FROM inputs WHERE id = ${id}`),
      Option.map((row): InputRecord => ({
        id: row.id,
        threadId: row.thread_id,
        runId: row.run_id ?? undefined,
      })),
    );
  const run = (id: string) =>
    Effect.map(
      first(RunRow, sql`SELECT ${sql.literal(runColumns)} FROM runs WHERE id = ${id}`),
      Option.map(toRunRecord),
    );
  const runningRun = (threadId: string) =>
    Effect.map(
      first(
        RunRow,
        sql`SELECT ${sql.literal(runColumns)} FROM runs WHERE thread_id = ${threadId} AND status = 'running'`,
      ),
      Option.map(toRunRecord),
    );

  /** The Thread's Run that has not ended, running or waiting, if it has one. */
  const inProgressRun = (threadId: string) =>
    Effect.map(
      first(
        RunRow,
        sql`SELECT ${sql.literal(runColumns)} FROM runs WHERE thread_id = ${threadId} AND status IN ('running', 'waiting')`,
      ),
      Option.map(toRunRecord),
    );

  /** The Run an Approval belongs to, if the Approval exists. */
  const approvalRunId = (approvalId: string) =>
    Effect.map(
      first(
        Schema.Struct({ runId: Schema.String }),
        sql`SELECT run_id AS runId FROM approvals WHERE id = ${approvalId}`,
      ),
      Option.map((row) => row.runId),
    );

  const runningRuns = Effect.map(
    rows(RunRow, sql`SELECT ${sql.literal(runColumns)} FROM runs WHERE status = 'running'`),
    (found) => found.map(toRunRecord),
  );
  const runsOfInput = (inputId: string) =>
    Effect.map(
      rows(RunRow, sql`SELECT ${sql.literal(runColumns)} FROM runs WHERE input_id = ${inputId}`),
      (found) => found.map(toRunRecord),
    );

  /** A Run's tool calls in the order its replies made them; with `open`, only those with no result. */
  const toolCallsOf = (runId: string, open = false) =>
    Effect.map(
      rows(
        ToolCallRow,
        sql`
          SELECT c.id, c.run_id AS runId, c.name, c.arguments, c.reply_step AS replyStep,
            c.tool_class AS toolClass, c.policy_outcome AS decision, c.judge_verdict AS verdict,
            c.owner_choice AS ownerChoice, c.advance_approval AS advanceApproval,
            c.started_step IS NOT NULL AS started, c.ended_step IS NOT NULL AS ended,
            a.id AS approvalId, a.state AS approvalState, a.requested_at AS requestedAt,
            a.answered_at AS answeredAt, a.waited_ms AS waitedMs
          FROM tool_calls c
          LEFT JOIN approvals a ON a.run_id = c.run_id AND a.tool_call_id = c.id
          WHERE c.run_id = ${runId} ${open ? sql`AND c.ended_step IS NULL` : sql``}
          ORDER BY c.reply_step, c.position
        `,
      ),
      (found) => found.map(toToolCallRecord),
    );

  /** The id of the Policy table recorded last, if any. */
  const lastPolicyTable = Effect.map(
    first(PolicyTableIdRow, sql`SELECT id FROM policy_tables ORDER BY sequence DESC LIMIT 1`),
    Option.getOrNull,
  );

  const filing = (threadId: string) =>
    Effect.map(
      rows(
        FilingRow,
        sql`SELECT thread_id AS threadId, topic_id AS topicId, pinned, settled_at AS settledAt, auto_settled_sequence AS autoSettledSequence FROM thread_filing WHERE thread_id=${threadId}`,
      ),
      ([row]) => filingOf(row),
    );

  // Inputs predate their Runs. Replies and tool results name their Runs directly.
  const compactionContext = (threadId: string) =>
    rows(
      Schema.Struct({
        sequence: Schema.Number,
        role: MessageRow.fields.role,
        runId: Schema.NullOr(Schema.String),
        status: Schema.NullOr(RunRow.fields.status),
        open: Schema.Number,
      }),
      sql`
        SELECT m.sequence, m.role, r.id AS runId, r.status,
          EXISTS (SELECT 1 FROM tool_calls WHERE run_id = r.id AND ended_step IS NULL) AS open
        FROM messages m
        JOIN context_pointers p ON p.thread_id = m.thread_id AND m.sequence >= p.sequence
        JOIN events e ON e.sequence = m.sequence
        LEFT JOIN inputs i ON m.role = 'user' AND i.id = json_extract(e.payload, '$.inputId')
        LEFT JOIN runs r ON r.id = COALESCE(i.run_id, json_extract(e.payload, '$.runId'))
        WHERE m.thread_id = ${threadId} ORDER BY m.sequence
      `,
    );

  /** Loads the records a command names into a decision state. */
  const loadState = (command: Command): Effect.Effect<DecisionState, StoreError> =>
    Effect.gen(function* () {
      const agentName =
        command._tag === 'ConfigureAgent'
          ? command.agent.name
          : 'agentId' in command
            ? command.agentId
            : command._tag === 'OpenThread'
              ? command.agentName
              : undefined;
      const threadId = 'threadId' in command ? command.threadId : undefined;
      const inputId = 'inputId' in command ? command.inputId : undefined;
      // Answer Approval names the Approval; it is decided against the Approval's Run.
      const runId =
        'runId' in command
          ? command.runId
          : command._tag === 'AnswerApproval'
            ? Option.getOrUndefined(yield* approvalRunId(command.approvalId))
            : undefined;
      const [agentRecord, threadRecord, inputRecord, runRecord, threadRunning] = yield* Effect.all([
        agentName === undefined ? Effect.succeedNone : agent(agentName),
        threadId === undefined ? Effect.succeedNone : thread(threadId),
        inputId === undefined ? Effect.succeedNone : input(inputId),
        runId === undefined ? Effect.succeedNone : run(runId),
        // Start Run and Settle Thread are rejected while the Thread has a Run running or waiting.
        command._tag === 'StartRun' || command._tag === 'SettleThread'
          ? inProgressRun(command.threadId)
          : Effect.succeedNone,
      ]);
      const runs = new Map(keyed(runRecord, (record) => record.id));
      for (const record of Option.toArray(threadRunning)) {
        runs.set(record.id, record);
      }
      if (command._tag === 'RecoverRun') {
        // A Run whose Input has another Run is a retry left by a server
        // before Runs continued under their own id.
        const inputRuns = yield* Option.match(runRecord, {
          onNone: () => Effect.succeed([]),
          onSome: (record) => runsOfInput(record.inputId),
        });
        for (const record of inputRuns) {
          runs.set(record.id, record);
        }
      }
      // Completion, including during recovery, checks the pin in this transaction.
      const filingId =
        command._tag === 'CompleteRun' || command._tag === 'RecoverRun'
          ? runs.get(command.runId)?.threadId
          : command._tag === 'MoveThread' ||
              command._tag === 'SetThreadPin' ||
              command._tag === 'SettleThread' ||
              command._tag === 'ReturnThread' ||
              command._tag === 'ReceiveInput' ||
              command._tag === 'StartRun'
            ? command.threadId
            : undefined;
      // Receive Input is rejected when it reuses content the store does not hold.
      const reused =
        command._tag === 'ReceiveInput'
          ? (command.attachments ?? []).flatMap((a) => (a.kind === 'stored' ? [a.id] : []))
          : [];
      const held = yield* Effect.forEach(reused, (id) =>
        rows(
          HeldContentRow,
          sql`SELECT id, content_type AS contentType, length(bytes) AS size FROM attachment_content WHERE id = ${id}`,
        ),
      );
      return {
        scheduling:
          isScheduleCommand(command) ||
          (command._tag === 'DecideToolCall' &&
            (command.advanceApproval || command.approvalShownToJudge))
            ? yield* scheduleState(command)
            : emptyDecisionState.scheduling,
        calling: isCallerCommand(command)
          ? yield* callerState(command)
          : emptyDecisionState.calling,
        requesting: isRequestCommand(command)
          ? yield* requestState(command)
          : emptyDecisionState.requesting,
        settling:
          command._tag === 'CompleteRun' || command._tag === 'RecoverRun'
            ? yield* settlingOf(command.runId)
            : emptyDecisionState.settling,
        judgedOrAskedSinceContinued:
          command._tag === 'RecoverRun' && Option.isSome(runRecord)
            ? yield* judgedOrAskedSinceContinued(runRecord.value)
            : false,
        context:
          command._tag === 'CompactThread' && Option.isSome(runRecord)
            ? yield* compactionContext(runRecord.value.threadId)
            : [],
        toolCalls: runId === undefined ? [] : yield* toolCallsOf(runId),
        policyTable:
          command._tag === 'RecordPolicyTable' ||
          command._tag === 'SavePolicyTable' ||
          command._tag === 'DecideToolCall' ||
          (command._tag === 'StartToolCall' && command.tableId !== undefined)
            ? ((yield* lastPolicyTable)?.id ?? null)
            : null,
        heldContent: new Map(
          held
            .flat()
            .map(({ id, contentType, size }): [string, HeldContent] => [id, { contentType, size }]),
        ),
        topics:
          'topicId' in command && agentName !== undefined
            ? yield* topics(agentName, command._tag === 'CreateTopic' ? command.topicId : undefined)
            : [],
        filing: filingId === undefined ? filingOf(undefined) : yield* filing(filingId),
        threadTitle:
          command._tag === 'RenameThread'
            ? ((yield* rows(
                TitleRow,
                sql`SELECT ${titleOfThread(sql, 't.id')} AS title FROM threads t WHERE t.id=${command.threadId}`,
              ))[0]?.title ?? '')
            : '',
        sections:
          command._tag === 'SaveAgentSection'
            ? yield* rows(
                SectionRow,
                sql`SELECT agent_id AS agentId, section, event_id AS revision FROM agent_sections`,
              )
            : [],
        agents: keyed(agentRecord, (record) => record.name),
        threads: keyed(threadRecord, (record) => record.id),
        inputs: keyed(inputRecord, (record) => record.id),
        runs,
      };
    });

  /** Whether a Run is a Request's, and whether the owner has written in its Thread. */
  const settlingOf = (runId: string) =>
    Effect.map(
      first(
        Schema.Struct({ ofRequest: Schema.Number, ownerWrote: Schema.Number }),
        sql`
          SELECT json_extract(i.principal, '$.kind') = 'caller' AS ofRequest,
            EXISTS (SELECT 1 FROM inputs o WHERE o.thread_id = r.thread_id
              AND json_extract(o.principal, '$.kind') = 'owner') AS ownerWrote
          FROM runs r JOIN inputs i ON i.id = r.input_id WHERE r.id = ${runId}
        `,
      ),
      Option.match({
        onNone: () => emptyDecisionState.settling,
        onSome: (row) => ({ ofRequest: row.ofRequest === 1, ownerWrote: row.ownerWrote === 1 }),
      }),
    );

  /**
   * Whether a verdict or an Approval of the Run has a later event than its last
   * Run continued. The sequences come from the log, so a rebuild agrees.
   */
  const judgedOrAskedSinceContinued = (run: RunRecord) =>
    Effect.map(
      first(
        Schema.Struct({ found: Schema.Number }),
        sql`
          WITH continued AS (
            SELECT MAX(sequence) AS sequence FROM events
            WHERE stream_id = ${`thread:${run.threadId}`} AND type = 'RunContinued'
              AND json_extract(payload, '$.runId') = ${run.id}
          )
          SELECT EXISTS (
            SELECT 1 FROM tool_calls, continued
              WHERE run_id = ${run.id} AND judge_sequence > continued.sequence
            UNION ALL
            SELECT 1 FROM approvals, continued
              WHERE run_id = ${run.id} AND approvals.sequence > continued.sequence
          ) AS found
        `,
      ),
      Option.match({ onNone: () => false, onSome: ({ found }) => found === 1 }),
    );

  /** Loads the records a command about a Request is decided against. */
  const requestState = (command: RequestCommand) =>
    Effect.gen(function* () {
      const caller =
        command._tag === 'SendRequest'
          ? Option.getOrNull(
              yield* callerRecords
                .callerBy('key_hash', command.keyHash)
                .pipe(Effect.mapError(toStoreError)),
            )
          : null;
      const records = yield* requestRecords
        .stateOf(command, caller?.name)
        .pipe(Effect.mapError(toStoreError));
      const joins = command._tag === 'SendRequest' ? records.continued : command.threadId;
      const inProgress = joins === null ? Option.none<RunRecord>() : yield* inProgressRun(joins);
      return {
        ...records,
        caller,
        agentExists:
          command._tag === 'SendRequest' && Option.isSome(yield* agent(command.agentName)),
        busy: Option.match(inProgress, {
          onNone: () => null,
          onSome: ({ status }): 'running' | 'waiting' =>
            status === 'waiting' ? 'waiting' : 'running',
        }),
        settled: joins !== null && (yield* filing(joins)).settledAt !== null,
      };
    });

  /** Loads the records a command about a Caller is decided against. */
  const callerState = (command: CallerCommand) =>
    Effect.gen(function* () {
      const byKey = command._tag === 'DecideDirectCall';
      const [caller, call] = yield* Effect.all([
        byKey
          ? callerRecords.callerBy('key_hash', command.keyHash)
          : callerRecords.callerBy('name', command.name),
        'callId' in command ? callerRecords.directCall(command.callId) : Effect.succeedNone,
      ]).pipe(Effect.mapError(toStoreError));
      return {
        caller: Option.getOrNull(caller),
        call: Option.getOrNull(call),
        policyTable: byKey ? ((yield* lastPolicyTable)?.id ?? null) : null,
      };
    });

  /** Loads the records a command about a Schedule is decided against. */
  const scheduleState = (command: ScheduleCommand | Extract<Command, { _tag: 'DecideToolCall' }>) =>
    Effect.gen(function* () {
      const executionId =
        command._tag === 'EndExecution' ||
        command._tag === 'DeliverReport' ||
        command._tag === 'StartExecution'
          ? command.executionId
          : undefined;
      const execution =
        executionId === undefined
          ? Option.none<ExecutionRecord>()
          : yield* scheduleRecords.execution(executionId).pipe(Effect.mapError(toStoreError));
      const scheduleId =
        command._tag === 'DecideToolCall' && command.principal.kind === 'schedule'
          ? command.principal.scheduleId
          : 'scheduleId' in command
            ? command.scheduleId
            : Option.getOrUndefined(execution)?.scheduleId;
      const schedule =
        scheduleId === undefined
          ? Option.none<ScheduleRecord>()
          : yield* scheduleRecords.schedule(scheduleId).pipe(Effect.mapError(toStoreError));
      const destination =
        command._tag === 'CreateSchedule' || command._tag === 'EditSchedule'
          ? command.definition.destination
          : undefined;
      const destinationThread =
        destination === undefined ? Option.none<ThreadRecord>() : yield* thread(destination);
      const delivering =
        command._tag === 'DeliverReport'
          ? Option.getOrUndefined(execution)?.destination
          : undefined;
      const lastMessage =
        command._tag === 'StartExecution' && Option.isSome(schedule)
          ? yield* rows(
              Schema.Struct({ sequence: Schema.NullOr(Schema.Number) }),
              sql`SELECT MAX(sequence) AS sequence FROM messages WHERE thread_id = ${schedule.value.definition.destination}`,
            )
          : [];
      const runOfExecution =
        command._tag === 'EndExecution' ? yield* inProgressRun(command.executionId) : Option.none();
      return {
        schedules: keyed(schedule, (record) => record.id),
        executions: keyed(execution, (record) => record.id),
        threads: keyed(destinationThread, (record) => record.id),
        agents: new Set(
          command._tag === 'CreateSchedule' && Option.isSome(yield* agent(command.agentName))
            ? [command.agentName]
            : [],
        ),
        destinationThrough: lastMessage[0]?.sequence ?? null,
        destinationBusy:
          delivering !== undefined && Option.isSome(yield* inProgressRun(delivering)),
        destinationSettled:
          delivering !== undefined && (yield* filing(delivering)).settledAt !== null,
        executionRunInProgress: Option.isSome(runOfExecution),
      };
    });

  /** Applies one stored event to the projections. */
  const project = (stored: StoredEvent): Effect.Effect<void, SqlError> =>
    Effect.all(
      [projectState(stored), requestRecords.project(stored), historySearch.project(stored)],
      {
        discard: true,
      },
    );

  /** Applies one stored event to the projections other than history search. */
  const projectState = (stored: StoredEvent): Effect.Effect<void, SqlError> => {
    const { sequence, event, eventId, recordedAt } = stored;
    switch (event._tag) {
      case 'AgentSectionSaved':
        return sql`
          INSERT INTO agent_sections (section, agent_id, event_id)
          VALUES (${event.section.kind}, ${event.agentId}, ${eventId})
          ON CONFLICT(section) DO UPDATE SET event_id = excluded.event_id
        `.pipe(Effect.asVoid);
      case 'AgentConfigured': {
        const model = encodeModel(event.model);
        return sql`
          INSERT INTO agents (name, instructions, model)
          VALUES (${event.name}, ${event.instructions}, ${model})
          ON CONFLICT (name) DO UPDATE SET instructions = excluded.instructions, model = excluded.model
        `.pipe(Effect.asVoid);
      }
      case 'TopicRenamed':
        return sql`UPDATE topics SET name=${event.name},revision=${eventId} WHERE id=${event.topicId}`.pipe(
          Effect.asVoid,
        );
      case 'TopicRemoved':
        return Effect.gen(function* () {
          yield* sql`UPDATE thread_filing SET topic_id=NULL WHERE topic_id=${event.topicId}`;
          yield* sql`DELETE FROM topics WHERE id=${event.topicId}`;
        });
      case 'TopicCreated':
        return sql`INSERT INTO topics(id,agent_id,name,revision) VALUES(${event.topicId},${event.agentId},${event.name},${eventId})`.pipe(
          Effect.asVoid,
        );
      case 'ThreadMoved': {
        const byOwner = Number(event.source === 'owner');
        return Effect.gen(function* () {
          yield* sql`UPDATE topics SET revision=${eventId} WHERE id=${event.topicId} OR id=(SELECT topic_id FROM thread_filing WHERE thread_id=${event.threadId})`;
          yield* sql`INSERT INTO thread_filing(thread_id,topic_id,topic_by_owner) VALUES (${event.threadId},${event.topicId},${byOwner}) ON CONFLICT(thread_id) DO UPDATE SET topic_id=excluded.topic_id, topic_by_owner=excluded.topic_by_owner`;
        });
      }
      case 'ThreadPinSet':
        return sql`INSERT INTO thread_filing(thread_id,pinned) VALUES (${event.threadId},${Number(event.pinned)}) ON CONFLICT(thread_id) DO UPDATE SET pinned=excluded.pinned`.pipe(
          Effect.asVoid,
        );
      case 'ThreadSettled':
        return sql`
          INSERT INTO thread_filing(thread_id,settled_at,auto_settled_sequence)
          VALUES (${event.threadId},${recordedAt},${event.runId === undefined ? null : sequence})
          ON CONFLICT(thread_id) DO UPDATE SET
            settled_at=excluded.settled_at, auto_settled_sequence=excluded.auto_settled_sequence
        `.pipe(Effect.asVoid);
      case 'ThreadReturned':
        return sql`UPDATE thread_filing SET settled_at=NULL,auto_settled_sequence=NULL WHERE thread_id=${event.threadId}`.pipe(
          Effect.asVoid,
        );
      case 'ThreadRenamed':
        return sql`UPDATE threads SET title=${event.title}, title_by_owner=${Number(event.source === 'owner')} WHERE id=${event.threadId}`.pipe(
          Effect.asVoid,
        );
      case 'ThreadOpened':
        // A Thread's context pointer starts at its first event.
        return Effect.all([
          sql`INSERT INTO threads (id, agent_name) VALUES (${event.threadId}, ${event.agentName})`,
          sql`INSERT INTO context_pointers (thread_id, sequence) VALUES (${event.threadId}, ${sequence})`,
        ]).pipe(Effect.asVoid);
      case 'ThreadCompacted':
        return sql`
          UPDATE context_pointers SET sequence = ${event.next}, summary = ${event.summary}
          WHERE thread_id = ${event.threadId}
        `.pipe(Effect.asVoid);
      case 'InputReceived':
        return Effect.all([
          sql`
            INSERT INTO inputs (id, thread_id, principal, content)
            VALUES (${event.inputId}, ${event.threadId}, ${encodePrincipal(event.principal)}, ${encodeInputContent(event.input)})
          `,
          sql`
            INSERT INTO messages (sequence, thread_id, role, text, attachments)
            VALUES (${sequence}, ${event.threadId}, 'user', ${event.input.text}, ${encodeAttachmentRefs(event.input.attachments)})
          `,
        ]).pipe(Effect.asVoid);
      case 'RunStarted':
        return Effect.all([
          sql`
            INSERT INTO runs (id, thread_id, input_id, status, live_output)
            VALUES (${event.runId}, ${event.threadId}, ${event.inputId}, 'running', ${event.runId})
          `,
          sql`UPDATE inputs SET run_id = ${event.runId} WHERE id = ${event.inputId}`,
        ]).pipe(Effect.asVoid);
      case 'RunContinued':
        // Only a restart counts toward the bound of two attempts that record nothing new.
        return event.cause === 'restart'
          ? sql`
              UPDATE runs SET live_output = ${event.liveOutputId}, continued_at_step = ${event.step}
              WHERE id = ${event.runId}
            `.pipe(Effect.asVoid)
          : sql`
              UPDATE runs SET live_output = ${event.liveOutputId}, status = 'running'
              WHERE id = ${event.runId}
            `.pipe(Effect.asVoid);
      case 'ApprovalRequested':
        return sql`
          INSERT INTO approvals (id, thread_id, run_id, tool_call_id, tool_name, request, approve, deny, why, requested_at, sequence, state)
          VALUES (${event.approvalId}, ${event.threadId}, ${event.runId}, ${event.toolCallId}, ${event.toolName},
            ${event.text.request}, ${event.text.approve}, ${event.text.deny}, ${encodeApprovalReason(event.why)},
            ${recordedAt}, ${sequence}, 'waiting')
        `.pipe(Effect.asVoid);
      case 'RunWaiting':
        return sql`UPDATE runs SET status = 'waiting' WHERE id = ${event.runId}`.pipe(
          Effect.asVoid,
        );
      case 'ApprovalAnswered':
        return Effect.all([
          sql`
            UPDATE approvals SET state = ${event.answer}, answered_by = ${encodePrincipal(event.principal)},
              answered_at = ${recordedAt}, waited_ms = ${event.waitedMs}
            WHERE id = ${event.approvalId}
          `,
          sql`UPDATE runs SET last_step = MAX(last_step, ${event.step}) WHERE id = ${event.runId}`,
        ]).pipe(Effect.asVoid);
      case 'AssistantMessageRecorded':
        return Effect.all([
          sql`
            INSERT INTO messages (sequence, thread_id, role, text, tool_calls)
            VALUES (${sequence}, ${event.threadId}, 'assistant', ${event.text}, ${encodeToolCalls(event.toolCalls)})
          `,
          sql`
            UPDATE runs SET last_step = MAX(last_step, ${event.step}),
              last_reply_step = MAX(last_reply_step, ${event.step})
            WHERE id = ${event.runId}
          `,
          ...event.toolCalls.map(
            (call, position) => sql`
              INSERT INTO tool_calls (run_id, id, thread_id, reply_step, position, name, arguments)
              VALUES (${event.runId}, ${call.id}, ${event.threadId}, ${event.step}, ${position}, ${call.name}, ${call.arguments})
            `,
          ),
        ]).pipe(Effect.asVoid);
      case 'PolicyTableRecorded':
        return sql`
          INSERT INTO policy_tables (sequence, id, policy_table)
          VALUES (${sequence}, ${event.tableId}, ${encodePolicyTable(event.table)})
        `.pipe(Effect.asVoid);
      case 'ToolCallDecided':
        return sql`
          UPDATE tool_calls SET tool_class = ${event.toolClass},
            principal = ${encodePrincipal(event.principal)}, policy_outcome = ${event.outcome},
            policy_rule = ${encodePolicyRule(event.rule)}, policy_table = ${event.tableId},
            policy_raised = ${Number(event.raisedForUnreadableRule)},
            owner_choice = COALESCE(${event.ownerChoice === null ? null : encodeOwnerChoice(event.ownerChoice)}, owner_choice),
            advance_approval = ${event.advanceApproval === null ? null : encodeAdvanceApproval(event.advanceApproval)}
          WHERE run_id = ${event.runId} AND id = ${event.toolCallId}
        `.pipe(Effect.asVoid);
      case 'JudgeVerdictRecorded':
        return sql`
          UPDATE tool_calls SET judge_verdict = ${event.verdict}, judge_reason = ${event.reason},
            judge_failure = ${event.failure}, judge_model_call = ${event.modelCallId},
            judge_sequence = ${sequence}, judge_recorded_at = ${recordedAt}
          WHERE run_id = ${event.runId} AND id = ${event.toolCallId}
        `.pipe(Effect.asVoid);
      case 'ToolCallStarted':
        return Effect.all([
          sql`
            UPDATE tool_calls SET tool_class = ${event.toolClass},
              principal = ${encodePrincipal(event.principal)}, started_step = ${event.step}
            WHERE run_id = ${event.runId} AND id = ${event.toolCallId}
          `,
          sql`UPDATE runs SET last_step = MAX(last_step, ${event.step}) WHERE id = ${event.runId}`,
        ]).pipe(Effect.asVoid);
      case 'ToolCallEnded':
        return Effect.all([
          sql`
            UPDATE tool_calls SET ended_step = ${event.step}, outcome = ${event.outcome},
              duration_ms = ${event.durationMs}, nothing_to_report = ${Number(event.nothingToReport)}
            WHERE run_id = ${event.runId} AND id = ${event.toolCallId}
          `,
          sql`
            INSERT INTO messages (sequence, thread_id, role, text, tool_call_id)
            VALUES (${sequence}, ${event.threadId}, 'tool', ${event.content}, ${event.toolCallId})
          `,
          sql`UPDATE runs SET last_step = MAX(last_step, ${event.step}) WHERE id = ${event.runId}`,
        ]).pipe(Effect.asVoid);
      case 'RunCompleted':
        return Effect.andThen(
          sql`UPDATE runs SET status = 'completed' WHERE id = ${event.runId}`,
          retireApprovals(event.runId),
        );
      case 'RunStopped':
        return Effect.andThen(
          sql`UPDATE runs SET status = 'stopped' WHERE id = ${event.runId}`,
          retireApprovals(event.runId),
        );
      case 'RunFailed':
        return Effect.andThen(
          sql`
            UPDATE runs SET status = 'failed', failure_reason = ${event.reason} WHERE id = ${event.runId}
          `,
          retireApprovals(event.runId),
        );
      case 'ScheduleCreated':
      case 'ScheduleEdited':
      case 'SchedulePaused':
      case 'ScheduleResumed':
      case 'ScheduleDeleted':
      case 'AdvanceApprovalGranted':
      case 'AdvanceApprovalRevoked':
      case 'FiringsSkipped':
      case 'ExecutionStarted':
      case 'ExecutionEnded':
        return scheduleRecords.project(stored);
      case 'CallerPaired':
      case 'CallerToolsChanged':
      case 'CallerKeyRevoked':
      case 'DirectCallDecided':
      case 'DirectCallEnded':
        return callerRecords.project(stored);
      case 'ReportDelivered':
        // The report becomes an entry of its destination Thread's history.
        return Effect.andThen(
          scheduleRecords.project(stored),
          sql`
            INSERT INTO messages (sequence, thread_id, role, text, report)
            VALUES (${sequence}, ${event.threadId}, 'report', ${event.report.text}, ${encodeReportRef(
              {
                scheduleId: event.scheduleId,
                scheduleName: event.scheduleName,
                executionId: event.executionId,
                author: event.report.author,
              },
            )})
          `,
        );
      default: {
        const _exhaustive: never = event;
        return _exhaustive;
      }
    }
  };

  /** A Run that ends retires the Approvals it still waits on, unanswered. */
  const retireApprovals = (runId: string) =>
    sql`UPDATE approvals SET state = 'retired' WHERE run_id = ${runId} AND state = 'waiting'`.pipe(
      Effect.asVoid,
    );

  /** Appends one event to the log with its envelope, then projects it. */
  const append = (event: OdinEvent): Effect.Effect<StoredEvent, StoreError> =>
    Effect.gen(function* () {
      const streamId = streamIdOf(event);
      const [current] = yield* rows(
        StreamVersionRow,
        sql`SELECT COALESCE(MAX(stream_version), 0) AS version FROM events WHERE stream_id = ${streamId}`,
      );
      const streamVersion = (current?.version ?? 0) + 1;
      const eventId = randomUUID();
      const recordedAt = new Date(yield* Clock.currentTimeMillis).toISOString();
      const { type, version, payload } = encodeEventPayload(event);
      const inserted = yield* rows(
        Schema.Struct({ sequence: Schema.Number }),
        sql`
          INSERT INTO events (event_id, stream_id, stream_version, type, version, recorded_at, payload)
          VALUES (${eventId}, ${streamId}, ${streamVersion}, ${type}, ${version}, ${recordedAt}, ${payload})
          RETURNING sequence
        `,
      );
      const sequence = inserted[0]?.sequence;
      if (sequence === undefined) {
        return yield* new StoreError({
          message: 'Thread store: an appended event has no sequence.',
        });
      }
      const stored: StoredEvent = { sequence, eventId, streamId, streamVersion, recordedAt, event };
      yield* project(stored).pipe(Effect.mapError(toStoreError));
      return stored;
    });

  /**
   * Writes one attachment's new content, unless the store already holds it.
   * The id must be the hash of the bytes, so equal bytes are stored once.
   */
  const storeContent = (attachment: AttachmentInput): Effect.Effect<void, StoreError> => {
    if (attachment.kind === 'stored') {
      return Effect.void;
    }
    const { ref, bytes } = attachment;
    if (createHash('sha256').update(bytes).digest('hex') !== ref.id) {
      return Effect.fail(
        new StoreError({
          message: `Thread store: the content id of ${ref.name} is not the hash of its bytes.`,
        }),
      );
    }
    return sql`
      INSERT OR IGNORE INTO attachment_content (id, content_type, bytes)
      VALUES (${ref.id}, ${ref.contentType}, ${bytes})
    `.pipe(Effect.asVoid, Effect.mapError(toStoreError));
  };

  /**
   * Decides one command against the projections and records its events, and
   * the new attachment content Receive Input brings. Runs inside a transaction.
   */
  const decideAndRecord = (command: Command) =>
    Effect.gen(function* () {
      const decision = decide(yield* loadState(command), command);
      if (Result.isFailure(decision)) {
        return yield* decision.failure;
      }
      if (command._tag === 'ReceiveInput') {
        yield* Effect.forEach(command.attachments ?? [], storeContent, { discard: true });
      }
      return yield* Effect.forEach(decision.success, append);
    });

  /** Only a successful Compaction call can write the working brief, in its own transaction. */
  const checkCompaction = (stored: ReadonlyArray<StoredEvent>, call?: ModelCallEnd) =>
    Effect.gen(function* () {
      for (const { event } of stored) {
        if (event._tag !== 'ThreadCompacted') {
          continue;
        }
        const matching = yield* sql`
          SELECT id FROM model_calls WHERE id = ${event.modelCallId}
            AND run_id = ${event.runId} AND thread_id = ${event.threadId}
            AND purpose = 'compaction' AND ended_at IS NULL
        `;
        const summary = call?.response
          .map(({ text }) => text)
          .join('')
          .trim();
        if (
          matching.length !== 1 ||
          stored.length !== 1 ||
          call?.id !== event.modelCallId ||
          call.outcome !== 'finished' ||
          summary !== event.summary
        ) {
          return yield* new CommandRejected({
            rule: 'InvalidCompaction',
            message:
              'Only the successful end of this Run’s Compaction call can set its working brief.',
          });
        }
      }
    });

  /** Record the commands and any Model call end together, then publish the committed events. */
  const recordInTransaction = (
    commands: ReadonlyArray<Command>,
    call?: ModelCallEnd,
  ): Effect.Effect<ReadonlyArray<StoredEvent>, CommandRejected | StoreError> =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const stored = (yield* Effect.forEach(commands, decideAndRecord)).flat();
          yield* checkCompaction(stored, call);
          if (call !== undefined) {
            const events = stored.flatMap(({ event, eventId }) =>
              'modelCallId' in event && event.modelCallId === call.id ? [eventId] : [],
            );
            yield* modelCallRecords.end(call, events);
          }
          yield* sql.afterCommit(PubSub.publishAll(committed, stored).pipe(Effect.asVoid));
          return stored;
        }),
      )
      .pipe(Effect.catchTag('SqlError', (error) => Effect.fail(toStoreError(error))));

  const executeAll = (commands: ReadonlyArray<Command>) => recordInTransaction(commands);

  const messagesQuery = (threadId: string, from: number) =>
    rows(
      MessageRow,
      sql`
        SELECT m.sequence, m.role, m.text, m.attachments, m.tool_calls AS toolCalls,
          m.tool_call_id AS toolCallId, m.report,
          CASE WHEN m.role = 'user' THEN (
            SELECT json_extract(e.payload, '$.principal.name') FROM events e
            WHERE e.sequence = m.sequence
              AND json_extract(e.payload, '$.principal.kind') = 'caller') END AS caller
        FROM messages m
        WHERE m.thread_id = ${threadId} AND m.sequence >= ${from} ORDER BY m.sequence
      `,
    );

  const contextPointer = (threadId: string) =>
    Effect.map(
      first(
        Schema.Struct({ sequence: Schema.Number }),
        sql`SELECT sequence FROM context_pointers WHERE thread_id = ${threadId}`,
      ),
      Option.map((row) => row.sequence),
    );

  // The inputs projection is filled in log order, live and by a rebuild, so
  // its rowid orders a Thread's Inputs. Only the owner's chat Inputs are read.
  const ownerMessages = (threadId: string) =>
    Effect.map(
      rows(
        Schema.Struct({ content: Schema.fromJsonString(InputContent) }),
        sql`
          SELECT content FROM inputs
          WHERE thread_id = ${threadId} AND json_extract(principal, '$.kind') = 'owner'
            AND json_extract(content, '$.kind') = 'chat'
          ORDER BY rowid
        `,
      ),
      (found): ReadonlyArray<OwnerMessage> =>
        found.map(({ content }) => ({ text: content.text, attachments: content.attachments })),
    );

  // A Thread with no pointer has no messages either.
  const contextMessages = (threadId: string) =>
    Effect.flatMap(contextPointer(threadId), (pointer) =>
      Option.match(pointer, {
        onNone: () => Effect.succeed([]),
        onSome: (from) => messagesQuery(threadId, from),
      }),
    );

  const threadAttachments = (threadId: string) =>
    rows(
      Schema.Struct({
        sequence: Schema.Number,
        attachments: Schema.fromJsonString(AttachmentRefs),
      }),
      sql`
        SELECT sequence, attachments FROM messages
        WHERE thread_id = ${threadId} AND attachments <> '[]' ORDER BY sequence
      `,
    );

  const returnedAttachmentReads = (threadId: string) =>
    rows(
      Schema.Struct({ id: Schema.String, contentId: Schema.String }),
      sql`
        SELECT id, json_extract(arguments, '$.id') AS contentId FROM tool_calls
        WHERE run_id = (SELECT id FROM runs WHERE thread_id = ${threadId} ORDER BY rowid DESC LIMIT 1)
          AND name = 'read_attachment' AND outcome = 'returned'
          AND CASE WHEN json_valid(arguments) THEN json_type(arguments, '$.id') = 'text' ELSE 0 END
        ORDER BY ended_step
      `,
    );

  /** Only replies send originals. Even a covered Attachment can be reopened by the current Run. */
  const heldInContext = (threadId: string, modelCallId: string) =>
    Effect.gen(function* () {
      const replies =
        yield* sql`SELECT id FROM model_calls WHERE id = ${modelCallId} AND purpose = 'reply'`.pipe(
          Effect.mapError(toStoreError),
        );
      if (replies.length === 0) {
        return [];
      }
      const messages = yield* contextMessages(threadId);
      const latest = messages.findLast((m) => m.role === 'user');
      const ids = new Set((yield* returnedAttachmentReads(threadId)).map((read) => read.contentId));
      for (const message of messages) {
        for (const ref of message.attachments) {
          if (
            message === latest ||
            (ref.contentType === textContentType && ref.size <= inlineTextLimit)
          ) {
            ids.add(ref.id);
          }
        }
      }
      const held = yield* Effect.forEach([...ids], (id) =>
        rows(
          Schema.Struct({ id: Schema.String, ...ContentRow.fields }),
          sql`SELECT id, content_type AS contentType, bytes FROM attachment_content WHERE id = ${id}`,
        ),
      );
      return held.flat();
    });

  const readEvents = (query: Effect.Effect<ReadonlyArray<unknown>, SqlError>) =>
    Effect.gen(function* () {
      const stored = yield* rows(EventRow, query);
      return yield* Effect.forEach(stored, (row) =>
        decodeStoredEvent(row).pipe(
          Effect.map((event): StoredEvent => ({
            sequence: row.sequence,
            eventId: row.event_id,
            streamId: row.stream_id,
            streamVersion: row.stream_version,
            recordedAt: row.recorded_at,
            event,
          })),
          Effect.mapError(toStoreError),
        ),
      );
    });

  const events = readEvents(sql`SELECT * FROM events ORDER BY sequence`);

  // Read from the log, so a table recorded at version 1 reads with its source.
  const policyTable = Effect.map(
    readEvents(
      sql`SELECT * FROM events WHERE stream_id = ${policyStream} ORDER BY stream_version DESC LIMIT 1`,
    ),
    ([last]) =>
      Option.fromNullishOr(last).pipe(
        Option.flatMap(({ event, recordedAt }) =>
          event._tag === 'PolicyTableRecorded'
            ? Option.some<RecordedPolicyTable>({
                tableId: event.tableId,
                table: event.table,
                source: event.source,
                recordedAt,
              })
            : Option.none(),
        ),
      ),
  );

  // A single SQLite snapshot. For other Threads, only the title and
  // latest exchange are needed. Never load their assistant text.
  const chatView = (name: string, selected?: string) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const directory = (yield* topics(name)).toSorted(
            (a, b) => topicOrder.compare(a.name, b.name) || a.id.localeCompare(b.id),
          );
          const filings = yield* rows(
            FilingRow,
            sql`SELECT f.thread_id AS threadId,f.topic_id AS topicId,f.pinned,f.settled_at AS settledAt,f.auto_settled_sequence AS autoSettledSequence FROM thread_filing f JOIN threads t ON t.id=f.thread_id WHERE t.agent_name=${name}`,
          );
          const given = yield* rows(
            GivenTitleRow,
            sql`SELECT id AS threadId, title FROM threads WHERE agent_name=${name} AND title IS NOT NULL`,
          );
          const log = yield* readEvents(sql`
    WITH visible AS (
      SELECT id, 'thread:' || id AS stream,
        (SELECT MIN(sequence) FROM messages WHERE thread_id = threads.id AND role = 'user') AS first_input,
        (SELECT MAX(sequence) FROM messages WHERE thread_id = threads.id AND role = 'user') AS last_input,
        (SELECT MIN(sequence) FROM messages WHERE thread_id = threads.id AND role = 'report') AS first_report,
        (SELECT MAX(sequence) FROM messages WHERE thread_id = threads.id AND role = 'report') AS last_report
      FROM threads WHERE agent_name = ${name}
    )
    SELECT e.* FROM visible v JOIN events e ON e.stream_id = v.stream
    WHERE v.id = ${selected ?? null} OR e.sequence = v.first_input
      OR e.sequence = v.first_report OR e.sequence = v.last_report
      OR (e.sequence >= v.last_input AND e.type NOT IN ('AssistantMessageRecorded', 'ReportDelivered'))
    ORDER BY e.sequence
  `);
          // The execution keeps its rule even if the Schedule changes before delivery.
          const ran = new Map(
            selected === undefined
              ? []
              : (yield* rows(
                  ReportRunRow,
                  sql`SELECT id, started_at AS startedAt, json_extract(scope, '$.definition.rule') AS rule
                      FROM schedule_executions WHERE destination = ${selected} AND delivered_at IS NOT NULL`,
                )).map((row) => [row.id, row]),
          );
          const waitingCalls = yield* rows(
            WaitingCallRow,
            sql`SELECT c.run_id AS runId, c.id AS toolCallId, c.arguments
                FROM approvals a JOIN tool_calls c ON c.run_id = a.run_id AND c.id = a.tool_call_id
                WHERE a.state = 'waiting'`,
          );
          return chatViewOf(
            log,
            selected,
            // Counted from the filings: the list leaves out a Thread that holds nothing yet.
            directory.map((topic) => ({
              ...topic,
              members: filings.filter((row) => row.topicId === topic.id).length,
            })),
            new Map(filings.map((row) => [row.threadId, filingOf(row)])),
            new Map(given.map((row) => [row.threadId, row.title])),
            ({ executionId, deliveredAt }) => {
              const found = ran.get(executionId);
              return {
                ranAt: found?.startedAt ?? deliveredAt,
                rule: found?.rule ?? null,
              };
            },
            waitingCalls,
          );
        }),
      )
      .pipe(Effect.catchTag('SqlError', (error) => Effect.fail(toStoreError(error))));

  const rebuildProjections: Effect.Effect<void, StoreError> = sql
    .withTransaction(
      Effect.gen(function* () {
        yield* sql`DELETE FROM topics`;
        yield* sql`DELETE FROM thread_filing`;
        yield* sql`DELETE FROM agent_sections`;
        yield* sql`DELETE FROM agents`;
        yield* sql`DELETE FROM threads`;
        yield* sql`DELETE FROM inputs`;
        yield* sql`DELETE FROM runs`;
        yield* sql`DELETE FROM messages`;
        yield* sql`DELETE FROM context_pointers`;
        yield* sql`DELETE FROM tool_calls`;
        yield* sql`DELETE FROM policy_tables`;
        yield* sql`DELETE FROM approvals`;
        yield* historySearch.clear;
        yield* scheduleRecords.clear;
        yield* callerRecords.clear;
        yield* requestRecords.clear;
        const log = yield* events;
        yield* Effect.forEach(log, project, { discard: true });
      }),
    )
    .pipe(Effect.catchTag('SqlError', (error) => Effect.fail(toStoreError(error))));

  return ThreadStore.of({
    consolidations: consolidationRecords(sql),
    logins: ownerLogins(sql),
    execute: (command) => executeAll([command]),
    executeAll,
    agent: (name) =>
      Effect.map(
        agent(name),
        Option.map((row): AgentRecord => ({
          name: row.name,
          instructions: row.instructions,
          model: row.model,
        })),
      ),
    thread,
    run,
    runningRun,
    runningRuns,
    approvals: (threadId) =>
      Effect.map(
        rows(
          ApprovalRow,
          sql`SELECT ${sql.literal(approvalColumns)} FROM approvals WHERE thread_id = ${threadId} ORDER BY sequence`,
        ),
        (found) => found.map(toApproval),
      ),
    approval: (id) =>
      Effect.map(
        first(
          ApprovalRow,
          sql`SELECT ${sql.literal(approvalColumns)} FROM approvals WHERE id = ${id}`,
        ),
        Option.map(toApproval),
      ),
    attachmentContent: (id) =>
      first(
        ContentRow,
        sql`SELECT content_type AS contentType, bytes FROM attachment_content WHERE id = ${id}`,
      ),
    threadMessages: (threadId) => messagesQuery(threadId, 0),
    threadAttachments,
    returnedAttachmentReads,
    contextMessages,
    ownerMessages,
    openToolCalls: (runId) => toolCallsOf(runId, true),
    threadFiling: ({ agentName, threadId }) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const [shown] = yield* rows(
              ShownTitleRow,
              sql`
                SELECT ${titleOfThread(sql, 't.id')} AS title, t.title_by_owner AS titleByOwner,
                  COALESCE((SELECT f.topic_by_owner FROM thread_filing f WHERE f.thread_id = t.id), 0) AS topicByOwner
                FROM threads t WHERE t.id=${threadId} AND t.agent_name=${agentName}
              `,
            );
            if (shown === undefined) {
              return Option.none();
            }
            return Option.some({
              title: shown.title,
              titleByOwner: shown.titleByOwner === 1,
              topicId: (yield* filing(threadId)).topicId,
              topicByOwner: shown.topicByOwner === 1,
              topics: yield* topics(agentName),
            });
          }),
        )
        .pipe(Effect.catchTag('SqlError', (error) => Effect.fail(toStoreError(error)))),
    runPrincipal: (runId) =>
      Effect.map(
        first(
          Schema.Struct({ principal: Schema.fromJsonString(Principal) }),
          sql`SELECT i.principal FROM runs r JOIN inputs i ON i.id = r.input_id WHERE r.id = ${runId}`,
        ),
        Option.map((row) => row.principal),
      ),
    contextPointer,
    workingBrief: (threadId) =>
      Effect.map(
        rows(
          Schema.Struct({ summary: Schema.NullOr(Schema.String) }),
          sql`SELECT summary FROM context_pointers WHERE thread_id = ${threadId}`,
        ),
        ([row]) => row?.summary ?? null,
      ),
    startModelCall: (call) => modelCallRecords.start(call).pipe(Effect.mapError(toStoreError)),
    recordContext: ({ modelCallId, threadId, body }) =>
      Effect.flatMap(heldInContext(threadId, modelCallId), (held) =>
        modelCallRecords.recordContext(modelCallId, body, held).pipe(Effect.mapError(toStoreError)),
      ),
    endModelCall: (call, commands) => recordInTransaction(commands, call),
    modelCalls: (runId) => modelCallRecords.ofRun(runId).pipe(Effect.mapError(toStoreError)),
    contextRequest: (modelCallId) =>
      modelCallRecords.request(modelCallId).pipe(Effect.mapError(toStoreError)),
    searchHistory: ({ agentName, query, limit = 10, skip = 0 }) =>
      historySearch.search({ agentName, query, limit, skip }).pipe(Effect.mapError(toStoreError)),
    readThreadHistory: ({ limit = 20, skip = 0, ...read }) =>
      historyPages.readThread({ ...read, limit, skip }).pipe(Effect.mapError(toStoreError)),
    listThreads: ({ limit = 20, skip = 0, ...list }) =>
      historyPages.listThreads({ ...list, limit, skip }).pipe(Effect.mapError(toStoreError)),
    chatView,
    revision: Effect.map(
      first(
        Schema.Struct({ event_id: Schema.String }),
        sql`SELECT event_id FROM events ORDER BY sequence DESC LIMIT 1`,
      ),
      (last) => Option.getOrUndefined(last)?.event_id ?? '',
    ),
    events,
    policyTable,
    judgeVerdicts: ({ agentName, limit = 20 }) =>
      judgeVerdicts.latest(agentName, limit).pipe(Effect.mapError(toStoreError)),
    sections: readEvents(
      sql`SELECT e.* FROM agent_sections s JOIN events e ON e.event_id=s.event_id ORDER BY s.section`,
    ),
    hostedId: Effect.map(
      first(
        SectionRow,
        sql`SELECT agent_id AS agentId, section, event_id AS revision FROM agent_sections LIMIT 1`,
      ),
      Option.map((row) => row.agentId),
    ),
    rebuildProjections,
    subscribe: PubSub.subscribe(committed),
    schedule: (id) =>
      scheduleRecords
        .schedule(id)
        .pipe(
          Effect.map(Option.filter((record) => record.status !== 'deleted')),
          Effect.mapError(toStoreError),
        ),
    schedules: (agentName) =>
      scheduleRecords.schedulesOf(agentName).pipe(Effect.mapError(toStoreError)),
    execution: (id) => scheduleRecords.execution(id).pipe(Effect.mapError(toStoreError)),
    executions: ({ scheduleId, limit = 20, skip = 0 }) =>
      scheduleRecords.executionsOf(scheduleId, limit, skip).pipe(Effect.mapError(toStoreError)),
    skippedFirings: (scheduleId, limit = 20) =>
      scheduleRecords.skippedOf(scheduleId, limit).pipe(Effect.mapError(toStoreError)),
    activeExecutions: scheduleRecords.activeExecutions.pipe(Effect.mapError(toStoreError)),
    pendingReports: scheduleRecords.pendingReports.pipe(Effect.mapError(toStoreError)),
    callers: callerRecords.callers.pipe(Effect.mapError(toStoreError)),
    callerByKey: (keyHash) =>
      callerRecords.callerBy('key_hash', keyHash).pipe(Effect.mapError(toStoreError)),
    directCalls: (caller, { limit = 20, skip = 0 } = {}) =>
      callerRecords.directCallsOf(caller, limit, skip).pipe(Effect.mapError(toStoreError)),
    request: ({ caller, id }) =>
      requestRecords.request(caller, id).pipe(Effect.mapError(toStoreError)),
    requests: ({ caller, limit }) =>
      requestRecords.requestsOf(caller, limit).pipe(Effect.mapError(toStoreError)),
    failureReason: (runId) =>
      Effect.map(
        rows(
          Schema.Struct({ reason: Schema.NullOr(Schema.String) }),
          sql`SELECT failure_reason AS reason FROM runs WHERE id = ${runId}`,
        ),
        ([row]) => row?.reason ?? null,
      ),
    runToolCalls: (runId) =>
      Effect.map(
        rows(
          RunToolCallRow,
          sql`
            SELECT c.id, c.name, c.tool_class AS toolClass, c.arguments, c.reply_step AS replyStep, c.policy_outcome AS decision,
              c.judge_verdict AS verdict, c.advance_approval AS advanceApproval, c.outcome,
              (SELECT m.text FROM messages m WHERE m.thread_id = c.thread_id AND m.role = 'tool'
                AND m.tool_call_id = c.id ORDER BY m.sequence DESC LIMIT 1) AS content,
              COALESCE(c.nothing_to_report, 0) AS nothingToReport, c.duration_ms AS durationMs
            FROM tool_calls c WHERE c.run_id = ${runId} ORDER BY c.reply_step, c.position
          `,
        ),
        (found) => found.map((row) => ({ ...row, nothingToReport: row.nothingToReport === 1 })),
      ),
    pointerAt: (threadId, through) =>
      Effect.map(
        rows(
          Schema.Struct({ next: Schema.Number, summary: Schema.String }),
          sql`
            SELECT json_extract(payload, '$.next') AS next, json_extract(payload, '$.summary') AS summary
            FROM events WHERE stream_id = ${`thread:${threadId}`} AND type = 'ThreadCompacted'
              AND sequence <= ${through}
            ORDER BY sequence DESC LIMIT 1
          `,
        ),
        ([last]) =>
          last === undefined
            ? { from: 0, summary: null }
            : { from: last.next, summary: last.summary },
      ),
  });
});

/** Fails with StoreTooNew when the store at `file` holds a migration this server does not know. */
function refuseNewerStore(file: string) {
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const table = yield* sql`SELECT name FROM sqlite_schema WHERE name = 'effect_sql_migrations'`;
    if (table.length === 0) {
      return;
    }
    const [newest] = yield* sql<{ readonly id: number | null }>`
      SELECT max(migration_id) AS id FROM effect_sql_migrations
    `;
    const known = (yield* threadStoreMigrations).map(([id]) => id);
    if ((newest?.id ?? 0) > Math.max(...known)) {
      return yield* new StoreTooNew({ file });
    }
  });
}

/**
 * The Thread store on the SQLite database at `file`, created and migrated when
 * needed. Fails with StoreTooNew, and migrates and records nothing, when a newer
 * server has migrated it. The SqlClient it opens is provided too.
 */
export function threadStoreLayer({ file }: { readonly file: string }) {
  const sqlite = SqliteClient.layer({ filename: file });
  // Checked first, because the migrator passes over a migration it does not know.
  const migrated = SqliteMigrator.layer({ loader: threadStoreMigrations }).pipe(
    Layer.provide(Layer.effectDiscard(refuseNewerStore(file))),
    Layer.provide(sqlite),
  );
  return Layer.effect(ThreadStore, makeThreadStore).pipe(
    Layer.provide(migrated),
    Layer.provideMerge(sqlite),
  );
}

function keyed<A>(record: Option.Option<A>, key: (record: A) => string): ReadonlyMap<string, A> {
  return Option.match(record, {
    onNone: () => new Map(),
    onSome: (value) => new Map([[key(value), value]]),
  });
}

const scheduleCommands: ReadonlySet<string> = new Set([
  'CreateSchedule',
  'EditSchedule',
  'PauseSchedule',
  'ResumeSchedule',
  'DeleteSchedule',
  'GrantAdvanceApproval',
  'RevokeAdvanceApproval',
  'SkipFirings',
  'StartExecution',
  'EndExecution',
  'DeliverReport',
] satisfies ReadonlyArray<ScheduleCommand['_tag']>);

function isScheduleCommand(command: Command): command is ScheduleCommand {
  return scheduleCommands.has(command._tag);
}

const callerCommands: ReadonlySet<string> = new Set([
  'PairCaller',
  'SetCallerTools',
  'RevokeCallerKey',
  'DecideDirectCall',
  'EndDirectCall',
] satisfies ReadonlyArray<CallerCommand['_tag']>);

const requestCommands: ReadonlySet<string> = new Set([
  'SendRequest',
  'RunRequestAgain',
] satisfies ReadonlyArray<RequestCommand['_tag']>);

function isRequestCommand(command: Command): command is RequestCommand {
  return requestCommands.has(command._tag);
}

function isCallerCommand(command: Command): command is CallerCommand {
  return callerCommands.has(command._tag);
}
