import { Option, Schema } from 'effect';
import { attachmentUrl } from '../attachments.ts';
import type { AttachmentRef } from '../attachments.ts';
import { leftOut } from '../complete-arguments.ts';
import { approvalArgument } from '../tools.ts';
import { cutOffTwiceReason, retryStoppedReason } from './decider.ts';
import type { Filing, Topic } from './decider.ts';
import type { ApprovalReason, InputContent, StoredEvent, ToolCallOutcome } from './events.ts';
import type { ScheduleRule } from '../schedules/rules.ts';
import { ScheduleProposal } from '../schedules/model.ts';

const decodeProposal = Schema.decodeUnknownOption(Schema.fromJsonString(ScheduleProposal));

/** An Attachment as the chat page shows it, with the route that reads its bytes. */
export interface ExchangeAttachment extends AttachmentRef {
  readonly url: string;
}

export interface Exchange {
  readonly inputId: string;
  /** The Caller that sent it, for a Request. Absent for the owner's message. */
  readonly caller?: string;
  /** When a Caller's Request arrived. A restart moves `startedAt` and leaves this. */
  readonly askedAt?: string;
  /** The Input's text, empty when it has only attachments. */
  readonly text: string;
  readonly attachments: ReadonlyArray<ExchangeAttachment>;
  readonly runId: string;
  /** The live output a client follows for this Run: its own id until it continues after a restart. */
  readonly liveOutput: string;
  readonly startedAt: string;
  readonly restartedAt?: string;
  readonly endedAt?: string;
  readonly status:
    | 'thinking'
    | 'replying'
    | 'waiting'
    | 'completed'
    | 'stopped'
    | 'failed'
    | 'cut-off';
  readonly reason?: string;
  /** The Approvals the Run asked for, in the order it asked. Absent when it asked for none. */
  readonly approvals?: ReadonlyArray<ExchangeApproval>;
}

/**
 * An Approval as the chat page shows it (docs/thread-store.md, "Waiting for
 * the owner"): the call it is for, what the owner is asked, why, and where it
 * stands. An answered Approval has when the answer came and how long it waited.
 */
export interface ExchangeApproval {
  readonly id: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly request: string;
  readonly approve: string;
  readonly deny: string;
  /** What the slip asks above the complete arguments, when the request leaves some of them out. */
  readonly question?: string;
  /**
   * The call's arguments as recorded, JSON text, beside a `question`. A row of
   * the list has both only while the Approval waits.
   */
  readonly arguments?: string;
  readonly why: ApprovalReason;
  readonly requestedAt: string;
  /** How many of the Run's replies came before it was asked: where the Run waited for it. */
  readonly afterReplies: number;
  readonly state: 'waiting' | 'approved' | 'declined' | 'retired';
  readonly answeredAt?: string;
  readonly waitedMs?: number;
  /** For a call that creates or changes a Schedule: the whole scope it would leave, and what it adds. */
  readonly proposal?: ScheduleProposal;
}
/** A report a Schedule delivered to a Thread, as its row names it. */
export interface ReportLine {
  readonly scheduleId: string;
  readonly scheduleName: string;
  readonly executionId: string;
  /** Whether the scheduler posted the tool's result directly or the Agent wrote it. */
  readonly author: 'scheduler' | 'agent';
  readonly deliveredAt: string;
}

/**
 * A delivered report in the selected Thread's transcript: its text, the
 * exchange it follows (null when it came before any), and, from the
 * Schedule's records, when its execution started and the rule it ran under.
 */
export interface TranscriptReport extends ReportLine {
  readonly text: string;
  readonly afterInput: string | null;
  readonly ranAt: string;
  readonly rule: ScheduleRule | null;
}

export interface ThreadSummary extends Filing {
  readonly threadId: string;
  /**
   * The title the Thread was given, else its first Input's text, or its
   * first attachment's name when it has no text, or the Schedule's name when
   * a report came first.
   */
  readonly title: string;
  /** Whether `title` is an attachment's name. */
  readonly titleFromAttachment: boolean;
  readonly activityAt: string;
  /** The latest exchange. Absent for a Thread that holds only reports. */
  readonly latest?: Exchange;
  /** The latest report, when one was delivered after the latest exchange. */
  readonly report?: ReportLine;
}
/**
 * One tool call of a Run, as a reply's details list it: when it started and
 * ended, and how. A call that never started has no start, and one still
 * running has no end. A call the Policy refused is listed as not run.
 */
