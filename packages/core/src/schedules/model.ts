import { Schema } from 'effect';
import { ScheduleRule } from './rules.ts';

// A Schedule as the Thread store keeps it (docs/thread-store.md
// "Schedules"). These are stored shapes: a change adds a new event version.

/** One exact call the scheduler invokes: a tool by its full name and its complete arguments. */
export const FixedAction = Schema.Struct({
  tool: Schema.String,
  arguments: Schema.Record(Schema.String, Schema.Json),
});
export type FixedAction = typeof FixedAction.Type;

/**
 * What a firing does. `agent` starts an Agent Run on the Schedule's
 * instructions. `action` has the scheduler invoke the fixed action, and then
 * either reports its result directly, with no Agent and no model, or has the
 * Agent interpret it.
 */
export const ScheduleWork = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('agent') }),
  Schema.Struct({
    kind: Schema.Literal('action'),
    action: FixedAction,
    report: Schema.Literals(['direct', 'agent']),
  }),
]);
export type ScheduleWork = typeof ScheduleWork.Type;

/** When an execution's result is posted: always, or only for findings and failures. */
export const ScheduleReporting = Schema.Literals(['every-result', 'findings-and-failures']);
export type ScheduleReporting = typeof ScheduleReporting.Type;

/** What a Schedule does with firings it missed during downtime or at its limit. */
export const MissedFirings = Schema.Literals(['latest', 'skip', 'replay']);
export type MissedFirings = typeof MissedFirings.Type;

/**
 * What the owner granted a Schedule, each off or empty by default: Connection
 * tools by full name, the destination Thread's history, shared memory, and
 * the Schedule's own previous executions.
 */
export const ScheduleAccess = Schema.Struct({
  tools: Schema.Array(Schema.String),
  history: Schema.Boolean,
  memory: Schema.Boolean,
  ownExecutions: Schema.Boolean,
});
export type ScheduleAccess = typeof ScheduleAccess.Type;

/** Everything the owner or the Agent sets on a Schedule. */
export const ScheduleDefinition = Schema.Struct({
  name: Schema.String,
  /** What the Agent works from, for `agent` work and for interpreting an action's result. */
  instructions: Schema.String,
  rule: ScheduleRule,
  work: ScheduleWork,
  reporting: ScheduleReporting,
  /** The most executions running or waiting for the owner at once. */
  maxActive: Schema.Number,
  missed: MissedFirings,
  /** The Thread that receives reports. */
  destination: Schema.String,
  access: ScheduleAccess,
});
export type ScheduleDefinition = typeof ScheduleDefinition.Type;

/**
 * The owner's advance approval of the scheduler's fixed action: the exact
 * tool, its complete arguments, and the version the tool enforces when it
 * runs. It belongs to one Schedule and grants the Agent nothing.
 */
export const AdvanceApproval = Schema.Struct({
  tool: Schema.String,
  arguments: Schema.Record(Schema.String, Schema.Json),
  version: Schema.String,
});
export type AdvanceApproval = typeof AdvanceApproval.Type;

/** The access an execution started with, and the approval it may use, fixed for its life. */
export const ExecutionScope = Schema.Struct({
  definition: ScheduleDefinition,
  approval: Schema.NullOr(AdvanceApproval),
});
export type ExecutionScope = typeof ExecutionScope.Type;

/** How an execution ended, and the report it leaves for its destination, if any. */
export const ExecutionOutcome = Schema.Literals(['reported', 'quiet', 'failed', 'unknown']);
export type ExecutionOutcome = typeof ExecutionOutcome.Type;

/** A report: its text, and whether the scheduler or the Agent wrote it. */
export const ScheduleReport = Schema.Struct({
  text: Schema.String,
  author: Schema.Literals(['scheduler', 'agent']),
});
export type ScheduleReport = typeof ScheduleReport.Type;

/** JSON with its object keys in order, so two equal argument objects read as one. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, each]) => `${JSON.stringify(key)}:${canonicalJson(each)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Whether two advance approvals name the same tool, the same complete arguments and the same version. */
export function sameApproval(a: AdvanceApproval | null, b: AdvanceApproval | null): boolean {
  return a === null || b === null ? a === b : canonicalJson(a) === canonicalJson(b);
}

/** Whether `approval` covers exactly `action`: the same tool and the same complete arguments. */
export function approvalCovers(approval: AdvanceApproval, action: FixedAction): boolean {
  return (
    approval.tool === action.tool &&
    canonicalJson(approval.arguments) === canonicalJson(action.arguments)
  );
}

const PermissionSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal('action'),
    action: FixedAction,
    approval: Schema.NullOr(AdvanceApproval),
  }),
  Schema.Struct({ kind: Schema.Literal('tool'), tool: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('history'), destination: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('memory') }),
  Schema.Struct({ kind: Schema.Literal('own-executions') }),
]);

/**
 * What a Schedule tool's check records of a proposal, as the `value` of its
 * check: the Schedule's revision it read (null for a new Schedule), its
 * name, the whole scope the call would leave it with, the permissions that
 * scope adds, and the display names of the tools it names. The call runs
 * only against exactly this, and an Approval shows it.
 */
export const ScheduleProposal = Schema.Struct({
  revision: Schema.NullOr(Schema.String),
  name: Schema.String,
  scope: Schema.Struct({
    action: Schema.NullOr(FixedAction),
    approval: Schema.NullOr(AdvanceApproval),
    access: ScheduleAccess,
    destination: Schema.String,
  }),
  added: Schema.Array(PermissionSchema),
  titles: Schema.Record(Schema.String, Schema.String),
});
export type ScheduleProposal = typeof ScheduleProposal.Type;
