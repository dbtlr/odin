import { Data, Effect, Schema } from 'effect';
import {
  AdvanceApproval,
  ExecutionOutcome,
  ExecutionScope,
  ScheduleDefinition,
  ScheduleReport,
} from '../schedules/model.ts';

// Odin's own event types. Every stored event stays decodable for
// good: a schema here never changes in place. A change adds the
// next version and a step in `decodeStoredEvent` that upgrades the previous one.

/** How an Agent reached its model when the event was recorded. A copy of the config shape, so a config change never changes stored events. */
const StoredModelSelection = Schema.Struct({
  provider: Schema.Literal('openai-compatible'),
  baseURL: Schema.String,
  model: Schema.String,
  apiKeyEnv: Schema.String,
});

/** The owner, who answers Approvals, stops Runs and renames Threads by hand. */
export const OwnerPrincipal = Schema.Struct({ kind: Schema.Literal('owner') });
export type OwnerPrincipal = typeof OwnerPrincipal.Type;

const SchedulePrincipal = Schema.Struct({
  kind: Schema.Literal('schedule'),
  scheduleId: Schema.String,
});

/** The Principals of the events written before a Caller could send a Request. */
const principalBeforeCallers = Schema.Union([OwnerPrincipal, SchedulePrincipal]);

/** A Caller, by the name the owner approved when it paired. */
export const CallerPrincipal = Schema.Struct({
  kind: Schema.Literal('caller'),
  name: Schema.String,
});
export type CallerPrincipal = typeof CallerPrincipal.Type;

/**
 * Who is behind an Input, a firing or a tool call: the owner in chat, a
 * Schedule under its stable id, or a Caller. Only the owner acts as the owner.
 */
export const Principal = Schema.Union([OwnerPrincipal, SchedulePrincipal, CallerPrincipal]);
export type Principal = typeof Principal.Type;

/** One Attachment as an event names it: its content id, never its bytes. */
const StoredAttachmentRef = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  contentType: Schema.String,
  size: Schema.Number,
});

const inputBeforeRequests = Schema.Struct({
  kind: Schema.Literals(['chat', 'firing']),
  text: Schema.String,
  attachments: Schema.Array(StoredAttachmentRef),
});

/**
 * What an Input carries: its kind, its text and its attachments in order. A
 * chat message is the owner's. A firing is a Schedule's and a Request is a
 * Caller's, and neither has attachments. Every Input of one Request, the ones
 * that run it again included, names its `requestId`.
 */
export const InputContent = Schema.Union([
  inputBeforeRequests,
  Schema.Struct({
    kind: Schema.Literal('request'),
    requestId: Schema.String,
    text: Schema.String,
    attachments: Schema.Array(StoredAttachmentRef),
  }),
]);
export type InputContent = typeof InputContent.Type;

export const AgentConfigured = Schema.TaggedStruct('AgentConfigured', {
  name: Schema.String,
  instructions: Schema.String,
  model: StoredModelSelection,
});

// Keep the stored shapes independent of server configuration and request validation.
const strings = Schema.Array(Schema.String);
const identity = {
  name: Schema.String,
  avatar: Schema.optionalKey(Schema.String),
  image: Schema.optionalKey(Schema.String),
};
const otherSections = [
  Schema.Struct({ kind: Schema.Literal('instructions'), value: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal('model'),
    value: Schema.Struct({
      provider: Schema.String,
      model: Schema.String,
      checkedAt: Schema.optionalKey(Schema.String),
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal('phrases'),
    value: Schema.Struct({
      thinking: strings,
      replying: strings,
      waiting: strings,
      'waiting.approval': strings,
      'waiting.question': strings,
      'waiting.secret': strings,
    }),
  }),
] as const;
const sectionV1 = Schema.TaggedStruct('AgentSectionSaved', {
  agentId: Schema.String,
  section: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal('identity'),
      value: Schema.Struct({ ...identity, color: Schema.String }),
    }),
    ...otherSections,
  ]),
});
export const AgentSection = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('identity'), value: Schema.Struct(identity) }),
  ...otherSections,
]);
export type AgentSection = typeof AgentSection.Type;
export const AgentSectionSaved = Schema.TaggedStruct('AgentSectionSaved', {
  agentId: Schema.String,
  section: AgentSection,
});

const TopicCreated = Schema.TaggedStruct('TopicCreated', {
  agentId: Schema.String,
  topicId: Schema.String,
  name: Schema.String,
});
const threadMovedV1 = Schema.TaggedStruct('ThreadMoved', {
  threadId: Schema.String,
  topicId: Schema.NullOr(Schema.String),
});

/**
 * Who moved a Thread: the owner, the Agent's `move_thread` in a Run, the
 * Topic chosen when the Thread was started, or a move recorded before
 * version 2, whose source the log does not hold.
 */
export const MoveSource = Schema.Literals(['owner', 'agent', 'new-thread', 'earlier']);
export type MoveSource = typeof MoveSource.Type;

/** A Thread moved to a Topic, or to Unfiled when `topicId` is null, by `source` (docs/thread-store.md, "The owner's choices"). */
const ThreadMoved = Schema.TaggedStruct('ThreadMoved', {
  threadId: Schema.String,
  topicId: Schema.NullOr(Schema.String),
  source: MoveSource,
});
const ThreadPinSet = Schema.TaggedStruct('ThreadPinSet', {
  threadId: Schema.String,
  pinned: Schema.Boolean,
});

const threadSettledV1 = Schema.TaggedStruct('ThreadSettled', { threadId: Schema.String });
const ThreadSettled = Schema.TaggedStruct('ThreadSettled', {
  threadId: Schema.String,
  runId: Schema.optionalKey(Schema.String),
});
const ThreadReturned = Schema.TaggedStruct('ThreadReturned', { threadId: Schema.String });

const threadRenamedV1 = Schema.TaggedStruct('ThreadRenamed', {
  threadId: Schema.String,
  principal: OwnerPrincipal,
  title: Schema.String,
});

/** Who renamed a Thread: the owner, or the Agent's `rename_thread` in a Run. */
export const RenameSource = Schema.Literals(['owner', 'agent']);
export type RenameSource = typeof RenameSource.Type;