export interface ToolCallLine {
  readonly id: string;
  readonly name: string;
  readonly startedAt?: string;
  readonly endedAt?: string;
  readonly outcome?: Exclude<ToolCallOutcome, 'refused'>;
  /** How long the tool ran, or null when it did not run to an end. */
  readonly durationMs?: number | null;
  /**
   * The Judge's reason, when the Policy had the call reviewed and the Judge
   * let it run. A call the Judge raised to an ask carries its reason on its
   * Approval's `why` instead.
   */
  readonly judgedToRun?: string;
  /**
   * What a returned filing tool changed, as the byline fold says it, such as
   * "Renamed this Thread to “Fleet restart plan”". Absent for any other call
   * and for one that changed nothing.
   */
  readonly change?: string;
}
interface CompactionLine {
  readonly at: string;
  readonly afterTools: number;
  readonly summary: string;
}

export interface TranscriptEntry extends Exchange {
  readonly compactions?: ReadonlyArray<CompactionLine>;
  /** The texts of the Run's replies, in order; a reply that only called tools has none. */
  readonly replies: ReadonlyArray<string>;
  readonly toolCalls: ReadonlyArray<ToolCallLine>;
}
/** A Topic with how many Threads are filed in it, settled ones and ones the list leaves out included. */
export interface CountedTopic extends Topic {
  readonly members: number;
}
export interface ChatView {
  readonly topics: ReadonlyArray<CountedTopic>;
  readonly threads: ReadonlyArray<ThreadSummary>;
  readonly transcript: ReadonlyArray<TranscriptEntry>;
  /** The selected Thread's delivered reports, in order. */
  readonly reports: ReadonlyArray<TranscriptReport>;
}

/** What chat view reads of a report's execution and Schedule, which live outside its Thread. */
export type ReportRecords = (report: ReportLine) => Pick<TranscriptReport, 'ranAt' | 'rule'>;

const renamed = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ title: Schema.String, renamed: Schema.Boolean })),
);
const moveArguments = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ threadId: Schema.String })),
);
const moved = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ title: Schema.String, topic: Schema.String, moved: Schema.Boolean }),
  ),
);
const created = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ topic: Schema.String })),
);

/**
 * What a filing tool's call changed, from its arguments and its result, in
 * `threadId`'s transcript: none for another tool, or a call that changed
 * nothing. Text from the call is cleaned and cut as an Approval's is, so a
 * later rename leaves the sentence as it was.
 */
export function filingChange(
  name: string,
  argumentsText: string,
  result: string,
  threadId: string,
): string | undefined {
  // A call the owner approved leads its result with a line about the answer;
  // the tool's own result is its last line, as JSON has no raw line break.
  const returned = result.slice(result.lastIndexOf('\n') + 1);
  switch (name) {
    case 'rename_thread':
      return Option.getOrUndefined(
        Option.flatMap(renamed(returned), ({ title, renamed: changed }) =>
          changed
            ? Option.some(`Renamed this Thread to “${approvalArgument(title)}”`)
            : Option.none(),
        ),
      );
    case 'move_thread': {
      const own = Option.exists(moveArguments(argumentsText), (call) => call.threadId === threadId);
      return Option.getOrUndefined(
        Option.flatMap(moved(returned), ({ title, topic, moved: changed }) => {
          const thread = own ? 'this Thread' : `“${approvalArgument(title)}”`;
          const destination = topic === 'Unfiled' ? topic : approvalArgument(topic);
          return changed ? Option.some(`Moved ${thread} to ${destination}`) : Option.none();
        }),
      );
    }
    case 'create_topic':
      return Option.getOrUndefined(
        Option.map(
          created(returned),
          ({ topic }) => `Created the Topic “${approvalArgument(topic)}”`,
        ),
      );
    default:
      return undefined;
  }
}

/**
 * An exchange as a row of the list holds it: every row reaches every page, so
 * an answered Approval leaves its call's arguments to the transcript.
 */
