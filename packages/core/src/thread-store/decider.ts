import { Data, Result } from 'effect';
import type { AttachmentRef } from '../attachments.ts';
import { decideCaller } from '../callers/decide.ts';
import type { CallerCommand, CallerState } from '../callers/decide.ts';
import { decideRequest, emptyRequestState } from '../requests/decide.ts';
import type { RequestCommand, RequestState } from '../requests/decide.ts';
import { decideSchedule } from '../schedules/decide.ts';
import type { ScheduleCommand, ScheduleState } from '../schedules/decide.ts';
import { sameApproval } from '../schedules/model.ts';
import type { AdvanceApproval } from '../schedules/model.ts';
import { invisible } from '../invisible.ts';
import { ownerTable } from '../policy.ts';
import { topicNameKey } from './topic-name.ts';
import type { Schema } from 'effect';
import type {
  AgentSection,
  ApprovalAnswer,
  ApprovalReason,
  ApprovalText,
  JudgeFailure,
  JudgeVerdict,
  MoveSource,
  OdinEvent,
  OwnerChoiceCheck,
  OwnerPrincipal,
  PolicyOutcome,
  PolicyRuleRef,
  PolicyTable,
  Principal,
  RenamePrincipal,
  RenameSource,
  RequestedToolCall,
  RunInForce,
  ToolClass,
} from './events.ts';

// The decider turns a command and the state it needs into events, or a
// rejection. It does no I/O and reads no clock: the store loads the state from
// the projections first and adds the envelope to the events afterwards.

/** An Agent as the store holds it, keyed by its name at setup. */
export interface AgentRecord {
  readonly name: string;
  readonly instructions: string;
  readonly model: {
    readonly provider: 'openai-compatible';
    readonly baseURL: string;
    readonly model: string;
    readonly apiKeyEnv: string;
  };
}

export interface Topic {
  readonly id: string;
  readonly name: string;
  readonly revision: string;
}
export interface Filing {
  readonly topicId: string | null;
  readonly pinned: boolean;
  /** The ISO time the Thread settled, or null for a Thread in the list. */
  readonly settledAt: string | null;
  /** The settling event Undo can reverse, only while automatically settled. */
  readonly autoSettledSequence?: number;
}

export interface ThreadRecord {
  readonly id: string;
  readonly agentName: string;
}

export interface InputRecord {
  readonly id: string;
  readonly threadId: string;
  /** The Run this Input started, once it has started one. */
  readonly runId: string | undefined;
}

/**
 * One Attachment as Receive Input carries it: new content with its bytes, or
 * content the store already holds, named by its content id.
 */
export type AttachmentInput =
  | { readonly kind: 'new'; readonly ref: AttachmentRef; readonly bytes: Uint8Array }
  | { readonly kind: 'stored'; readonly id: string; readonly name: string };

/** What the store holds for one content id. */
export interface HeldContent {
  readonly contentType: string;
  readonly size: number;
}

/**
 * Where a Run stands. `running` and `waiting` have not ended: a waiting Run
 * waits for the owner's answer to its Approvals and holds no process.
 */
export type RunStatus = 'running' | 'waiting' | 'completed' | 'stopped' | 'failed';

/** Whether a Run with `status` has not ended, so its Thread takes no new Run and cannot be settled. */
export const runInProgress = (status: RunStatus): boolean =>
  status === 'running' || status === 'waiting';

/** Where an Approval stands: waiting for the owner, answered, or retired unanswered when its Run ended. */
export type ApprovalState =
  | { readonly kind: 'waiting' }
  | {
      readonly kind: 'answered';
      readonly answer: ApprovalAnswer;
      /** When the owner answered, as an ISO time. */
      readonly answeredAt: string;
      readonly waitedMs: number;
    }
  | { readonly kind: 'retired' };

/** One Approval of a Run, for one of its tool calls. */
export interface ApprovalRecord {
  readonly id: string;
  readonly runId: string;
  readonly toolCallId: string;
  /** When the Approval was requested, as an ISO time. */
  readonly requestedAt: string;
  readonly state: ApprovalState;
}

export interface RunRecord {
  readonly id: string;
  readonly threadId: string;
  readonly inputId: string;
  readonly status: RunStatus;
  /** The id of the live output a client follows: the Run's id until it continues after a restart. */
  readonly liveOutput: string;
  /** The Run's last recorded step, or 0 when it has recorded none. */
  readonly lastStep: number;
  /** The step of the Run's last recorded reply, or 0 when it has recorded none. */
  readonly lastReplyStep: number;
  /** The step the Run last continued from after a restart, or null when it never continued. */
  readonly continuedAtStep: number | null;
}

/** One tool call a Run's reply made, and how far it has got. */
export interface ToolCallRecord {
  readonly id: string;
  readonly runId: string;
  readonly name: string;
  /** The arguments as the model wrote them, as JSON text. */
  readonly arguments: string;
  /** The step of the reply that made the call. */
  readonly replyStep: number;
  /** The tool's Tool class, once the call is decided or has started. */
  readonly toolClass: ToolClass | null;
  /** The Policy's outcome for the call, once it is decided. */
  readonly decision: PolicyOutcome | null;
  readonly started: boolean;
  readonly ended: boolean;
  /** The Approval the owner was asked for the call, if any. */
  readonly approval: ApprovalRecord | null;
  /** The Judge's verdict on a call the Policy decided review, once it is recorded. */
  readonly verdict: JudgeVerdict | null;
  /** What the tool's check of the owner's choice read when the call was decided, if it ran. */
  readonly ownerChoice: OwnerChoiceCheck | null;
  /** The advance approval that satisfied a Schedule default for allow or review, if any. */
  readonly advanceApproval: AdvanceApproval | null;
}

/**
 * The records a command is decided against. The store loads the ones the
 * command names; for Start Run and Settle Thread, `runs` also holds the
 * Thread's Run that is running or waiting, for Recover Run, every Run of the
 * recovered Run's Input, and for Answer Approval, the Run of the Approval.
 */