const threadRenamedV2 = Schema.TaggedStruct('ThreadRenamed', {
  threadId: Schema.String,
  principal: OwnerPrincipal,
  title: Schema.String,
  source: RenameSource,
});

/** Who can be behind a rename: the owner, or the Caller whose Request's Run made it. */
export const RenamePrincipal = Schema.Union([OwnerPrincipal, CallerPrincipal]);
export type RenamePrincipal = typeof RenamePrincipal.Type;

/**
 * A Thread given a title, which shows in place of the one from its first
 * Input. `principal` is the owner for the owner's own rename, and the
 * Principal of the Run's Input for the Agent's. Version 2 had only the owner.
 */
const ThreadRenamed = Schema.TaggedStruct('ThreadRenamed', {
  threadId: Schema.String,
  principal: RenamePrincipal,
  title: Schema.String,
  source: RenameSource,
});

const TopicRemoved = Schema.TaggedStruct('TopicRemoved', {
  agentId: Schema.String,
  topicId: Schema.String,
});

const TopicRenamed = Schema.TaggedStruct('TopicRenamed', {
  agentId: Schema.String,
  topicId: Schema.String,
  name: Schema.String,
});

export const ThreadOpened = Schema.TaggedStruct('ThreadOpened', {
  threadId: Schema.String,
  agentName: Schema.String,
});

const inputReceivedV1 = Schema.TaggedStruct('InputReceived', {
  threadId: Schema.String,
  inputId: Schema.String,
  principal: OwnerPrincipal,
  input: Schema.Struct({ kind: Schema.Literal('chat'), text: Schema.String }),
});

const inputReceivedV2 = Schema.TaggedStruct('InputReceived', {
  threadId: Schema.String,
  inputId: Schema.String,
  principal: OwnerPrincipal,
  input: Schema.Struct({
    kind: Schema.Literal('chat'),
    text: Schema.String,
    attachments: Schema.Array(StoredAttachmentRef),
  }),
});

const inputReceivedV3 = Schema.TaggedStruct('InputReceived', {
  threadId: Schema.String,
  inputId: Schema.String,
  principal: principalBeforeCallers,
  input: inputBeforeRequests,
});

/**
 * An Input: the owner's chat message, a Schedule firing that starts the Run
 * of an execution in its private history, or a Caller's Request, each under
 * its own Principal. Version 3 had no Requests.
 */
export const InputReceived = Schema.TaggedStruct('InputReceived', {
  threadId: Schema.String,
  inputId: Schema.String,
  principal: Principal,
  input: InputContent,
});

/**
 * What was in force for a Run when it started or continued: the
 * revision of each Agent section, the model selection, and the server's
 * version. A provider key's value is never part of it.
 */
export const RunInForce = Schema.Struct({
  sections: Schema.Struct({
    identity: Schema.String,
    instructions: Schema.String,
    model: Schema.String,
    phrases: Schema.String,
  }),
  model: Schema.Struct({ provider: Schema.String, model: Schema.String }),
  serverVersion: Schema.String,
});
export type RunInForce = typeof RunInForce.Type;

const runStartedV1 = Schema.TaggedStruct('RunStarted', {
  threadId: Schema.String,
  runId: Schema.String,
  inputId: Schema.String,
});

/** A Run's start. `inForce` is null only for a Run recorded before version 2. */
export const RunStarted = Schema.TaggedStruct('RunStarted', {
  threadId: Schema.String,
  runId: Schema.String,
  inputId: Schema.String,
  inForce: Schema.NullOr(RunInForce),
});

const runContinuedV1 = Schema.TaggedStruct('RunContinued', {
  threadId: Schema.String,
  runId: Schema.String,
  step: Schema.Number,
  liveOutputId: Schema.String,
  inForce: RunInForce,
});

/**
 * A Run continues under its own id from `step`, its last recorded step (0
 * when it has none), with a new live output: after a
 * restart cut it off, or after the owner answered every Approval it waited
 * on. Only a continuation after a restart counts toward the bound of two
 * attempts per step. A Run continued before version 2 continued after a
 * restart.
 */
export const RunContinued = Schema.TaggedStruct('RunContinued', {
  threadId: Schema.String,
  runId: Schema.String,
  step: Schema.Number,
  liveOutputId: Schema.String,
  inForce: RunInForce,
  cause: Schema.Literals(['restart', 'answer']),
});

/** A working brief covers messages through `through`. `next` is the first retained Input. */
export const ThreadCompacted = Schema.TaggedStruct('ThreadCompacted', {
  threadId: Schema.String,
  runId: Schema.String,
  through: Schema.Number,
  next: Schema.Number,
  summary: Schema.String,
  modelCallId: Schema.String,
});

const assistantMessageV1 = Schema.TaggedStruct('AssistantMessageRecorded', {
  threadId: Schema.String,
  runId: Schema.String,
  messageId: Schema.String,
  text: Schema.String,
});

const assistantMessageV2 = Schema.TaggedStruct('AssistantMessageRecorded', {
  threadId: Schema.String,
  runId: Schema.String,
  step: Schema.Number,
  modelCallId: Schema.NullOr(Schema.String),
  messageId: Schema.String,
  text: Schema.String,
});

/** The risk level of a tool (docs/glossary.md, Tool class). */
export const ToolClass = Schema.Literals(['read', 'reversible-scoped', 'consequential']);
export type ToolClass = typeof ToolClass.Type;

/** One tool call as the model wrote it: its id, the tool's name, and its arguments as JSON text. */
export const RequestedToolCall = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  arguments: Schema.String,
});
export type RequestedToolCall = typeof RequestedToolCall.Type;

/**
 * A model message with the `assistant` role, the Agent's reply, recorded as a
 * step of its Run with the tool calls it made. `modelCallId` names the Model
 * call that produced it, and is null only for a reply recorded before version
 * 2. A reply recorded before version 3 called no tool.
 */
export const AssistantMessageRecorded = Schema.TaggedStruct('AssistantMessageRecorded', {
  threadId: Schema.String,
  runId: Schema.String,
  step: Schema.Number,
  modelCallId: Schema.NullOr(Schema.String),
  messageId: Schema.String,
  text: Schema.String,
  toolCalls: Schema.Array(RequestedToolCall),
});

