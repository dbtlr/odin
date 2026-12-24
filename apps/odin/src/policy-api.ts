import { Schema } from 'effect';

// The Policy as `/api/policy` reads and saves it, and the Judge's latest
// verdicts as `/api/policy/verdicts` reads them (docs/thread-store.md,
// "Editing the Policy"). The chat page and the server share these shapes.

export const ToolClass = Schema.Literals(['read', 'reversible-scoped', 'consequential']);
export type ToolClass = typeof ToolClass.Type;

export const PolicyOutcome = Schema.Literals(['allow', 'review', 'ask', 'deny']);
export type PolicyOutcome = typeof PolicyOutcome.Type;

/** Who a rule matches, as the configuration file writes it. Left out, a rule matches anyone. */
export const RulePrincipal = Schema.Union([
  Schema.Literals(['owner', 'caller', 'schedule', 'trigger']),
  Schema.Struct({ caller: Schema.String }),
  Schema.Struct({ schedule: Schema.String }),
  Schema.Struct({ trigger: Schema.String }),
]);
export type RulePrincipal = typeof RulePrincipal.Type;

/** One rule in the configuration file's format (docs/configuration.md, "The table"). */
export const PolicyRule = Schema.Struct({
  principal: Schema.optionalKey(RulePrincipal),
  tool: Schema.optionalKey(Schema.String),
  toolClass: Schema.optionalKey(ToolClass),
  workspace: Schema.optionalKey(Schema.String),
  outcome: PolicyOutcome,
});
export type PolicyRule = typeof PolicyRule.Type;

/** A rule of the table in force, with its place in the list counted from 1. */
export const ReadableEntry = Schema.Struct({ rule: Schema.Number, ...PolicyRule.fields });
export type ReadableEntry = typeof ReadableEntry.Type;

/** A rule the server cannot read: what is wrong and the rule as written. A `rule` of null names the whole section. */
export const UnreadableEntry = Schema.Struct({
  rule: Schema.NullOr(Schema.Number),
  problem: Schema.String,
  written: Schema.String,
});
export type UnreadableEntry = typeof UnreadableEntry.Type;

export const PolicyEntry = Schema.Union([ReadableEntry, UnreadableEntry]);
export type PolicyEntry = typeof PolicyEntry.Type;

/** A tool a rule can name: Odin's own, or one of a Connection's, with its Tool class. */
export const PolicyTool = Schema.Struct({
  name: Schema.String,
  toolClass: ToolClass,
  connection: Schema.optionalKey(Schema.String),
});
export type PolicyTool = typeof PolicyTool.Type;

/** What `GET /api/policy` answers, and `POST /api/policy` after a save. */
export const PolicyView = Schema.Struct({
  revision: Schema.String,
  source: Schema.Literals(['file', 'owner', 'server']),
  recordedAt: Schema.String,
  rules: Schema.Array(PolicyEntry),
  defaults: Schema.Array(
    Schema.Struct({
      row: Schema.String,
      principal: Schema.optionalKey(RulePrincipal),
      tool: Schema.optionalKey(Schema.String),
      toolClass: Schema.optionalKey(ToolClass),
      outcome: PolicyOutcome,
    }),
  ),
  tools: Schema.Array(PolicyTool),
  schedules: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  /** The names of the paired Callers, revoked ones included. */
  callers: Schema.Array(Schema.String),
});
export type PolicyView = typeof PolicyView.Type;

/** What `POST /api/policy` takes: the revision the page loaded and the whole list of rules. */
export const PolicySave = Schema.Struct({
  revision: Schema.String,
  rules: Schema.Array(Schema.Json),
});

/** Whose call a Judge read, as a Policy rule names it. */
const JudgedPrincipal = Schema.Union([
  Schema.Literal('owner'),
  Schema.Struct({ schedule: Schema.String }),
  Schema.Struct({ caller: Schema.String }),
]);

/**
 * One Judge verdict. A verdict in the owner's chat or a Caller's Request names
 * its Thread and the Thread's title; one in a Schedule's private execution history names the
 * Schedule, its name, the execution and when that execution was due.
 */
export const Verdict = Schema.Union([
  Schema.Struct({
    at: Schema.String,
    tool: Schema.String,
    toolClass: ToolClass,
    verdict: Schema.Literals(['run', 'ask']),
    reason: Schema.String,
    failure: Schema.NullOr(Schema.String),
    principal: JudgedPrincipal,
    threadId: Schema.String,
    threadTitle: Schema.String,
  }),
  Schema.Struct({
    at: Schema.String,
    tool: Schema.String,
    toolClass: ToolClass,
    verdict: Schema.Literals(['run', 'ask']),
    reason: Schema.String,
    failure: Schema.NullOr(Schema.String),
    principal: JudgedPrincipal,
    scheduleId: Schema.String,
    executionId: Schema.String,
    scheduleName: Schema.String,
    dueAt: Schema.String,
  }),
]);
export type Verdict = typeof Verdict.Type;

export const VerdictsView = Schema.Struct({ verdicts: Schema.Array(Verdict) });
export type VerdictsView = typeof VerdictsView.Type;