export interface DecisionState {
  /** For Compact Thread, the messages still in view with the Run each belongs to. */
  readonly context: ReadonlyArray<{
    readonly sequence: number;
    readonly role: 'user' | 'assistant' | 'tool' | 'report';
    readonly runId: string | null;
    readonly status: RunStatus | null;
    readonly open: number;
  }>;
  readonly topics: ReadonlyArray<Topic>;
  readonly filing: Filing;
  /** For Rename Thread, the title the Thread shows now: the given one, or the one from its first Input. */
  readonly threadTitle: string;
  readonly sections: ReadonlyArray<{
    readonly agentId: string;
    readonly section: string;
    readonly revision: string;
  }>;
  readonly agents: ReadonlyMap<string, AgentRecord>;
  readonly threads: ReadonlyMap<string, ThreadRecord>;
  readonly inputs: ReadonlyMap<string, InputRecord>;
  readonly runs: ReadonlyMap<string, RunRecord>;
  /** For Receive Input, the held content of each attachment it reuses. */
  readonly heldContent: ReadonlyMap<string, HeldContent>;
  /** For a command on a Run, the tool calls of the Run, in the order its replies made them. */
  readonly toolCalls: ReadonlyArray<ToolCallRecord>;
  /** The last recorded table id for Policy commands, tool decisions and approved starts, or null. */
  readonly policyTable: string | null;
  /** For a command about a Schedule, the records it is decided against. */
  readonly scheduling: ScheduleState;
  /** The records a command about a Caller names. Empty for every other command. */
  readonly calling: CallerState;
  /** The records a command about a Request names. Empty for every other command. */
  readonly requesting: RequestState;
  /**
   * For a command that can complete a Run, whether the Run is a Request's, and
   * whether the owner has written in its Thread.
   */
  readonly settling: { readonly ofRequest: boolean; readonly ownerWrote: boolean };
  /**
   * For Recover Run, whether a verdict or an Approval of the Run was recorded
   * since it last continued. Neither takes a step.
   */
  readonly judgedOrAskedSinceContinued: boolean;
}

export const emptyDecisionState: DecisionState = {
  context: [],
  topics: [],
  filing: { topicId: null, pinned: false, settledAt: null },
  threadTitle: '',
  sections: [],
  agents: new Map(),
  threads: new Map(),
  inputs: new Map(),
  runs: new Map(),
  heldContent: new Map(),
  toolCalls: [],
  policyTable: null,
  scheduling: {
    schedules: new Map(),
    executions: new Map(),
    threads: new Map(),
    agents: new Set(),
    destinationThrough: null,
    destinationBusy: false,
    destinationSettled: false,
    executionRunInProgress: false,
  },
  calling: { caller: null, call: null, policyTable: null },
  requesting: emptyRequestState,
  settling: { ofRequest: false, ownerWrote: false },
  judgedOrAskedSinceContinued: false,
};

export type Command =
  | {
      readonly _tag: 'RenameTopic';
      readonly agentId: string;
      readonly topicId: string;
      readonly revision: string;
      readonly name: string;
    }
  | {
      readonly _tag: 'RemoveTopic';
      readonly agentId: string;
      readonly topicId: string;
      readonly revision: string;
    }
  | {
      readonly _tag: 'CreateTopic';
      readonly agentId: string;
      readonly topicId: string;
      readonly name: string;
    }
  | {
      readonly _tag: 'MoveThread';
      readonly agentId: string;
      readonly threadId: string;
      /** The Topic the mover expects the Thread to be in, null for Unfiled. */
      readonly from: string | null;
      readonly topicId: string | null;
      /** The owner's own move, or the Agent's `move_thread`. */
      readonly source: Exclude<MoveSource, 'new-thread' | 'earlier'>;
    }
  | {
      readonly _tag: 'SetThreadPin';
      readonly agentId: string;
      readonly threadId: string;
      readonly pinned: boolean;
    }
  | {
      readonly _tag: 'RenameThread';
      readonly agentId: string;
      readonly threadId: string;
      /** The owner for the owner's own rename, or the Principal of the Run for the Agent's. */
      readonly principal: RenamePrincipal;
      readonly title: string;
      /** The owner's own rename, or the Agent's `rename_thread`. */
      readonly source: RenameSource;
      /** The title the renamer expects the Thread to show. Any title when omitted. */
      readonly expectedTitle?: string;
    }
  | { readonly _tag: 'SettleThread'; readonly agentId: string; readonly threadId: string }
  | {
      readonly _tag: 'ReturnThread';
      readonly agentId: string;
      readonly threadId: string;
      readonly autoSettledSequence?: number;
    }
  | {
      readonly _tag: 'SaveAgentSection';
      readonly agentId: string;
      readonly section: AgentSection;
      readonly revision: string | null;
    }
  | { readonly _tag: 'ConfigureAgent'; readonly agent: AgentRecord }
  | {
      readonly _tag: 'OpenThread';
      readonly topicId?: string;
      readonly threadId: string;
      readonly agentName: string;
    }
  | {
      readonly _tag: 'ReceiveInput';
      readonly threadId: string;
      readonly inputId: string;
      /** A Caller's Input comes with Send Request. */
      readonly principal: Exclude<Principal, { readonly kind: 'caller' }>;
      /** The owner's chat message, or a Schedule's firing in its private history. */
      readonly input: { readonly kind: 'chat' | 'firing'; readonly text: string };
      /** In the order the owner added them. None when omitted. */
      readonly attachments?: ReadonlyArray<AttachmentInput>;
    }
  | {
      readonly _tag: 'StartRun';
      readonly threadId: string;
      readonly runId: string;
      readonly inputId: string;
      readonly inForce: RunInForce;
    }
  | {
      readonly _tag: 'CompactThread';
      readonly runId: string;
      readonly through: number;
      readonly next: number;
      readonly summary: string;
      readonly modelCallId: string;
    }
  | {
      readonly _tag: 'RecordAssistantMessage';
      readonly runId: string;
      /** The step of the Run that the Model call `modelCallId` records. */
      readonly step: number;
      /** Null only for the scheduler's own call in a Schedule's execution, which no model made. */
      readonly modelCallId: string | null;
      readonly messageId: string;
      readonly text: string;
      /** The tool calls the message made. None when omitted. */
      readonly toolCalls?: ReadonlyArray<RequestedToolCall>;
    }
  | {
      readonly _tag: 'RecordPolicyTable';
      /** The table's id, the SHA-256 of its stored form. */
      readonly tableId: string;
      readonly table: PolicyTable;
      /** Only the server records a table: set up from the file, or under its new default rows. */
      readonly source: 'file' | 'server';
    }
  | {
      readonly _tag: 'SavePolicyTable';
      /** The id of the table the owner edited, which must be the last one recorded. */
      readonly revision: string;
      /** The whole list of rules, in the configuration file's format. */
      readonly rules: ReadonlyArray<Schema.Json>;
    }
  | {
      readonly _tag: 'DecideToolCall';
      readonly runId: string;
      readonly toolCallId: string;
      /** What the Policy decided on: the tool's Tool class and the Principal of the Run's Input. */
      readonly toolClass: ToolClass;
      readonly principal: Principal;
      readonly outcome: PolicyOutcome;
      readonly rule: PolicyRuleRef;
      /** The table the outcome came from, which must be the last one recorded. */
      readonly tableId: string;
      readonly raisedForUnreadableRule: boolean;
      /** What the tool's check of the owner's choice read. None for a tool with no check, or a check that did not run. */
      readonly ownerChoice?: OwnerChoiceCheck | null;
      /** The advance approval that satisfied a Schedule default for allow or review. None when omitted. */
      readonly advanceApproval?: AdvanceApproval | null;
      /** Commit precondition only. A Judge may see an approval even when an explicit rule decides. */
      readonly approvalShownToJudge?: AdvanceApproval;
    }
  | {
      readonly _tag: 'RecordJudgeVerdict';
      readonly runId: string;
      readonly toolCallId: string;
      readonly verdict: JudgeVerdict;
      readonly reason: string;
      /** Why Odin could not read the Judge's answer, which makes the verdict ask; null when it could. */
      readonly failure: JudgeFailure | null;
      /** The Judge's Model call. */
      readonly modelCallId: string;
    }
  | {
      readonly _tag: 'StartToolCall';
      /** Required on an owner-approved call, whose original decision committed before the wait. */
      readonly tableId?: string;
      readonly runId: string;
      readonly step: number;
      readonly toolCallId: string;
      readonly toolClass: ToolClass;
      /** The Principal of the Input that started the Run. */
      readonly principal: Principal;
    }
  | {
      readonly _tag: 'EndToolCall';
      readonly runId: string;
      readonly step: number;
      readonly toolCallId: string;
      /**
       * A call is cut off here only when it must not run again, and
       * refused only when the Policy did not allow it.
       */
      readonly outcome: 'returned' | 'failed' | 'cut-off' | 'refused';
      readonly content: string;
      readonly durationMs: number | null;
      /** The tool said its result has nothing to report. False when omitted. */
      readonly nothingToReport?: boolean;
    }
  | { readonly _tag: 'CompleteRun'; readonly runId: string }
  | { readonly _tag: 'StopRun'; readonly runId: string; readonly principal: OwnerPrincipal }
  | { readonly _tag: 'FailRun'; readonly runId: string; readonly reason: string }
  | {
      readonly _tag: 'RecoverRun';
      readonly runId: string;
      /** The new live output the Run streams to when it continues. */
      readonly liveOutputId: string;
      /** What is in force when the Run continues. */
      readonly inForce: RunInForce;
    }
  | {
      readonly _tag: 'RequestApproval';
      readonly runId: string;
      readonly toolCallId: string;
      readonly approvalId: string;
      /** What the tool's definition wrote from the call's arguments. */
      readonly text: ApprovalText;
      readonly why: ApprovalReason;
    }
  | { readonly _tag: 'WaitForOwner'; readonly runId: string }
  | {
      readonly _tag: 'AnswerApproval';
      readonly approvalId: string;
      readonly answer: ApprovalAnswer;
      readonly principal: OwnerPrincipal;
      /** When the answer arrived, as an ISO time: the wait is measured to it. */
      readonly answeredAt: string;
      /** The new live output the Run streams to when this answer continues it. */
      readonly liveOutputId: string;
      /** What is in force when the Run continues. */
      readonly inForce: RunInForce;
    }
  | ScheduleCommand
  | CallerCommand
  | RequestCommand;