/** What the Policy gives a tool call, from loosest to strictest. */
export const PolicyOutcome = Schema.Literals(['allow', 'review', 'ask', 'deny']);
export type PolicyOutcome = typeof PolicyOutcome.Type;

/**
 * Which Principals a Policy rule matches: any, every Principal of one kind,
 * or one named Caller, Schedule or Trigger. The owner has no name.
 */
export const PrincipalSelector = Schema.Union([
  Schema.Struct({ match: Schema.Literal('any') }),
  Schema.Struct({
    match: Schema.Literal('kind'),
    kind: Schema.Literals(['owner', 'caller', 'schedule', 'trigger']),
  }),
  Schema.Struct({
    match: Schema.Literal('named'),
    kind: Schema.Literals(['caller', 'schedule', 'trigger']),
    name: Schema.String,
  }),
]);
export type PrincipalSelector = typeof PrincipalSelector.Type;

/** Which tools a Policy rule matches: any, every tool of one Tool class, or one named tool. */
export const ToolSelector = Schema.Union([
  Schema.Struct({ match: Schema.Literal('any') }),
  Schema.Struct({ match: Schema.Literal('class'), toolClass: ToolClass }),
  Schema.Struct({ match: Schema.Literal('named'), name: Schema.String }),
]);
export type ToolSelector = typeof ToolSelector.Type;

/**
 * The Policy table keeps each rule’s position in the list, counted from 1,
 * and the default rows that rank below the rules. Unreadable rules keep the
 * original text and the problem. A null `rule` means the whole section
 * could not be read.
 */
export const PolicyTable = Schema.Struct({
  rules: Schema.Array(
    Schema.Struct({
      rule: Schema.Number,
      principal: PrincipalSelector,
      tool: ToolSelector,
      workspace: Schema.NullOr(Schema.String),
      outcome: PolicyOutcome,
    }),
  ),
  unreadable: Schema.Array(
    Schema.Struct({
      rule: Schema.NullOr(Schema.Number),
      problem: Schema.String,
      written: Schema.String,
    }),
  ),
  defaults: Schema.Array(
    Schema.Struct({
      row: Schema.String,
      principal: PrincipalSelector,
      tool: ToolSelector,
      outcome: PolicyOutcome,
    }),
  ),
});
export type PolicyTable = typeof PolicyTable.Type;

/** `file` identifies an explicit rule by position, even after the owner saves it in Settings. */
export const PolicyRuleRef = Schema.Union([
  Schema.Struct({ source: Schema.Literal('file'), rule: Schema.Number }),
  Schema.Struct({ source: Schema.Literal('default'), row: Schema.String }),
]);
export type PolicyRuleRef = typeof PolicyRuleRef.Type;

const policyTableRecordedV1 = Schema.TaggedStruct('PolicyTableRecorded', {
  tableId: Schema.String,
  table: PolicyTable,
});

/**
 * Where a recorded Policy table came from: the configuration file that set
 * up the store, the owner's save from the Policy page, or a start that
 * recorded the server's new default rows under the same rules.
 */
export const PolicyTableSource = Schema.Literals(['file', 'owner', 'server']);
export type PolicyTableSource = typeof PolicyTableSource.Type;

/**
 * A Policy table recorded in the store, which is in force until the next one.
 * `tableId` names it by its table alone, never by its source. Version 1 was
 * set up from the configuration file, so it reads as `file`.
 */
export const PolicyTableRecorded = Schema.TaggedStruct('PolicyTableRecorded', {
  tableId: Schema.String,
  table: PolicyTable,
  source: PolicyTableSource,
});

/** Which of the owner's choices a tool's check protects: a Thread's title, its Topic, or what a Schedule may do. */
export const OwnerChoice = Schema.Literals(['title', 'topic', 'schedule']);
export type OwnerChoice = typeof OwnerChoice.Type;

const titleCheck = Schema.Struct({
  choice: Schema.Literal('title'),
  value: Schema.String,
  byOwner: Schema.Boolean,
  raised: Schema.Boolean,
});
const topicCheck = Schema.Struct({
  choice: Schema.Literal('topic'),
  value: Schema.NullOr(Schema.String),
  byOwner: Schema.Boolean,
  raised: Schema.Boolean,
});

/** A check as Tool call decided versions 2 and 3 recorded it: a title or a Topic. */
const ownerChoiceCheckV1 = Schema.Union([titleCheck, topicCheck]);

/**
 * What a tool's check of the owner's choice read when its call was decided
 * (docs/thread-store.md, "The owner's choices"): the title the Thread showed,
 * or its Topic's id (null for Unfiled), whether the owner made that choice,
 * and whether the check raised the call to ask. The tool runs against `value`.
 * A Schedule's check reads the proposal: `value` is the canonical JSON of the
 * Schedule's revision (null for a new one) and every permission the call
 * would leave it with, and `raised` says the call adds a permission, which
 * only the owner grants.
 */
export const OwnerChoiceCheck = Schema.Union([
  titleCheck,
  topicCheck,
  Schema.Struct({
    choice: Schema.Literal('schedule'),
    value: Schema.String,
    raised: Schema.Boolean,
  }),
]);
export type OwnerChoiceCheck = typeof OwnerChoiceCheck.Type;

const toolCallDecidedV1 = Schema.TaggedStruct('ToolCallDecided', {
  threadId: Schema.String,
  runId: Schema.String,
  toolCallId: Schema.String,
  toolClass: ToolClass,
  principal: OwnerPrincipal,
  outcome: PolicyOutcome,
  rule: PolicyRuleRef,
  tableId: Schema.String,
  raisedForUnreadableRule: Schema.Boolean,
});

/**
 * The Policy's decision on a tool call, recorded before the call starts or is
 * refused: what it was decided on (the tool's Tool class and the Principal of
 * the Run's Input), the outcome, the rule that gave it, and the table it came
 * from. `raisedForUnreadableRule` says an unreadable rule raised the rule's
 * outcome to ask. `ownerChoice` is what the tool's check of the owner's
 * choice read, or null for a tool with no check and a check that did not run.
 */
