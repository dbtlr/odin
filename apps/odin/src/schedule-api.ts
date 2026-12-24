import {
  AdvanceApproval,
  ExecutionOutcome,
  ScheduleDefinition,
  ScheduleReporting,
  MissedFirings,
  ScheduleAccess,
  ScheduleWork,
} from '@odin/core/schedules/model';
import { ScheduleRule } from '@odin/core/schedules/rules';
import { Schema } from 'effect';

// The owner's Schedules as `/api/schedules` reads and changes them
// (docs/thread-store.md, "Managing Schedules"). The chat page and the server
// share these shapes. The server makes every change through the same
// operations as the Agent's Schedule tools.

/** Where a new Schedule reports: a Thread of its own, or an existing Thread of the Agent. */
const DestinationChoice = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('dedicated') }),
  Schema.Struct({ kind: Schema.Literal('thread'), threadId: Schema.NonEmptyString }),
]);

/** What the owner sets on a Schedule in the UI. */
export const ScheduleDraft = Schema.Struct({
  name: Schema.String,
  instructions: Schema.String,
  rule: ScheduleRule,
  work: ScheduleWork,
  reporting: ScheduleReporting,
  maxActive: Schema.Number,
  missed: MissedFirings,
  access: ScheduleAccess,
  /**
   * The advance approval of the fixed action, naming the version the owner
   * saw, or null for none. The server refuses a version the tool no longer
   * enforces, so the owner approves exactly what runs.
   */
  approval: Schema.NullOr(Schema.Struct({ version: Schema.NonEmptyString })),
});
export type ScheduleDraft = typeof ScheduleDraft.Type;

const id = { scheduleId: Schema.NonEmptyString };

/** A change the owner makes to their Schedules. */
export const ScheduleChange = Schema.Union([
  Schema.Struct({
    action: Schema.Literal('create'),
    draft: ScheduleDraft,
    destination: DestinationChoice,
  }),
  Schema.Struct({
    action: Schema.Literal('edit'),
    ...id,
    /** The revision the owner edited, so a change made elsewhere since is not overwritten. */
    revision: Schema.NonEmptyString,
    draft: ScheduleDraft,
    destination: Schema.NonEmptyString,
  }),
  Schema.Struct({ action: Schema.Literal('pause'), ...id }),
  Schema.Struct({ action: Schema.Literal('resume'), ...id }),
  Schema.Struct({ action: Schema.Literal('delete'), ...id }),
]);
export type ScheduleChange = typeof ScheduleChange.Type;

/** A Schedule as the list and its pages show it. */
export const ScheduleView = Schema.Struct({
  id: Schema.String,
  status: Schema.Literals(['active', 'paused']),
  definition: ScheduleDefinition,
  approval: Schema.NullOr(AdvanceApproval),
  revision: Schema.String,
  /** The next firing as an ISO time, or null while paused or for a rule that no longer fires. */
  nextFiring: Schema.NullOr(Schema.String),
  /** How many executions wait for the owner's answer to an Approval. */
  waiting: Schema.Number,
  destinationTitle: Schema.String,
});
export type ScheduleView = typeof ScheduleView.Type;

/** One execution as a Schedule's recent runs and run history list it. */
export const ExecutionView = Schema.Struct({
  id: Schema.String,
  dueAt: Schema.String,
  startedAt: Schema.String,
  endedAt: Schema.NullOr(Schema.String),
  deliveredAt: Schema.NullOr(Schema.String),
  /** The Thread its report goes to, captured when it started, even after a move. */
  destination: Schema.String,
  destinationTitle: Schema.String,
  catchUp: Schema.Boolean,
  outcome: Schema.NullOr(ExecutionOutcome),
  /** `waiting` while it waits for the owner, `running` while it runs, else `ended`. */
  state: Schema.Literals(['running', 'waiting', 'ended']),
  /** When the oldest unanswered Approval was requested. */
  waitingSince: Schema.optionalKey(Schema.String),
  /** Whether it reported a result in findings-and-failures mode, where a quiet success posts nothing. */
  finding: Schema.Boolean,
});
export type ExecutionView = typeof ExecutionView.Type;

/** An Approval an execution asked for, in the shape of the chat page's slip. */
const ExecutionApproval = Schema.Struct({
  id: Schema.String,
  toolCallId: Schema.String,
  toolName: Schema.String,
  request: Schema.String,
  approve: Schema.String,
  deny: Schema.String,
  question: Schema.optionalKey(Schema.String),
  arguments: Schema.optionalKey(Schema.String),
  why: Schema.Union([
    Schema.Struct({
      source: Schema.Literal('policy'),
      rule: Schema.Union([
        Schema.Struct({ source: Schema.Literal('file'), rule: Schema.Number }),
        Schema.Struct({ source: Schema.Literal('default'), row: Schema.String }),
      ]),
      raisedForUnreadableRule: Schema.Boolean,
    }),
    Schema.Struct({ source: Schema.Literal('judge'), reason: Schema.String }),
    Schema.Struct({
      source: Schema.Literal('owner-choice'),
      choice: Schema.Literals(['title', 'topic', 'schedule']),
    }),
  ]),
  requestedAt: Schema.String,
  state: Schema.Literals(['waiting', 'approved', 'declined', 'retired']),
  answeredAt: Schema.optionalKey(Schema.String),
});

/** One execution in full, for the run's detail page. */
export const ExecutionDetail = Schema.Struct({
  ...ExecutionView.fields,
  /** What the execution kept for its life: the action, its approval, and its work. */
  work: ScheduleWork,
  approved: Schema.NullOr(AdvanceApproval),
  toolCalls: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      arguments: Schema.String,
      decision: Schema.NullOr(Schema.String),
      advanceApproval: Schema.Boolean,
      outcome: Schema.NullOr(Schema.String),
      durationMs: Schema.NullOr(Schema.Number),
      result: Schema.NullOr(Schema.String),
      /** Whether the scheduler made this call itself, as the fixed action. */
      fixed: Schema.Boolean,
    }),
  ),
  replies: Schema.Array(Schema.String),
  approvals: Schema.Array(ExecutionApproval),
  report: Schema.NullOr(
    Schema.Struct({ text: Schema.String, author: Schema.Literals(['scheduler', 'agent']) }),
  ),
  failure: Schema.NullOr(Schema.String),
});
export type ExecutionDetail = typeof ExecutionDetail.Type;

/** A tool a Schedule may be granted or approved to call. */
const CatalogEntry = Schema.Struct({
  name: Schema.String,
  title: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.String),
  connection: Schema.optionalKey(Schema.String),
});

/** What `GET /api/schedules` answers. */
export const SchedulesView = Schema.Struct({
  schedules: Schema.Array(ScheduleView),
  /** The Connection tools a Schedule may be granted or approved to call. */
  catalog: Schema.Array(CatalogEntry),
  /** The Agent's Threads a Schedule can report to. */
  threads: Schema.Array(Schema.Struct({ threadId: Schema.String, title: Schema.String })),
  /** For `?scheduleId=`, its newest `?runs=` executions (40 by default), newest first, and its skipped firings. */
  executions: Schema.Array(ExecutionView),
  /** Whether the Schedule has executions earlier than those listed. */
  moreRuns: Schema.Boolean,
  skipped: Schema.Array(Schema.Struct({ dueAt: Schema.String, skippedAt: Schema.String })),
  /** For `?executionId=`, that execution of the selected Schedule in full. */
  execution: Schema.NullOr(ExecutionDetail),
});
export type SchedulesView = typeof SchedulesView.Type;