/**
 * Why Recover Run fails a Run that restarts cut off twice at the same step
 * with no progress (docs/thread-store.md, Recovery at boot).
 */
export const cutOffTwiceReason =
  'The Odin server stopped twice at the same step of the Run, so it is not continued again.';

/**
 * Why recovery failed a retry before Runs continued under their own id. Kept
 * so that a log with such a Run shows it cut off.
 */
export const retryStoppedReason =
  'The Odin server stopped before the Run was settled. The Run was already a retry of its Input, so it is not retried again.';

/**
 * What the model is sent as the result of a tool call that started and has no
 * recorded result when its Run is cut off, by a restart, a stop or a failure,
 * or when its Run goes on in the same server after the store could not record
 * the result. Its outcome is unknown, and Odin does not run it again.
 */
export const toolCallCutOff = {
  restart:
    'The Odin server restarted while this tool call was running, so its outcome is unknown. Odin did not run it again. Check whether it took effect before you call it again.',
  stop: 'The owner stopped the Run while this tool call was running, so its outcome is unknown.',
  failure: 'The Run failed while this tool call was running, so its outcome is unknown.',
  unrecorded:
    'Odin could not record the result of this tool call, so its outcome is unknown. Odin did not run it again. Check whether it took effect before you call it again.',
} as const;

/** What the model is sent for a tool call that never started because its Run ended first. */
export const toolCallNotRun =
  'This tool call did not run, because its Run ended before it started.';

/** What the model is sent for a tool call whose Approval the owner never answered because they stopped the Run. */
export const toolCallRetired =
  'The owner stopped the Run before answering the Approval for this tool call, so Odin did not run it.';

/** Why Start Run and Settle Thread are refused while the Thread has a Run waiting for the owner. */
export const threadWaiting = {
  startRun: (threadId: string, runId: string) =>
    `Thread ${threadId} has Run ${runId} waiting for your answer to an Approval. Answer it or stop the Run before sending another message.`,
  settle:
    'This Thread is waiting for your answer to an Approval. Answer it or stop the Run before you settle it.',
} as const;

/** The rule a rejected command broke. */
export type RejectionRule =
  | 'InvalidTopic'
  | 'StaleTopic'
  | 'StaleFiling'
  | 'StaleTitle'
  | 'InvalidTitle'
  | 'StaleSection'
  | 'AgentNotFound'
  | 'ThreadOpenForAnotherAgent'
  | 'ThreadNotFound'
  | 'InputExists'
  | 'AttachmentNotHeld'
  | 'InputNotFound'
  | 'InputInAnotherThread'
  | 'InputAlreadyStartedRun'
  | 'RunExists'
  | 'ThreadBusy'
  | 'ThreadRunning'
  | 'ThreadSettled'
  | 'RunNotFound'
  | 'RunEnded'
  | 'InvalidCompaction'
  | 'ToolCallNotFound'
  | 'ToolCallNotOpen'
  | 'ToolCallNotAllowed'
  | 'ToolCallNotRefusable'
  | 'ToolCallNotReviewed'
  | 'PolicyTableNotRecorded'
  | 'StaleAdvanceApproval'
  | 'StalePolicyTable'
  | 'UnreadablePolicyRule'
  | 'ToolCallNotAsked'
  | 'NothingToWaitFor'
  | 'ApprovalNotFound'
  | 'ApprovalAnswered'
  | 'RunNotWaiting'
  | 'RunWaitingForOwner'
  | 'ToolCallOpen'
  | 'ScheduleNotFound'
  | 'ScheduleExists'
  | 'InvalidSchedule'
  | 'StaleSchedule'
  | 'SchedulePaused'
  | 'ScheduleBusy'
  | 'ScheduleAtLimit'
  | 'ApprovalScope'
  | 'FiringClaimed'
  | 'ExecutionExists'
  | 'ExecutionNotFound'
  | 'ExecutionEnded'
  | 'ExecutionRunning'
  | 'InvalidReport'
  | 'NothingToDeliver'
  | 'ReportDelivered'
  | 'PairingGone'
  | 'InvalidCallerName'
  | 'InvalidCallerTools'
  | 'CallerNotFound'
  | 'CallerRevoked'
  | 'StaleCaller'
  | 'CallerKeyUnknown'
  | 'ToolNotGranted'
  | 'DirectCallExists'
  | 'DirectCallNotFound'
  | 'DirectCallNotAllowed'
  | 'DirectCallEnded'
  | 'InvalidRequest'
  | 'TooManyRequests'
  | 'RequestNotFound'
  | 'RequestNotAgain';