const toolCallDecidedV2 = Schema.TaggedStruct('ToolCallDecided', {
  threadId: Schema.String,
  runId: Schema.String,
  toolCallId: Schema.String,
  toolClass: ToolClass,
  principal: OwnerPrincipal,
  outcome: PolicyOutcome,
  rule: PolicyRuleRef,
  tableId: Schema.String,
  raisedForUnreadableRule: Schema.Boolean,
  ownerChoice: Schema.NullOr(ownerChoiceCheckV1),
});

/**
 * The same decision at version 3, where the Principal can be a Schedule and
 * `advanceApproval` satisfied a Schedule default for allow or review,
 * or is null. Version 2 was the owner's alone and
 * used no advance approval.
 */
const toolCallDecidedV3 = Schema.TaggedStruct('ToolCallDecided', {
  threadId: Schema.String,
  runId: Schema.String,
  toolCallId: Schema.String,
  toolClass: ToolClass,
  principal: principalBeforeCallers,
  outcome: PolicyOutcome,
  rule: PolicyRuleRef,
  tableId: Schema.String,
  raisedForUnreadableRule: Schema.Boolean,
  ownerChoice: Schema.NullOr(ownerChoiceCheckV1),
  advanceApproval: Schema.NullOr(AdvanceApproval),
});

/**
 * The same decision at version 4, whose check can be a Schedule's: what a
 * call that creates or changes a Schedule would grant. Version 3 checked
 * titles and Topics alone, which read as written.
 */
const toolCallDecidedV4 = Schema.TaggedStruct('ToolCallDecided', {
  threadId: Schema.String,
  runId: Schema.String,
  toolCallId: Schema.String,
  toolClass: ToolClass,
  principal: principalBeforeCallers,
  outcome: PolicyOutcome,
  rule: PolicyRuleRef,
  tableId: Schema.String,
  raisedForUnreadableRule: Schema.Boolean,
  ownerChoice: Schema.NullOr(OwnerChoiceCheck),
  advanceApproval: Schema.NullOr(AdvanceApproval),
});

/** The same decision at version 5, where the Principal can be a Caller. Version 4 reads as written. */
export const ToolCallDecided = Schema.TaggedStruct('ToolCallDecided', {
  threadId: Schema.String,
  runId: Schema.String,
  toolCallId: Schema.String,
  toolClass: ToolClass,
  principal: Principal,
  outcome: PolicyOutcome,
  rule: PolicyRuleRef,
  tableId: Schema.String,
  raisedForUnreadableRule: Schema.Boolean,
  ownerChoice: Schema.NullOr(OwnerChoiceCheck),
  advanceApproval: Schema.NullOr(AdvanceApproval),
});

/** What the Judge answers about a reviewed tool call: let it run, or raise it to an ask. */
export const JudgeVerdict = Schema.Literals(['run', 'ask']);
export type JudgeVerdict = typeof JudgeVerdict.Type;

/**
 * Why Odin could not read a Judge's answer, which makes the verdict ask: its
 * Model call failed, it timed out, its answer was not exactly one of the two
 * verdicts, it asked with no reason, or its answer was too long.
 */
export const JudgeFailure = Schema.Literals([
  'failed',
  'timeout',
  'unreadable',
  'no-reason',
  'too-long',
]);
export type JudgeFailure = typeof JudgeFailure.Type;

/**
 * The Judge's verdict on a call the Policy decided review, recorded before the
 * call starts or asks the owner. `reason` is the Judge's one line, or, when
 * `failure` names why Odin could not read the answer, the sentence that says
 * so. `modelCallId` names the Judge's Model call. It is not a step of the Run.
 */
export const JudgeVerdictRecorded = Schema.TaggedStruct('JudgeVerdictRecorded', {
  threadId: Schema.String,
  runId: Schema.String,
  toolCallId: Schema.String,
  verdict: JudgeVerdict,
  reason: Schema.String,
  failure: Schema.NullOr(JudgeFailure),
  modelCallId: Schema.String,
});

/**
 * A tool call about to run, recorded as a step of its Run before the tool
 * runs: the tool's Tool class, and the Principal of the Input
 * that started the Run.
 */
const toolCallStartedV1 = Schema.TaggedStruct('ToolCallStarted', {
  threadId: Schema.String,
  runId: Schema.String,
  step: Schema.Number,
  toolCallId: Schema.String,
  name: Schema.String,
  toolClass: ToolClass,
  principal: OwnerPrincipal,
  arguments: Schema.String,
});

const toolCallStartedV2 = Schema.TaggedStruct('ToolCallStarted', {
  threadId: Schema.String,
  runId: Schema.String,
  step: Schema.Number,
  toolCallId: Schema.String,
  name: Schema.String,
  toolClass: ToolClass,
  principal: principalBeforeCallers,
  arguments: Schema.String,
});

/** Version 3 lets the Principal be a Caller, and version 2 a Schedule. Version 1 was the owner's alone. */
export const ToolCallStarted = Schema.TaggedStruct('ToolCallStarted', {
  threadId: Schema.String,
  runId: Schema.String,
  step: Schema.Number,
  toolCallId: Schema.String,
  name: Schema.String,
  toolClass: ToolClass,
  principal: Principal,
  arguments: Schema.String,
});

const toolCallEndedV1Outcome = Schema.Literals(['returned', 'failed', 'cut-off', 'not-run']);

/**
 * How a tool call ended: the tool returned or failed, the call was cut off
 * while it ran so its outcome is unknown, it never ran because its Run ended
 * first, or the Policy's outcome refused it before it started.
 */
export const ToolCallOutcome = Schema.Literals([
  'returned',
  'failed',
  'cut-off',
  'not-run',
  'refused',
]);
export type ToolCallOutcome = typeof ToolCallOutcome.Type;

const toolCallEndedV1 = Schema.TaggedStruct('ToolCallEnded', {
  threadId: Schema.String,
  runId: Schema.String,
  step: Schema.Number,
  toolCallId: Schema.String,
  outcome: toolCallEndedV1Outcome,
  content: Schema.String,
  durationMs: Schema.NullOr(Schema.Number),
});

const toolCallEndedV2 = Schema.TaggedStruct('ToolCallEnded', {
  threadId: Schema.String,
  runId: Schema.String,
  step: Schema.Number,
  toolCallId: Schema.String,
  outcome: ToolCallOutcome,
  content: Schema.String,
  durationMs: Schema.NullOr(Schema.Number),
});