function listed(exchange: Exchange): Exchange {
  return exchange.approvals === undefined
    ? exchange
    : {
        ...exchange,
        approvals: exchange.approvals.map((approval) => {
          if (approval.state === 'waiting') {
            return approval;
          }
          const { question: _question, arguments: _arguments, ...answered } = approval;
          return answered;
        }),
      };
}

/** A Thread's title from its first Input. */
function titleOf(input: InputContent): { title: string; titleFromAttachment: boolean } {
  const named = input.attachments[0];
  return input.text === '' && named !== undefined
    ? { title: named.name, titleFromAttachment: true }
    : { title: input.text, titleFromAttachment: false };
}

/** The title a Thread shows: the one it was given, else the one from its first Input. */
function shownTitleOf(given: string | undefined, derived: ReturnType<typeof titleOf>) {
  return given === undefined ? derived : { title: given, titleFromAttachment: false };
}

/**
 * A call that waits for the owner, with its arguments. The log of a Thread
 * that is not selected comes without the replies that record its calls.
 */
export interface WaitingCall {
  readonly runId: string;
  readonly toolCallId: string;
  readonly arguments: string;
}

// A Run that recovery continues keeps its id and names a new live output. A
// log from before continuation can hold a retry, another Run for the same
// Input: replacing the value in insertion order keeps the owner's message in
// place, with just one outcome.
export function chatViewOf(
  events: ReadonlyArray<StoredEvent>,
  selected: string | undefined,
  topics: ReadonlyArray<CountedTopic>,
  filings: ReadonlyMap<string, Filing>,
  givenTitles: ReadonlyMap<string, string>,
  records: ReportRecords = ({ deliveredAt }) => ({ ranAt: deliveredAt, rule: null }),
  waitingCalls: ReadonlyArray<WaitingCall> = [],
): ChatView {
  const titles = new Map<string, ReturnType<typeof titleOf>>();
  const inputs = new Map<string, Pick<Exchange, 'text' | 'attachments' | 'caller' | 'askedAt'>>();
  const exchanges = new Map<string, Exchange>();
  const byRun = new Map<string, string>();
  const compactions = new Map<string, Array<CompactionLine>>();
  const replies = new Map<string, Array<string>>();
  const toolCalls = new Map<string, Map<string, ToolCallLine>>();
  /** Each tool call's arguments, by its Run and its id, for what a filing tool changed. */
  const callArguments = new Map(
    waitingCalls.map((call) => [`${call.runId} ${call.toolCallId}`, call.arguments]),
  );
  /** Updates the line of a Run's tool call, adding it when it is new. */
  const toolCallLine = (runId: string, id: string, update: Partial<ToolCallLine>) => {
    const lines = toolCalls.get(runId) ?? new Map<string, ToolCallLine>();
    const line = lines.get(id) ?? { id, name: update.name ?? '' };
    lines.set(id, { ...line, ...update });
    toolCalls.set(runId, lines);
  };
  /** What each Schedule tool call's check recorded, by its Run and its id. */
  const proposals = new Map<string, string>();
  const approvals = new Map<string, Array<ExchangeApproval>>();
  /** Replaces the Approvals of a Run that match `which` with `update` applied. */
  const updateApprovals = (
    runId: string,
    which: (approval: ExchangeApproval) => boolean,
    update: Partial<ExchangeApproval>,
  ) => {
    const asked = approvals.get(runId);
    if (asked !== undefined) {
      approvals.set(
        runId,
        asked.map((approval) => (which(approval) ? { ...approval, ...update } : approval)),
      );
    }
  };
  const rows = new Map<string, ThreadSummary>();
  const selectedInputs = new Set<string>();
  const reports: Array<TranscriptReport> = [];
  /** The latest exchange's Input in each Thread, which a report that follows it names. */
  const lastInput = new Map<string, string>();
  /** Moves a Thread's row to the newest activity, with `update` applied. */
  const touch = (threadId: string, recordedAt: string, update: Partial<ThreadSummary>) => {
    const row = rows.get(threadId);
    rows.delete(threadId);
    rows.set(threadId, {
      ...(filings.get(threadId) ?? { topicId: null, pinned: false, settledAt: null }),
      threadId,
      ...shownTitleOf(givenTitles.get(threadId), titles.get(threadId)!),
      ...(row?.latest !== undefined && { latest: row.latest }),
      ...(row?.report !== undefined && { report: row.report }),
      ...update,
      activityAt: recordedAt,
    });
  };
  for (const { event, recordedAt } of events) {
    if (event._tag === 'ReportDelivered') {
      const { threadId } = event;
      if (!titles.has(threadId)) {
        titles.set(threadId, { title: event.scheduleName, titleFromAttachment: false });
      }
      const line: ReportLine = {
        scheduleId: event.scheduleId,
        scheduleName: event.scheduleName,
        executionId: event.executionId,
        author: event.report.author,
        deliveredAt: recordedAt,
      };
      if (threadId === selected) {
        reports.push({
          ...line,
          ...records(line),
          text: event.report.text,
          afterInput: lastInput.get(threadId) ?? null,
        });
      }
      touch(threadId, recordedAt, { report: line });
      continue;
    }
    if (
      !('threadId' in event) ||
      event._tag === 'ThreadOpened' ||
      event._tag === 'ThreadMoved' ||
      event._tag === 'ThreadPinSet' ||
      event._tag === 'ThreadRenamed' ||
      event._tag === 'ThreadSettled' ||
      event._tag === 'ThreadReturned'
    ) {
      continue;
    }
    const { threadId } = event;
    if (event._tag === 'InputReceived') {
      if (!titles.has(threadId)) {
        titles.set(threadId, titleOf(event.input));
      }
      inputs.set(event.inputId, {
        ...(event.principal.kind === 'caller' && {
          caller: event.principal.name,
          askedAt: recordedAt,
        }),
        text: event.input.text,
        attachments: event.input.attachments.map((ref) => ({ ...ref, url: attachmentUrl(ref.id) })),
      });
      if (threadId === selected) {
        selectedInputs.add(event.inputId);
      }
      continue;
    }
    const { runId } = event;
    if (event._tag === 'ThreadCompacted') {
      const lines = compactions.get(runId) ?? [];
      lines.push({
        at: recordedAt,
        summary: event.summary,
        afterTools: toolCalls.get(runId)?.size ?? 0,
      });
      compactions.set(runId, lines);
      continue;
    }
    if (event._tag === 'AssistantMessageRecorded') {
      const texts = replies.get(runId) ?? [];
      if (event.text !== '') {
        texts.push(event.text);
      }
      replies.set(runId, texts);
      for (const call of event.toolCalls) {
        toolCallLine(runId, call.id, { name: call.name });
        callArguments.set(`${runId} ${call.id}`, call.arguments);
      }
      continue;
    }
    if (event._tag === 'ToolCallStarted') {
      toolCallLine(runId, event.toolCallId, { name: event.name, startedAt: recordedAt });
      continue;
    }
    if (event._tag === 'ToolCallDecided') {
      if (event.ownerChoice?.choice === 'schedule') {
        proposals.set(`${runId} ${event.toolCallId}`, event.ownerChoice.value);
      }
      continue;
    }
    if (event._tag === 'JudgeVerdictRecorded') {
      if (event.verdict === 'run') {
        toolCallLine(runId, event.toolCallId, { judgedToRun: event.reason });
      }
      continue;
    }
    if (event._tag === 'ApprovalRequested') {
      // Show the recorded grants even when Policy already required an Approval.
      const recorded = proposals.get(`${runId} ${event.toolCallId}`);
      const proposal =
        recorded === undefined ? undefined : Option.getOrUndefined(decodeProposal(recorded));
      const argumentsText = callArguments.get(`${runId} ${event.toolCallId}`) ?? '';
      const question = leftOut({
        toolName: event.toolName,
        request: event.text.request,
        argumentsText,
      });
      approvals.set(runId, [
        ...(approvals.get(runId) ?? []),
        {
          id: event.approvalId,
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          ...event.text,
          ...(question !== undefined && { question, arguments: argumentsText }),
          why: event.why,
          requestedAt: recordedAt,
          afterReplies: replies.get(runId)?.length ?? 0,
          state: 'waiting',
          ...(proposal !== undefined && { proposal }),
        },
      ]);
    }
    if (event._tag === 'ApprovalAnswered') {
      updateApprovals(runId, ({ id }) => id === event.approvalId, {
        state: event.answer,
        answeredAt: recordedAt,
        waitedMs: event.waitedMs,
      });
    }
    if (
      event._tag === 'RunCompleted' ||
      event._tag === 'RunStopped' ||
      event._tag === 'RunFailed'
    ) {
      updateApprovals(runId, ({ state }) => state === 'waiting', { state: 'retired' });
    }
    if (event._tag === 'ToolCallEnded') {
      const name = toolCalls.get(runId)?.get(event.toolCallId)?.name ?? '';
      const change =
        event.outcome === 'returned'
          ? filingChange(
              name,
              callArguments.get(`${runId} ${event.toolCallId}`) ?? '',
              event.content,
              threadId,
            )
          : undefined;
      toolCallLine(runId, event.toolCallId, {
        endedAt: recordedAt,
        outcome: event.outcome === 'refused' ? 'not-run' : event.outcome,
        durationMs: event.durationMs,
        ...(change !== undefined && { change }),
      });
      continue;
    }
    let latest: Exchange;
    if (event._tag === 'ApprovalRequested' || event._tag === 'ApprovalAnswered') {
      latest = { ...exchanges.get(byRun.get(runId)!)!, approvals: approvals.get(runId) };
    } else if (event._tag === 'RunStarted') {
      const { inputId } = event;
      byRun.set(runId, inputId);
      const first = exchanges.get(inputId);
      latest = {
        inputId,
        ...inputs.get(inputId)!,
        runId,
        liveOutput: runId,
        startedAt: recordedAt,
        status: 'thinking',
        restartedAt: first?.endedAt,
      };
    } else if (event._tag === 'RunWaiting') {
      latest = { ...exchanges.get(byRun.get(runId)!)!, status: 'waiting' };
    } else if (event._tag === 'RunContinued' && event.cause === 'answer') {
      // The owner's answer continues the Run with a new live output.
      latest = {
        ...exchanges.get(byRun.get(runId)!)!,
        liveOutput: event.liveOutputId,
        status: 'thinking',
      };
    } else if (event._tag === 'RunContinued') {
      const run = exchanges.get(byRun.get(runId)!)!;
      // The restart lost what the Run had streamed, so its reply is timed
      // from the continuation, as a retry's was.
      latest = {
        ...run,
        liveOutput: event.liveOutputId,
        startedAt: recordedAt,
        restartedAt: recordedAt,
      };
    } else {
      const run = exchanges.get(byRun.get(runId)!)!;
      const asked = approvals.get(runId);
      const ended = { ...run, endedAt: recordedAt, ...(asked && { approvals: asked }) };
      if (event._tag === 'RunFailed') {
        latest =
          event.reason === cutOffTwiceReason ||
          (run.restartedAt && event.reason === retryStoppedReason)
            ? { ...ended, status: 'cut-off' }
            : { ...ended, status: 'failed', reason: event.reason };
      } else {
        latest = { ...ended, status: event._tag === 'RunCompleted' ? 'completed' : 'stopped' };
      }
    }
    exchanges.set(latest.inputId, latest);
    const report = rows.get(threadId)?.report;
    // A report stays the row's newest news until a newer exchange starts.
    const keepsReport =
      report !== undefined &&
      event._tag !== 'RunStarted' &&
      lastInput.get(threadId) === latest.inputId;
    lastInput.set(threadId, latest.inputId);
    touch(threadId, recordedAt, { latest, report: keepsReport ? report : undefined });
  }
  const transcript: Array<TranscriptEntry> = [];
  for (const id of selectedInputs) {
    const entry = exchanges.get(id);
    if (entry) {
      transcript.push({
        ...entry,
        ...(compactions.has(entry.runId) && { compactions: compactions.get(entry.runId) }),
        replies: replies.get(entry.runId) ?? [],
        toolCalls: [...(toolCalls.get(entry.runId)?.values() ?? [])],
      });
    }
  }
  return {
    topics,
    threads: [...rows.values()]
      .map(({ report, latest, ...row }) => ({
        ...row,
        ...(latest !== undefined && { latest: listed(latest) }),
        ...(report !== undefined && { report }),
      }))
      .reverse(),
    transcript,
    reports,
  };
}