/** A command the store refused. `message` says which rule it broke. */
export class CommandRejected extends Data.TaggedError('CommandRejected')<{
  readonly rule: RejectionRule;
  readonly message: string;
}> {}

export function staleSection() {
  return new CommandRejected({
    rule: 'StaleSection',
    message:
      'This section changed on another device. Copy any edits you need, then choose Discard to load the latest settings.',
  });
}

export type Decision = Result.Result<ReadonlyArray<OdinEvent>, CommandRejected>;

const accept = (...events: ReadonlyArray<OdinEvent>): Decision => Result.succeed(events);
const reject = (rule: RejectionRule, message: string): Decision =>
  Result.fail(new CommandRejected({ rule, message }));

// Every character that ends a line: the breaks Unicode makes mandatory.
const lineBreak = /[\r\n\v\f\u0085\p{Zl}\p{Zp}]/u;

/**
 * Whether `name`, already trimmed, is one line of 1 to 80 Unicode code points
 * with something to see in it: the rule for a Topic's name and for a Thread's
 * given title.
 */
export function isSingleLineName(name: string): boolean {
  return (
    Array.from(name).length <= 80 &&
    !lineBreak.test(name) &&
    name.replaceAll(invisible, '').trim() !== ''
  );
}

/**
 * Whether `name` holds a control character, which no new or changed Topic name
 * or Thread title may.
 */
export function hasControlCharacter(name: string): boolean {
  return /\p{Cc}/u.test(name);
}