/**
 * A tool call's result, recorded as a step of its Run. `content` is what the
 * model is sent as the result: the tool's result, its error, or the sentence
 * that says why there is none. `durationMs` is how long the tool ran, or null
 * when it did not run to an end. `nothingToReport` is true when the tool
 * itself said its result has nothing to report. A call ended
 * before version 2 was never refused, and none before version 3 said so.
 */
export const ToolCallEnded = Schema.TaggedStruct('ToolCallEnded', {
  threadId: Schema.String,
  runId: Schema.String,
  step: Schema.Number,
  toolCallId: Schema.String,
  outcome: ToolCallOutcome,
  content: Schema.String,
  durationMs: Schema.NullOr(Schema.Number),
  nothingToReport: Schema.Boolean,
});

/** What the owner is asked about a tool call: the request sentence and the labels of its two buttons. */
export const ApprovalText = Schema.Struct({
  request: Schema.String,
  approve: Schema.String,
  deny: Schema.String,
});
export type ApprovalText = typeof ApprovalText.Type;

const policyReason = Schema.Struct({
  source: Schema.Literal('policy'),
  rule: PolicyRuleRef,
  raisedForUnreadableRule: Schema.Boolean,
});
const judgeReason = Schema.Struct({ source: Schema.Literal('judge'), reason: Schema.String });

/**
 * Why a tool's check asks: the call would change a choice the owner made, or
 * give a Schedule a permission only the owner grants.
 */
export const OwnerChoiceReason = Schema.Struct({
  source: Schema.Literal('owner-choice'),
  choice: OwnerChoice,
});
export type OwnerChoiceReason = typeof OwnerChoiceReason.Type;

/** The reason a version 2 Approval could give for a check: a title or a Topic. */
const ownerChoiceReasonV1 = Schema.Struct({
  source: Schema.Literal('owner-choice'),
  choice: Schema.Literals(['title', 'topic']),
});

/**
 * Why a tool call waits for the owner: the Policy's rule gave ask, the Judge
 * raised a reviewed call to an ask with a reason, or the tool's check raised
 * it because it would change a choice the owner made.
 */
export const ApprovalReason = Schema.Union([policyReason, judgeReason, OwnerChoiceReason]);
export type ApprovalReason = typeof ApprovalReason.Type;

const approvalRequestedV1 = Schema.TaggedStruct('ApprovalRequested', {
  threadId: Schema.String,
  runId: Schema.String,
  approvalId: Schema.String,
  toolCallId: Schema.String,
  toolName: Schema.String,
  text: ApprovalText,
  why: Schema.Union([policyReason, judgeReason]),
});

const approvalRequestedV2 = Schema.TaggedStruct('ApprovalRequested', {
  threadId: Schema.String,
  runId: Schema.String,
  approvalId: Schema.String,
  toolCallId: Schema.String,
  toolName: Schema.String,
  text: ApprovalText,
  why: Schema.Union([policyReason, judgeReason, ownerChoiceReasonV1]),
});

/**
 * An Approval the owner is asked for one tool call: the text the
 * tool's definition wrote from the call's real arguments, and why it asked.
 * It is not a step of the Run. Version 3 adds a Schedule's check as a reason;
 * version 2 reads as written.
 */
export const ApprovalRequested = Schema.TaggedStruct('ApprovalRequested', {
  threadId: Schema.String,
  runId: Schema.String,
  approvalId: Schema.String,
  toolCallId: Schema.String,
  toolName: Schema.String,
  text: ApprovalText,
  why: ApprovalReason,
});

/** The Run waits for the owner's answer to its unanswered Approvals. It has not ended. */
export const RunWaiting = Schema.TaggedStruct('RunWaiting', {
  threadId: Schema.String,
  runId: Schema.String,
});

/** The owner's answer to an Approval. */
export const ApprovalAnswer = Schema.Literals(['approved', 'declined']);
export type ApprovalAnswer = typeof ApprovalAnswer.Type;

/**
 * The answer to an Approval, recorded as a step of its Run: who answered,
 * and how long the Approval waited, in milliseconds.
 */
export const ApprovalAnswered = Schema.TaggedStruct('ApprovalAnswered', {
  threadId: Schema.String,
  runId: Schema.String,
  step: Schema.Number,
  approvalId: Schema.String,
  toolCallId: Schema.String,
  answer: ApprovalAnswer,
  principal: OwnerPrincipal,
  waitedMs: Schema.Number,
});

export const RunCompleted = Schema.TaggedStruct('RunCompleted', {
  threadId: Schema.String,
  runId: Schema.String,
});

/** The Principal who stopped a Run that was still going; its messages so far are recorded with it. */
export const RunStopped = Schema.TaggedStruct('RunStopped', {
  threadId: Schema.String,
  runId: Schema.String,
  principal: OwnerPrincipal,
});

export const RunFailed = Schema.TaggedStruct('RunFailed', {
  threadId: Schema.String,
  runId: Schema.String,
  reason: Schema.String,
});

// Schedules (docs/thread-store.md "Schedules"). A Schedule's own
// events go to `schedule:<id>`. A delivered report goes to its destination
// Thread's stream, where it becomes a history entry.

/** A Schedule the owner or the Agent created, active or paused. `from` is when its rule starts counting. */
export const ScheduleCreated = Schema.TaggedStruct('ScheduleCreated', {
  scheduleId: Schema.String,
  agentName: Schema.String,
  definition: ScheduleDefinition,
  active: Schema.Boolean,
  from: Schema.String,
});

/** A Schedule's whole new definition. `from` restarts the rule's count when the rule changed. */
export const ScheduleEdited = Schema.TaggedStruct('ScheduleEdited', {
  scheduleId: Schema.String,
  definition: ScheduleDefinition,
  from: Schema.NullOr(Schema.String),
});

export const SchedulePaused = Schema.TaggedStruct('SchedulePaused', { scheduleId: Schema.String });

/** A paused Schedule resumed. Firings due while it was paused never run: its rule counts from `from`. */
export const ScheduleResumed = Schema.TaggedStruct('ScheduleResumed', {
  scheduleId: Schema.String,
  from: Schema.String,
});

export const ScheduleDeleted = Schema.TaggedStruct('ScheduleDeleted', {
  scheduleId: Schema.String,
});

