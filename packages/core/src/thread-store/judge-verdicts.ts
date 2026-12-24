import { Effect, Schema } from 'effect';
import type { SqlClient } from 'effect/sql';
import type { SqlError } from 'effect/sql/SqlError';
import { JudgeFailure, JudgeVerdict, Principal, ToolClass } from './events.ts';

// The Judge's latest verdicts, which the Policy page lists (docs/thread-store.md,
// "Editing the Policy"), read from the tool calls' projection.

/** The Principal as a Policy rule names it: the owner, one Schedule, or one Caller. */
export type RulePrincipal = 'owner' | { readonly schedule: string } | { readonly caller: string };

/** `principal` as a Policy rule names it. */
function rulePrincipalOf(principal: Principal): RulePrincipal {
  switch (principal.kind) {
    case 'owner':
      return 'owner';
    case 'schedule':
      return { schedule: principal.scheduleId };
    case 'caller':
      return { caller: principal.name };
    default: {
      const _exhaustive: never = principal;
      return _exhaustive;
    }
  }
}

/**
 * One Judge verdict: when it was recorded, the call it judged, why Odin
 * could not read the Judge when it could not, the Principal, and where the
 * call was made: a Thread, or a Schedule's private execution
 * history.
 */
export type JudgeVerdictEntry = {
  /** When the verdict was recorded, as an ISO time. */
  readonly at: string;
  readonly tool: string;
  readonly toolClass: ToolClass;
  readonly verdict: JudgeVerdict;
  readonly reason: string;
  readonly failure: JudgeFailure | null;
  readonly principal: RulePrincipal;
} & ({ readonly threadId: string } | { readonly scheduleId: string; readonly executionId: string });

const VerdictRow = Schema.Struct({
  at: Schema.String,
  tool: Schema.String,
  toolClass: ToolClass,
  verdict: JudgeVerdict,
  reason: Schema.String,
  failure: Schema.NullOr(JudgeFailure),
  principal: Schema.fromJsonString(Principal),
  threadId: Schema.String,
  scheduleId: Schema.NullOr(Schema.String),
});

function entryOf(row: typeof VerdictRow.Type): JudgeVerdictEntry {
  const { principal, threadId, scheduleId, ...verdict } = row;
  const named = rulePrincipalOf(principal);
  // A Schedule's execution is a Thread of its own, named by the execution's id.
  return scheduleId === null
    ? { ...verdict, principal: named, threadId }
    : { ...verdict, principal: named, scheduleId, executionId: threadId };
}

/** Reads the Judge's verdicts on the SqlClient `sql`. */
export function makeJudgeVerdicts(sql: SqlClient.SqlClient) {
  /**
   * The `limit` latest verdicts on the calls of Agent `agentName`, newest
   * first: in its own Threads and in its Schedules' executions.
   */
  const latest = (
    agentName: string,
    limit: number,
  ): Effect.Effect<ReadonlyArray<JudgeVerdictEntry>, SqlError | Schema.SchemaError> =>
    Effect.map(
      Effect.flatMap(
        sql`
          SELECT c.judge_recorded_at AS at, c.name AS tool, c.tool_class AS toolClass,
            c.judge_verdict AS verdict, c.judge_reason AS reason, c.judge_failure AS failure,
            c.principal, c.thread_id AS threadId, x.schedule_id AS scheduleId
          FROM tool_calls c
          JOIN threads t ON t.id = c.thread_id
          LEFT JOIN schedule_executions x ON x.id = c.thread_id
          LEFT JOIN schedules s ON s.id = x.schedule_id
          WHERE c.judge_verdict IS NOT NULL
            AND COALESCE(s.agent_name, t.agent_name) = ${agentName}
          ORDER BY c.judge_sequence DESC
          LIMIT ${limit}
        `,
        Schema.decodeUnknownEffect(Schema.Array(VerdictRow)),
      ),
      (rows) => rows.map(entryOf),
    );
  return { latest };
}