/** Decides a command against the records it names. */
export function decide(state: DecisionState, command: Command): Decision {
  switch (command._tag) {
    case 'CreateSchedule':
    case 'EditSchedule':
    case 'PauseSchedule':
    case 'ResumeSchedule':
    case 'DeleteSchedule':
    case 'GrantAdvanceApproval':
    case 'RevokeAdvanceApproval':
    case 'SkipFirings':
    case 'StartExecution':
    case 'EndExecution':
    case 'DeliverReport':
      return Result.mapError(
        decideSchedule(state.scheduling, command),
        (rejection) => new CommandRejected(rejection),
      );
    case 'PairCaller':
    case 'SetCallerTools':
    case 'RevokeCallerKey':
    case 'DecideDirectCall':
    case 'EndDirectCall':
      return Result.mapError(
        decideCaller(state.calling, command),
        (rejection) => new CommandRejected(rejection),
      );
    case 'SendRequest':
    case 'RunRequestAgain':
      return Result.mapError(
        decideRequest(state.requesting, command),
        (rejection) => new CommandRejected(rejection),
      );
    case 'RemoveTopic': {
      const { agentId, topicId, revision } = command;
      if (state.topics.find((topic) => topic.id === topicId)?.revision !== revision) {
        return reject('StaleTopic', 'This Topic changed. Reopen it and check the current Threads.');
      }
      return accept({ _tag: 'TopicRemoved', agentId, topicId });
    }
    case 'RenameTopic':
    case 'CreateTopic': {
      const { agentId, topicId } = command;
      if (!state.agents.has(agentId)) {
        return reject('AgentNotFound', 'No such Agent.');
      }
      const name = command.name.trim();
      const current = state.topics.find((t) => t.id === topicId);
      if (command._tag === 'RenameTopic' && current?.revision !== command.revision) {
        return reject('StaleTopic', 'This Topic changed. Reopen it to rename it.');
      }
      // The name a Topic has is not checked again, whatever rules it predates.
      if (command._tag === 'RenameTopic' && current?.name === name) {
        return accept();
      }
      const key = topicNameKey(name);
      if (!topicId || key === '' || !isSingleLineName(name)) {
        return reject('InvalidTopic', 'Choose a single-line name of 1 to 80 characters.');
      }
      if (hasControlCharacter(name)) {
        return reject('InvalidTopic', 'Choose a name without control characters.');
      }
      if (
        ['unfiled', 'all threads'].includes(key) ||
        state.topics.some((t) => t.id !== topicId && topicNameKey(t.name) === key)
      ) {
        return reject('InvalidTopic', 'That name is in use. Choose another Topic name.');
      }
      if (command._tag === 'RenameTopic') {
        return accept({ _tag: 'TopicRenamed', agentId, topicId, name });
      }
      if (current) {
        return reject('InvalidTopic', 'This Topic already exists.');
      }
      return accept({ _tag: 'TopicCreated', agentId, topicId, name });
    }
    case 'MoveThread':
    case 'SetThreadPin': {
      const { threadId, agentId } = command;
      if (state.threads.get(threadId)?.agentName !== agentId) {
        return reject('ThreadNotFound', 'This Thread is unavailable.');
      }
      if (command._tag === 'SetThreadPin') {
        return state.filing.pinned === command.pinned
          ? accept()
          : accept({ _tag: 'ThreadPinSet', threadId, pinned: command.pinned });
      }
      if (state.filing.topicId !== command.from) {
        return reject('StaleFiling', 'This Thread moved. Open the picker again.');
      }
      if (command.topicId !== null && !state.topics.some((t) => t.id === command.topicId)) {
        return reject('StaleTopic', 'Choose an available Topic.');
      }
      const { topicId, source } = command;
      return topicId === command.from
        ? accept()
        : accept({ _tag: 'ThreadMoved', threadId, topicId, source });
    }
    case 'RenameThread': {
      const { threadId, agentId, principal, source, expectedTitle } = command;
      if (state.threads.get(threadId)?.agentName !== agentId) {
        return reject('ThreadNotFound', 'This Thread is unavailable.');
      }
      const title = command.title.trim();
      if (!isSingleLineName(title)) {
        return reject('InvalidTitle', 'Choose a single-line title of 1 to 80 characters.');
      }
      // Likewise, the title a Thread already shows is not a new one.
      if (title !== state.threadTitle && hasControlCharacter(title)) {
        return reject('InvalidTitle', 'Choose a title without control characters.');
      }
      if (expectedTitle !== undefined && expectedTitle !== state.threadTitle) {
        return reject('StaleTitle', 'This Thread was renamed. Open it again to rename it.');
      }
      return title === state.threadTitle
        ? accept()
        : accept({ _tag: 'ThreadRenamed', threadId, principal, title, source });
    }
    case 'SettleThread':
    case 'ReturnThread': {
      const { threadId, agentId } = command;
      if (state.threads.get(threadId)?.agentName !== agentId) {
        return reject('ThreadNotFound', 'This Thread is unavailable.');
      }
      if (command._tag === 'ReturnThread') {
        return state.filing.settledAt === null ||
          (command.autoSettledSequence !== undefined &&
            command.autoSettledSequence !== state.filing.autoSettledSequence)
          ? accept()
          : accept({ _tag: 'ThreadReturned', threadId });
      }
      if (state.filing.settledAt !== null) {
        return accept();
      }
      const inProgress = [...state.runs.values()].find(
        (run) => run.threadId === threadId && runInProgress(run.status),
      );
      if (inProgress?.status === 'waiting') {
        return reject('ThreadRunning', threadWaiting.settle);
      }
      return inProgress
        ? reject(
            'ThreadRunning',
            'This Thread has a reply in progress. Settle it when the reply finishes.',
          )
        : accept({ _tag: 'ThreadSettled', threadId });
    }
    case 'SaveAgentSection': {
      const { agentId, section, revision } = command;
      if (!state.agents.has(agentId) || state.sections.some((row) => row.agentId !== agentId)) {
        return reject('AgentNotFound', 'This Agent does not own the settings.');
      }
      const current = state.sections.find((row) => row.section === section.kind);
      if ((current?.revision ?? null) !== revision) {
        return Result.fail(staleSection());
      }
      return accept({ _tag: 'AgentSectionSaved', agentId, section });
    }
    case 'ConfigureAgent': {
      // This event records the resolved model and instructions for Runs.
      const { name, instructions, model } = command.agent;
      const stored = state.agents.get(name);
      return stored !== undefined && sameAgent(stored, command.agent)
        ? accept()
        : accept({ _tag: 'AgentConfigured', name, instructions, model });
    }
    case 'OpenThread': {
      if (!state.agents.has(command.agentName)) {
        return reject('AgentNotFound', `No Agent is named ${command.agentName}.`);
      }
      const thread = state.threads.get(command.threadId);
      const { topicId, threadId, agentName } = command;
      if (thread === undefined) {
        const opened = { _tag: 'ThreadOpened', threadId, agentName } as const;
        if (topicId === undefined) {
          return accept(opened);
        }
        if (!state.topics.some((topic) => topic.id === topicId)) {
          return reject(
            'StaleTopic',
            'This Topic is unavailable. Choose a destination and send again.',
          );
        }
        return accept(opened, { _tag: 'ThreadMoved', threadId, topicId, source: 'new-thread' });
      }
      if (topicId !== undefined) {
        return reject('StaleFiling', 'Only a new Thread can set its initial Topic.');
      }
      return thread.agentName === command.agentName
        ? accept()
        : reject(
            'ThreadOpenForAnotherAgent',
            `Thread ${command.threadId} belongs to the Agent ${thread.agentName}.`,
          );
    }
    case 'ReceiveInput': {
      if (!state.threads.has(command.threadId)) {
        return reject('ThreadNotFound', `No Thread has the id ${command.threadId}.`);
      }
      if (state.inputs.has(command.inputId)) {
        return reject('InputExists', `An Input with the id ${command.inputId} already exists.`);
      }
      const attachments = command.attachments ?? [];
      const refs: Array<AttachmentRef> = [];
      for (const attachment of attachments) {
        if (attachment.kind === 'new') {
          refs.push(attachment.ref);
          continue;
        }
        const { id, name } = attachment;
        // Content that arrives new in the same Input counts as held.
        const held =
          state.heldContent.get(id) ??
          attachments.flatMap((a) => (a.kind === 'new' && a.ref.id === id ? [a.ref] : []))[0];
        if (held === undefined) {
          return reject(
            'AttachmentNotHeld',
            `${name} is no longer available to send again. Attach the file again.`,
          );
        }
        refs.push({ id, name, contentType: held.contentType, size: held.size });
      }
      const received = {
        _tag: 'InputReceived',
        threadId: command.threadId,
        inputId: command.inputId,
        principal: command.principal,
        input: { ...command.input, attachments: refs },
      } as const;
      // A new Input returns a settled Thread.
      return state.filing.settledAt === null
        ? accept(received)
        : accept(received, { _tag: 'ThreadReturned', threadId: command.threadId });
    }
    case 'StartRun': {
      if (!state.threads.has(command.threadId)) {
        return reject('ThreadNotFound', `No Thread has the id ${command.threadId}.`);
      }
      const input = state.inputs.get(command.inputId);
      if (input === undefined) {
        return reject('InputNotFound', `No Input has the id ${command.inputId}.`);
      }
      if (input.threadId !== command.threadId) {
        return reject(
          'InputInAnotherThread',
          `Input ${command.inputId} belongs to Thread ${input.threadId}.`,
        );
      }
      if (input.runId !== undefined) {
        return reject(
          'InputAlreadyStartedRun',
          `Input ${command.inputId} already started Run ${input.runId}.`,
        );
      }
      if (state.runs.has(command.runId)) {
        return reject('RunExists', `A Run with the id ${command.runId} already exists.`);
      }
      if (state.filing.settledAt !== null) {
        return reject('ThreadSettled', 'This Thread is settled. Return it before starting a Run.');
      }
      const busy = [...state.runs.values()].find(
        (run) => run.threadId === command.threadId && runInProgress(run.status),
      );
      if (busy?.status === 'waiting') {
        return reject('ThreadBusy', threadWaiting.startRun(command.threadId, busy.id));
      }
      if (busy !== undefined) {
        return reject(
          'ThreadBusy',
          `Thread ${command.threadId} already has Run ${busy.id} running. Wait for it to end before sending another message.`,
        );
      }
      return accept({
        _tag: 'RunStarted',
        threadId: command.threadId,
        runId: command.runId,
        inputId: command.inputId,
        inForce: command.inForce,
      });
    }
    case 'CompactThread':
    case 'RecordAssistantMessage':
    case 'CompleteRun':
    case 'StopRun':
    case 'FailRun': {
      const run = state.runs.get(command.runId);
      if (run === undefined) {
        return reject('RunNotFound', `No Run has the id ${command.runId}.`);
      }
      // Only Stop Run ends a Run that waits for the owner.
      if (run.status === 'waiting' && command._tag !== 'StopRun') {
        return reject(
          'RunWaitingForOwner',
          `Run ${command.runId} is waiting for the owner's answer.`,
        );
      }
      if (!runInProgress(run.status)) {
        return reject('RunEnded', `Run ${command.runId} has already ${run.status}.`);
      }
      if (command._tag === 'CompleteRun') {
        // A Run that completes leaves no tool call without a result, so the
        // Thread's next Context has a result for every call.
        const open = state.toolCalls.find(({ ended }) => !ended);
        return open === undefined
          ? completeRun(run, state)
          : reject(
              'ToolCallOpen',
              `Run ${command.runId} has tool call ${open.id} without a result. End every tool call before completing the Run.`,
            );
      }
      if (command._tag === 'CompactThread') {
        if (command.summary.trim() === '' || !coversWholeRuns(state.context, command)) {
          return reject(
            'InvalidCompaction',
            'A Compaction needs a working brief and must cover whole ended Runs up to the next Input.',
          );
        }
        return accept({ ...command, _tag: 'ThreadCompacted', threadId: run.threadId });
      }
      // A Run that ends early leaves no tool call without a result, so its
      // Thread's next Context has a result for every call.
      const closed =
        command._tag === 'StopRun'
          ? closeOpenToolCalls(run, state.toolCalls, 'stop')
          : command._tag === 'FailRun'
            ? closeOpenToolCalls(run, state.toolCalls, 'failure')
            : [];
      return accept(...closed, runEvent(run, command));
    }
    case 'RecordPolicyTable': {
      const { _tag, ...recorded } = command;
      return state.policyTable === command.tableId
        ? accept()
        : accept({ _tag: 'PolicyTableRecorded', ...recorded });
    }
    case 'SavePolicyTable':
      return savePolicyTable(state, command);
    case 'DecideToolCall':
    case 'RecordJudgeVerdict':
    case 'StartToolCall':
    case 'EndToolCall': {
      const run = state.runs.get(command.runId);
      if (run === undefined) {
        return reject('RunNotFound', `No Run has the id ${command.runId}.`);
      }
      if (run.status !== 'running') {
        return reject('RunEnded', `Run ${command.runId} has already ${run.status}.`);
      }
      const call = state.toolCalls.find(({ id }) => id === command.toolCallId);
      if (call === undefined) {
        return reject(
          'ToolCallNotFound',
          `Run ${command.runId} made no tool call ${command.toolCallId}.`,
        );
      }
      if (call.ended || (command._tag !== 'EndToolCall' && call.started)) {
        return reject(
          'ToolCallNotOpen',
          `Tool call ${command.toolCallId} has already ${call.ended ? 'ended' : 'started'}.`,
        );
      }
      const { threadId } = run;
      if (command._tag === 'DecideToolCall') {
        return decideToolCall(state, call, threadId, command);
      }
      if (command._tag === 'RecordJudgeVerdict') {
        return recordJudgeVerdict(call, threadId, command);
      }
      // Only the Policy's allow, the Judge's run on a call the Policy
      // reviews, or the owner's approval lets a call start, and
      // only a call the Policy did not allow can be refused. An approval lets
      // a call start that the Policy or the Judge asked about, and never one
      // the Policy has since denied.
      if (
        command._tag === 'StartToolCall' &&
        call.decision !== 'allow' &&
        !(call.decision === 'review' && call.verdict === 'run') &&
        !(approved(call) && call.decision !== 'deny')
      ) {
        return reject(
          'ToolCallNotAllowed',
          `Tool call ${command.toolCallId} cannot start: neither the Policy, the Judge nor the owner has allowed it.`,
        );
      }
      if (
        command._tag === 'StartToolCall' &&
        approved(call) &&
        command.tableId !== state.policyTable
      ) {
        return reject(
          'PolicyTableNotRecorded',
          `The approved call ${call.id} needs the latest Policy table.`,
        );
      }
      if (
        command._tag === 'EndToolCall' &&
        command.outcome === 'refused' &&
        (call.decision === null || call.decision === 'allow')
      ) {
        return reject(
          'ToolCallNotRefusable',
          `Tool call ${command.toolCallId} cannot be refused: the Policy has ${call.decision === null ? 'not decided it' : 'allowed it'}.`,
        );
      }
      const { step, toolCallId } = command;
      return command._tag === 'StartToolCall'
        ? accept({
            _tag: 'ToolCallStarted',
            threadId,
            runId: run.id,
            step,
            toolCallId,
            name: call.name,
            toolClass: command.toolClass,
            principal: command.principal,
            arguments: call.arguments,
          })
        : accept({
            _tag: 'ToolCallEnded',
            threadId,
            runId: run.id,
            step,
            toolCallId,
            outcome: command.outcome,
            content: command.content,
            durationMs: command.durationMs,
            nothingToReport: command.nothingToReport ?? false,
          });
    }
    case 'RecoverRun': {
      const run = state.runs.get(command.runId);
      if (run === undefined) {
        return reject('RunNotFound', `No Run has the id ${command.runId}.`);
      }
      if (run.status !== 'running') {
        return reject('RunEnded', `Run ${command.runId} has already ${run.status}.`);
      }
      const { threadId } = run;
      if (loopEnded(run, state.toolCalls)) {
        return completeRun(run, state);
      }
      // Cut off again with no progress: no new step, verdict or Approval.
      if (continuedAt(run, state.runs) === run.lastStep && !state.judgedOrAskedSinceContinued) {
        return accept(...closeOpenToolCalls(run, state.toolCalls, 'restart'), {
          _tag: 'RunFailed',
          threadId,
          runId: run.id,
          reason: cutOffTwiceReason,
        });
      }
      // A read that a restart cut off runs again when the Run continues. Any
      // other call that started has an unknown outcome, and runs no more.
      const cutOff = closeOpenToolCalls(
        run,
        state.toolCalls.filter((call) => call.started && call.toolClass !== 'read'),
        'restart',
      );
      return accept(...cutOff, {
        _tag: 'RunContinued',
        threadId,
        runId: run.id,
        step: run.lastStep + cutOff.length,
        liveOutputId: command.liveOutputId,
        inForce: command.inForce,
        cause: 'restart',
      });
    }
    case 'RequestApproval':
      return requestApproval(state, command);
    case 'WaitForOwner':
      return waitForOwner(state, command);
    case 'AnswerApproval':
      return answerApproval(state, command);
    default: {
      const _exhaustive: never = command;
      return _exhaustive;
    }
  }
}