/** The owner's advance approval of the Schedule's fixed action, replacing any earlier one. */
export const AdvanceApprovalGranted = Schema.TaggedStruct('AdvanceApprovalGranted', {
  scheduleId: Schema.String,
  approval: AdvanceApproval,
});

/** The Schedule's advance approval no longer holds: it was revoked, or the action it covered changed. */
export const AdvanceApprovalRevoked = Schema.TaggedStruct('AdvanceApprovalRevoked', {
  scheduleId: Schema.String,
});

/** Firings that never run, under the Schedule's rule for missed firings. Each due time is an ISO time. */
export const FiringsSkipped = Schema.TaggedStruct('FiringsSkipped', {
  scheduleId: Schema.String,
  dueAts: Schema.Array(Schema.String),
});

/**
 * The work for one firing starts, which claims the firing. `destination` is
 * the Thread its report goes to, captured now. `snapshot` is the sequence of
 * the destination's last message when the Schedule may read its history, and
 * null otherwise. `scope` is the definition and approval the execution keeps.
 * The execution's private history has the execution's id.
 */
export const ExecutionStarted = Schema.TaggedStruct('ExecutionStarted', {
  scheduleId: Schema.String,
  executionId: Schema.String,
  dueAt: Schema.String,
  catchUp: Schema.Boolean,
  destination: Schema.String,
  snapshot: Schema.NullOr(Schema.Number),
  scope: ExecutionScope,
});

/** An execution ended, with the report it leaves for its destination, or none for a quiet success. */
export const ExecutionEnded = Schema.TaggedStruct('ExecutionEnded', {
  scheduleId: Schema.String,
  executionId: Schema.String,
  outcome: ExecutionOutcome,
  report: Schema.NullOr(ScheduleReport),
});

/** An execution's report entered its destination Thread, once. */
export const ReportDelivered = Schema.TaggedStruct('ReportDelivered', {
  threadId: Schema.String,
  scheduleId: Schema.String,
  executionId: Schema.String,
  scheduleName: Schema.String,
  report: ScheduleReport,
});

/**
 * The owner paired a Caller: its key, as a hash alone, and the tools it may
 * call. A second one under the same name replaces both.
 */
export const CallerPaired = Schema.TaggedStruct('CallerPaired', {
  callerName: Schema.String,
  keyHash: Schema.String,
  tools: Schema.Array(Schema.String),
});

/** The owner changed the tools a Caller may call, to this whole list. */
export const CallerToolsChanged = Schema.TaggedStruct('CallerToolsChanged', {
  callerName: Schema.String,
  tools: Schema.Array(Schema.String),
});

/** The owner revoked a Caller's key. */
export const CallerKeyRevoked = Schema.TaggedStruct('CallerKeyRevoked', {
  callerName: Schema.String,
});

/** The Policy decided a Caller's direct call. Only `allow` runs it. */
export const DirectCallDecided = Schema.TaggedStruct('DirectCallDecided', {
  callerName: Schema.String,
  callId: Schema.String,
  tool: Schema.String,
  toolClass: ToolClass,
  arguments: Schema.String,
  outcome: PolicyOutcome,
  rule: PolicyRuleRef,
  tableId: Schema.String,
  raisedForUnreadableRule: Schema.Boolean,
});

/** How an allowed direct call ended: the tool returned or failed. */
export const DirectCallOutcome = Schema.Literals(['returned', 'failed']);

/** An allowed direct call ended. `content` is the text the Caller was sent. */
export const DirectCallEnded = Schema.TaggedStruct('DirectCallEnded', {
  callerName: Schema.String,
  callId: Schema.String,
  outcome: DirectCallOutcome,
  content: Schema.String,
  durationMs: Schema.Number,
});

/** Every event the Thread store records, at its current version. */
export const OdinEvent = Schema.Union([
  AgentConfigured,
  AgentSectionSaved,
  TopicCreated,
  ThreadMoved,
  ThreadPinSet,
  ThreadSettled,
  ThreadReturned,
  TopicRemoved,
  TopicRenamed,
  ThreadRenamed,
  ThreadOpened,
  InputReceived,
  RunStarted,
  RunContinued,
  ThreadCompacted,
  AssistantMessageRecorded,
  PolicyTableRecorded,
  ToolCallDecided,
  ToolCallStarted,
  ToolCallEnded,
  RunCompleted,
  RunStopped,
  RunFailed,
  ApprovalRequested,
  RunWaiting,
  ApprovalAnswered,
  JudgeVerdictRecorded,
  ScheduleCreated,
  ScheduleEdited,
  SchedulePaused,
  ScheduleResumed,
  ScheduleDeleted,
  AdvanceApprovalGranted,
  AdvanceApprovalRevoked,
  FiringsSkipped,
  ExecutionStarted,
  ExecutionEnded,
  ReportDelivered,
  CallerPaired,
  CallerToolsChanged,
  CallerKeyRevoked,
  DirectCallDecided,
  DirectCallEnded,
]);
export type OdinEvent = typeof OdinEvent.Type;
export type OdinEventType = OdinEvent['_tag'];

/** The version each event type is written at. */
export const currentEventVersion: Readonly<Record<OdinEventType, number>> = {
  AgentConfigured: 1,
  AgentSectionSaved: 2,
  TopicCreated: 1,
  ThreadMoved: 2,
  ThreadPinSet: 1,
  ThreadSettled: 2,
  ThreadReturned: 1,
  TopicRemoved: 1,
  TopicRenamed: 1,
  ThreadRenamed: 3,
  ThreadOpened: 1,
  InputReceived: 4,
  RunStarted: 2,
  RunContinued: 2,
  ThreadCompacted: 1,
  AssistantMessageRecorded: 3,
  PolicyTableRecorded: 2,
  ToolCallDecided: 5,
  ToolCallStarted: 3,
  ToolCallEnded: 3,
  RunCompleted: 1,
  RunStopped: 1,
  RunFailed: 1,
  ApprovalRequested: 3,
  RunWaiting: 1,
  ApprovalAnswered: 1,
  JudgeVerdictRecorded: 1,
  ScheduleCreated: 1,
  ScheduleEdited: 1,
  SchedulePaused: 1,
  ScheduleResumed: 1,
  ScheduleDeleted: 1,
  AdvanceApprovalGranted: 1,
  AdvanceApprovalRevoked: 1,
  FiringsSkipped: 1,
  ExecutionStarted: 1,
  ExecutionEnded: 1,
  ReportDelivered: 1,
  CallerPaired: 1,
  CallerToolsChanged: 1,
  CallerKeyRevoked: 1,
  DirectCallDecided: 1,
  DirectCallEnded: 1,
};

/** The stream of the Policy's tables: the Odin server has one Policy. */
export const policyStream = 'policy';

/**
 * The stream an event belongs to: its Agent's, its Schedule's, its Caller's,
 * its Thread's, or the Policy's. A delivered report belongs to its destination Thread.
 */
export function streamIdOf(event: OdinEvent): string {
  if ('scheduleId' in event && !('threadId' in event)) {
    return `schedule:${event.scheduleId}`;
  }
  if ('callerName' in event) {
    return `caller:${event.callerName}`;
  }
  if ('agentId' in event) {
    return `agent:${event.agentId}`;
  }
  if (event._tag === 'PolicyTableRecorded') {
    return policyStream;
  }
  return event._tag === 'AgentConfigured' ? `agent:${event.name}` : `thread:${event.threadId}`;
}

/** An event as the log stores it, with the envelope the store adds. */
export interface StoredEvent {
  readonly sequence: number;
  readonly eventId: string;
  readonly streamId: string;
  readonly streamVersion: number;
  readonly recordedAt: string;
  readonly event: OdinEvent;
}

/** A stored row that no known event type and version decodes. */
export class UndecodableEvent extends Data.TaggedError('UndecodableEvent')<{
  readonly sequence: number;
  readonly message: string;
}> {}

function isOdinEventType(type: string): type is OdinEventType {
  return Object.hasOwn(currentEventVersion, type);
}

const decodeSettledV1 = Schema.decodeUnknownEffect(Schema.fromJsonString(threadSettledV1));
const decodeSectionV1 = Schema.decodeUnknownEffect(Schema.fromJsonString(sectionV1));
const decodeInputV1 = Schema.decodeUnknownEffect(Schema.fromJsonString(inputReceivedV1));
const decodeInputV2 = Schema.decodeUnknownEffect(Schema.fromJsonString(inputReceivedV2));
const decodeInputV3 = Schema.decodeUnknownEffect(Schema.fromJsonString(inputReceivedV3));
const decodeThreadRenamedV2 = Schema.decodeUnknownEffect(Schema.fromJsonString(threadRenamedV2));
const decodeToolCallDecidedV4 = Schema.decodeUnknownEffect(
  Schema.fromJsonString(toolCallDecidedV4),
);
const decodeToolCallStartedV2 = Schema.decodeUnknownEffect(
  Schema.fromJsonString(toolCallStartedV2),
);
const decodeToolCallDecidedV2 = Schema.decodeUnknownEffect(
  Schema.fromJsonString(toolCallDecidedV2),
);
const decodeToolCallStartedV1 = Schema.decodeUnknownEffect(
  Schema.fromJsonString(toolCallStartedV1),
);
const decodeToolCallEndedV2 = Schema.decodeUnknownEffect(Schema.fromJsonString(toolCallEndedV2));
const decodeRunStartedV1 = Schema.decodeUnknownEffect(Schema.fromJsonString(runStartedV1));
const decodeAssistantMessageV1 = Schema.decodeUnknownEffect(
  Schema.fromJsonString(assistantMessageV1),
);
const decodeAssistantMessageV2 = Schema.decodeUnknownEffect(
  Schema.fromJsonString(assistantMessageV2),
);
const decodeToolCallEndedV1 = Schema.decodeUnknownEffect(Schema.fromJsonString(toolCallEndedV1));
const decodeRunContinuedV1 = Schema.decodeUnknownEffect(Schema.fromJsonString(runContinuedV1));
const decodeThreadMovedV1 = Schema.decodeUnknownEffect(Schema.fromJsonString(threadMovedV1));
const decodeThreadRenamedV1 = Schema.decodeUnknownEffect(Schema.fromJsonString(threadRenamedV1));
const decodeToolCallDecidedV1 = Schema.decodeUnknownEffect(
  Schema.fromJsonString(toolCallDecidedV1),
);
const decodeApprovalRequestedV1 = Schema.decodeUnknownEffect(
  Schema.fromJsonString(approvalRequestedV1),
);
const decodeToolCallDecidedV3 = Schema.decodeUnknownEffect(
  Schema.fromJsonString(toolCallDecidedV3),
);
const decodeApprovalRequestedV2 = Schema.decodeUnknownEffect(
  Schema.fromJsonString(approvalRequestedV2),
);
const decodePolicyTableRecordedV1 = Schema.decodeUnknownEffect(
  Schema.fromJsonString(policyTableRecordedV1),
);
const decodeCurrent = Schema.decodeUnknownEffect(Schema.fromJsonString(OdinEvent));

/**
 * Decodes one stored event's payload, given the type and version it was
 * written at, into the current version of that event.
 */