/** The sentence that refuses a save of the Policy made from a table that is no longer in force. */
export const stalePolicyTable =
  'The Policy changed since this page loaded it, so nothing was saved. Reload the Policy to see the latest rules.';

/** The sentence that refuses a save of the Policy whose rule `rule` cannot be read. */
export function unreadablePolicyRule(rule: number, problem: string): string {
  return `Rule ${rule} cannot be read: it ${problem}. Nothing was saved.`;
}

/**
 * Records the owner's rules as the table in force, with the server's default
 * rows (docs/thread-store.md, "Editing the Policy"). A save made from a table
 * that is no longer the last one recorded, or with a rule that cannot be
 * read, records nothing; so does a save with the rules already in force.
 */
function savePolicyTable(
  state: DecisionState,
  command: Extract<Command, { _tag: 'SavePolicyTable' }>,
): Decision {
  if (state.policyTable !== command.revision) {
    return reject('StalePolicyTable', stalePolicyTable);
  }
  const built = ownerTable(command.rules);
  if (built.kind === 'unreadable') {
    return reject('UnreadablePolicyRule', unreadablePolicyRule(built.rule, built.problem));
  }
  const { id, table } = built.policy;
  return id === state.policyTable
    ? accept()
    : accept({ _tag: 'PolicyTableRecorded', tableId: id, table, source: 'owner' });
}