export function decodeStoredEvent({
  sequence,
  type,
  version,
  payload,
}: {
  readonly sequence: number;
  readonly type: string;
  readonly version: number;
  readonly payload: string;
}): Effect.Effect<OdinEvent, UndecodableEvent> {
  const invalid = new UndecodableEvent({
    sequence,
    message: `Event ${sequence} is not a valid ${type} version ${version}`,
  });
  if (type === 'ThreadSettled' && version === 1) {
    // Only the owner could settle a Thread at version 1.
    return decodeSettledV1(payload).pipe(Effect.mapError(() => invalid));
  }
  if (type === 'AgentSectionSaved' && version === 1) {
    return decodeSectionV1(payload).pipe(
      Effect.mapError(() => invalid),
      Effect.map((event): OdinEvent => {
        if (event.section.kind !== 'identity') {
          return event;
        }
        const { color: _color, ...value } = event.section.value;
        return { ...event, section: { kind: 'identity', value } };
      }),
    );
  }
  if (type === 'InputReceived' && version === 1) {
    return decodeInputV1(payload).pipe(
      Effect.mapError(() => invalid),
      Effect.map((event): OdinEvent => ({ ...event, input: { ...event.input, attachments: [] } })),
    );
  }
  if (type === 'InputReceived' && version === 2) {
    // Version 2 held the owner's chat messages alone, which read as written.
    return decodeInputV2(payload).pipe(Effect.mapError(() => invalid));
  }
  // No Caller was behind an Input, a call or a rename at these versions, which read as written.
  if (type === 'InputReceived' && version === 3) {
    return decodeInputV3(payload).pipe(Effect.mapError(() => invalid));
  }
  if (type === 'ThreadRenamed' && version === 2) {
    return decodeThreadRenamedV2(payload).pipe(Effect.mapError(() => invalid));
  }
  if (type === 'ToolCallDecided' && version === 4) {
    return decodeToolCallDecidedV4(payload).pipe(Effect.mapError(() => invalid));
  }
  if (type === 'ToolCallStarted' && version === 2) {
    return decodeToolCallStartedV2(payload).pipe(Effect.mapError(() => invalid));
  }
  if (type === 'ToolCallDecided' && version === 2) {
    // No advance approval decided a call before version 3.
    return decodeToolCallDecidedV2(payload).pipe(
      Effect.mapError(() => invalid),
      Effect.map((event): OdinEvent => ({ ...event, advanceApproval: null })),
    );
  }
  if (type === 'ToolCallStarted' && version === 1) {
    // Version 1 was the owner's alone, which reads as written.
    return decodeToolCallStartedV1(payload).pipe(Effect.mapError(() => invalid));
  }
  if (type === 'ToolCallEnded' && version === 2) {
    // No tool said it had nothing to report before version 3.
    return decodeToolCallEndedV2(payload).pipe(
      Effect.mapError(() => invalid),
      Effect.map((event): OdinEvent => ({ ...event, nothingToReport: false })),
    );
  }
  if (type === 'RunStarted' && version === 1) {
    return decodeRunStartedV1(payload).pipe(
      Effect.mapError(() => invalid),
      Effect.map((event): OdinEvent => ({ ...event, inForce: null })),
    );
  }
  if (type === 'AssistantMessageRecorded' && version === 1) {
    // Version 1 was recorded with Run completed, after the Run's one model
    // call, which recorded no Model call row.
    return decodeAssistantMessageV1(payload).pipe(
      Effect.mapError(() => invalid),
      Effect.map((event): OdinEvent => ({ ...event, step: 1, modelCallId: null, toolCalls: [] })),
    );
  }
  if (type === 'AssistantMessageRecorded' && version === 2) {
    // Version 2 was recorded before the Agent called tools.
    return decodeAssistantMessageV2(payload).pipe(
      Effect.mapError(() => invalid),
      Effect.map((event): OdinEvent => ({ ...event, toolCalls: [] })),
    );
  }
  if (type === 'ToolCallEnded' && version === 1) {
    // Version 1 has every outcome but refused, and no tool had nothing to report.
    return decodeToolCallEndedV1(payload).pipe(
      Effect.mapError(() => invalid),
      Effect.map((event): OdinEvent => ({ ...event, nothingToReport: false })),
    );
  }
  if (type === 'RunContinued' && version === 1) {
    // Version 1 was recorded before a Run could wait, so a restart continued it.
    return decodeRunContinuedV1(payload).pipe(
      Effect.mapError(() => invalid),
      Effect.map((event): OdinEvent => ({ ...event, cause: 'restart' })),
    );
  }
  if (type === 'ThreadMoved' && version === 1) {
    // The owner's move, the Agent's and a new Thread's Topic are alike at
    // version 1, so such a move is not the owner's choice.
    return decodeThreadMovedV1(payload).pipe(
      Effect.mapError(() => invalid),
      Effect.map((event): OdinEvent => ({ ...event, source: 'earlier' })),
    );
  }
  if (type === 'ThreadRenamed' && version === 1) {
    // Only the Agent's Run renamed a Thread before version 2.
    return decodeThreadRenamedV1(payload).pipe(
      Effect.mapError(() => invalid),
      Effect.map((event): OdinEvent => ({ ...event, source: 'agent' })),
    );
  }
  if (type === 'ToolCallDecided' && version === 1) {
    // No tool had a check of the owner's choices before version 2.
    return decodeToolCallDecidedV1(payload).pipe(
      Effect.mapError(() => invalid),
      Effect.map((event): OdinEvent => ({ ...event, ownerChoice: null, advanceApproval: null })),
    );
  }
  if (type === 'ToolCallDecided' && version === 3) {
    // Version 3 checked titles and Topics alone, which read as written.
    return decodeToolCallDecidedV3(payload).pipe(Effect.mapError(() => invalid));
  }
  if (type === 'ApprovalRequested' && version === 2) {
    // Version 2 asked for the Policy, the Judge or a title or Topic check, which read as written.
    return decodeApprovalRequestedV2(payload).pipe(Effect.mapError(() => invalid));
  }
  if (type === 'ApprovalRequested' && version === 1) {
    // Version 1 asked for the Policy or the Judge only, so it reads as written.
    return decodeApprovalRequestedV1(payload).pipe(Effect.mapError(() => invalid));
  }
  if (type === 'PolicyTableRecorded' && version === 1) {
    // Only the configuration file set up a table before version 2.
    return decodePolicyTableRecordedV1(payload).pipe(
      Effect.mapError(() => invalid),
      Effect.map((event): OdinEvent => ({ ...event, source: 'file' })),
    );
  }
  if (!isOdinEventType(type) || currentEventVersion[type] !== version) {
    return Effect.fail(
      new UndecodableEvent({
        sequence,
        message: `No decoder for event ${type} version ${version}`,
      }),
    );
  }
  return decodeCurrent(payload).pipe(
    Effect.mapError(() => invalid),
    Effect.filterOrFail(
      (event) => event._tag === type,
      () => invalid,
    ),
  );
}

const encodeEvent = Schema.encodeSync(Schema.fromJsonString(OdinEvent));

/** The payload, type, and version that the log stores for an event. */
export function encodeEventPayload(event: OdinEvent) {
  return {
    type: event._tag,
    version: currentEventVersion[event._tag],
    payload: encodeEvent(event),
  };
}