/** Records the Policy's decision on an open call that has none, from the table last recorded. */
function decideToolCall(
  state: DecisionState,
  call: ToolCallRecord,
  threadId: string,
  command: Extract<Command, { _tag: 'DecideToolCall' }>,
): Decision {
  // A call is decided once, with one exception: the Policy in force when the
  // owner's approval is taken up may deny the approved call, and that deny is
  // a decision of its own, so the refusal names its rule and table.
  const deniesApproved = command.outcome === 'deny' && call.decision !== 'deny' && approved(call);
  if (call.decision !== null && !deniesApproved) {
    return reject('ToolCallNotOpen', `Tool call ${call.id} has already been decided.`);
  }
  // The decision and start commit together. A Judge may have been reading
  // the call while the owner changed the Schedule’s advance approval.
  const {
    _tag,
    ownerChoice = null,
    advanceApproval = null,
    approvalShownToJudge,
    ...decision
  } = command;
  const expected = advanceApproval ?? approvalShownToJudge;
  if (expected) {
    const current =
      command.principal.kind === 'schedule'
        ? state.scheduling.schedules.get(command.principal.scheduleId)?.approval
        : null;
    if (!sameApproval(expected, current ?? null)) {
      return reject('StaleAdvanceApproval', 'The Schedule no longer has this advance approval.');
    }
  }
  if (state.policyTable !== command.tableId) {
    return reject(
      'PolicyTableNotRecorded',
      `Tool call ${call.id} was decided from a Policy table that is not the last one recorded.`,
    );
  }
  return accept({ _tag: 'ToolCallDecided', threadId, ...decision, ownerChoice, advanceApproval });
}

/**
 * Records the Judge's verdict on an open call the Policy decided review. A
 * call is judged once: a verdict commits with the call's start or its
 * Approval, so a call with a verdict is never judged again.
 */
function recordJudgeVerdict(
  call: ToolCallRecord,
  threadId: string,
  command: Extract<Command, { _tag: 'RecordJudgeVerdict' }>,
): Decision {
  if (call.decision !== 'review' || call.verdict !== null) {
    return reject(
      'ToolCallNotReviewed',
      call.verdict === null
        ? `Tool call ${call.id} cannot be judged: the Policy decided it ${call.decision ?? 'nothing yet'}.`
        : `Tool call ${call.id} has already been judged.`,
    );
  }
  const { _tag, ...verdict } = command;
  return accept({ _tag: 'JudgeVerdictRecorded', threadId, ...verdict });
}

/**
 * Whether a Run's recorded steps already end its loop, so that it only needs
 * Run completed: its last recorded step is a reply that called no tool, and
 * every tool call of the Run has a result.
 */
export function loopEnded(run: RunRecord, toolCalls: ReadonlyArray<ToolCallRecord>): boolean {
  return (
    run.lastStep > 0 &&
    run.lastStep === run.lastReplyStep &&
    !toolCalls.some(({ replyStep }) => replyStep === run.lastReplyStep) &&
    toolCalls.every(({ ended }) => ended)
  );
}

/**
 * Records a result for each of `toolCalls` that has none, as the steps after
 * the Run's last, when the Run is cut off by `ending`: cut off for a call that
 * started, whose outcome is unknown, and not run for a call that never
 * started. A stop retires a waiting Approval, and its call never runs.
 */
function closeOpenToolCalls(
  run: RunRecord,
  toolCalls: ReadonlyArray<ToolCallRecord>,
  ending: keyof typeof toolCallCutOff,
): Array<OdinEvent> {
  const open = toolCalls.filter(({ ended }) => !ended);
  return open.map((call, index) => ({
    _tag: 'ToolCallEnded',
    threadId: run.threadId,
    runId: run.id,
    step: run.lastStep + index + 1,
    toolCallId: call.id,
    outcome: call.started ? 'cut-off' : 'not-run',
    content: call.started
      ? toolCallCutOff[ending]
      : ending === 'stop' && call.approval?.state.kind === 'waiting'
        ? toolCallRetired
        : toolCallNotRun,
    durationMs: null,
    nothingToReport: false,
  }));
}

/** Whether the owner approved the call. */
function approved(call: ToolCallRecord): boolean {
  return call.approval?.state.kind === 'answered' && call.approval.state.answer === 'approved';
}

/**
 * Records the Approval the owner is asked for an open call of a running Run:
 * one the Policy decided ask, or, with the Judge's reason, one it decided
 * review that the Judge raised to an ask. A call is asked about once.
 */
function requestApproval(
  state: DecisionState,
  command: Extract<Command, { _tag: 'RequestApproval' }>,
): Decision {
  const run = state.runs.get(command.runId);
  if (run === undefined) {
    return reject('RunNotFound', `No Run has the id ${command.runId}.`);
  }
  if (run.status !== 'running') {
    return reject('RunEnded', `Run ${command.runId} is not running: it is ${run.status}.`);
  }
  const call = state.toolCalls.find(({ id }) => id === command.toolCallId);
  if (call === undefined) {
    return reject(
      'ToolCallNotFound',
      `Run ${command.runId} made no tool call ${command.toolCallId}.`,
    );
  }
  if (call.started || call.ended) {
    return reject(
      'ToolCallNotOpen',
      `Tool call ${command.toolCallId} has already ${call.ended ? 'ended' : 'started'}.`,
    );
  }
  // The Policy's ask asks, and so does a call a tool's check raised to ask;
  // a reviewed call asks only on the Judge's ask.
  const asks =
    command.why.source === 'judge'
      ? call.decision === 'review' && call.verdict === 'ask'
      : call.decision === 'ask' &&
        (command.why.source === 'policy' || call.ownerChoice?.raised === true);
  if (!asks || call.approval !== null) {
    return reject(
      'ToolCallNotAsked',
      call.approval === null
        ? `Tool call ${command.toolCallId} cannot ask the owner: the Policy decided it ${call.decision ?? 'nothing yet'}.`
        : `Tool call ${command.toolCallId} has already asked the owner.`,
    );
  }
  return accept({
    _tag: 'ApprovalRequested',
    threadId: run.threadId,
    runId: run.id,
    approvalId: command.approvalId,
    toolCallId: call.id,
    toolName: call.name,
    text: command.text,
    why: command.why,
  });
}

/**
 * Parks a running Run on its unanswered Approvals. Every other
 * call of its last reply has a result, so the Run holds nothing but the
 * Approvals.
 */
function waitForOwner(
  state: DecisionState,
  command: Extract<Command, { _tag: 'WaitForOwner' }>,
): Decision {
  const run = state.runs.get(command.runId);
  if (run === undefined) {
    return reject('RunNotFound', `No Run has the id ${command.runId}.`);
  }
  if (run.status !== 'running') {
    return reject('RunEnded', `Run ${command.runId} is not running: it is ${run.status}.`);
  }
  const open = state.toolCalls.filter(({ ended }) => !ended);
  const waiting = open.filter((call) => call.approval?.state.kind === 'waiting');
  if (waiting.length === 0 || waiting.length !== open.length) {
    return reject(
      'NothingToWaitFor',
      waiting.length === 0
        ? `Run ${command.runId} has no Approval to wait for.`
        : `Run ${command.runId} has tool calls to run before it waits.`,
    );
  }
  return accept({ _tag: 'RunWaiting', threadId: run.threadId, runId: run.id });
}

/**
 * Records the owner's answer to an Approval of a waiting Run, as the Run's
 * next step, with how long it waited. The answer to the last unanswered
 * Approval continues the Run under its own id with a new live output.
 */
function answerApproval(
  state: DecisionState,
  command: Extract<Command, { _tag: 'AnswerApproval' }>,
): Decision {
  const call = state.toolCalls.find(({ approval }) => approval?.id === command.approvalId);
  const approval = call?.approval;
  const run =
    approval === undefined || approval === null ? undefined : state.runs.get(approval.runId);
  if (call === undefined || approval === undefined || approval === null || run === undefined) {
    return reject('ApprovalNotFound', `No Approval has the id ${command.approvalId}.`);
  }
  if (approval.state.kind === 'answered') {
    return reject(
      'ApprovalAnswered',
      `This Approval was already answered: the owner ${approval.state.answer} it.`,
    );
  }
  if (approval.state.kind === 'retired' || run.status !== 'waiting') {
    return reject(
      'RunNotWaiting',
      approval.state.kind === 'retired' || !runInProgress(run.status)
        ? `Run ${run.id} is no longer waiting for this Approval: it ${run.status}.`
        : `Run ${run.id} is not waiting for this Approval yet. Answer it once the Run waits.`,
    );
  }
  const step = run.lastStep + 1;
  const answered: OdinEvent = {
    _tag: 'ApprovalAnswered',
    threadId: run.threadId,
    runId: run.id,
    step,
    approvalId: approval.id,
    toolCallId: call.id,
    answer: command.answer,
    principal: command.principal,
    waitedMs: Math.max(0, Date.parse(command.answeredAt) - Date.parse(approval.requestedAt)),
  };
  const stillWaiting = state.toolCalls.some(
    (other) => other.id !== call.id && other.approval?.state.kind === 'waiting',
  );
  return stillWaiting
    ? accept(answered)
    : accept(answered, {
        _tag: 'RunContinued',
        threadId: run.threadId,
        runId: run.id,
        step,
        liveOutputId: command.liveOutputId,
        inForce: command.inForce,
        cause: 'answer',
      });
}

/**
 * The step a Run last continued from, or null. A Run that a server before
 * continuation left running as the retry of its Input, the second Run of that
 * Input, counts as continued once at step 0, so the two-attempt bound holds
 * across the upgrade.
 */
function continuedAt(run: RunRecord, runs: ReadonlyMap<string, RunRecord>): number | null {
  if (run.continuedAtStep !== null) {
    return run.continuedAtStep;
  }
  const retry = [...runs.values()].some(
    (other) => other.inputId === run.inputId && other.id !== run.id,
  );
  return retry ? 0 : null;
}

/** Only message sequences count. Intervening events can belong to any Thread. */
function coversWholeRuns(
  messages: DecisionState['context'],
  { next, through }: Extract<Command, { _tag: 'CompactThread' }>,
): boolean {
  const cut = messages.findIndex((m) => m.sequence === next && m.role === 'user');
  if (cut <= 0 || messages[cut - 1]?.sequence !== through) {
    return false;
  }

  const covered = new Set<string>();
  for (const { role, runId, status, open } of messages.slice(0, cut)) {
    // A delivered report belongs to no Run of the Thread, and is always whole.
    if (role === 'report') {
      continue;
    }
    if (runId === null || status === null || runInProgress(status) || open) {
      return false;
    }
    covered.add(runId);
  }
  return !messages.slice(cut).some(({ runId }) => runId !== null && covered.has(runId));
}

/**
 * Completes a Run, and settles its Thread when nothing keeps it on the list:
 * for a Request's Run, unless the owner wrote in the Thread, and for any other
 * when the owner answered one of its Approvals. A pinned Thread stays.
 */
function completeRun(run: RunRecord, state: DecisionState) {
  const { threadId, id: runId } = run;
  const completed = { _tag: 'RunCompleted', threadId, runId } as const;
  const { ofRequest, ownerWrote } = state.settling;
  const settles = ofRequest
    ? !ownerWrote
    : state.toolCalls.some((call) => call.approval?.state.kind === 'answered');
  return settles && !state.filing.pinned
    ? accept(completed, { _tag: 'ThreadSettled', threadId, runId })
    : accept(completed);
}

/** The event for a command on a running Run, on the Run's own Thread. */
function runEvent(
  run: RunRecord,
  command: Extract<Command, { _tag: 'RecordAssistantMessage' | 'StopRun' | 'FailRun' }>,
): OdinEvent {
  const { threadId } = run;
  switch (command._tag) {
    case 'RecordAssistantMessage':
      return {
        _tag: 'AssistantMessageRecorded',
        threadId,
        runId: run.id,
        step: command.step,
        modelCallId: command.modelCallId,
        messageId: command.messageId,
        text: command.text,
        toolCalls: command.toolCalls ?? [],
      };
    case 'StopRun':
      return { _tag: 'RunStopped', threadId, runId: run.id, principal: command.principal };
    case 'FailRun':
      return { _tag: 'RunFailed', threadId, runId: run.id, reason: command.reason };
    default: {
      const _exhaustive: never = command;
      return _exhaustive;
    }
  }
}

function sameAgent(stored: AgentRecord, configured: AgentRecord): boolean {
  return (
    stored.instructions === configured.instructions &&
    stored.model.provider === configured.model.provider &&
    stored.model.baseURL === configured.model.baseURL &&
    stored.model.model === configured.model.model &&
    stored.model.apiKeyEnv === configured.model.apiKeyEnv
  );
}
