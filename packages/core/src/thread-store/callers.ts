import { Effect, Option, Schema } from 'effect';
import type { SqlClient } from 'effect/sql';
import type { SqlError } from 'effect/sql/SqlError';
import type { CallerRecord, DirectCallRecord } from '../callers/decide.ts';
import { DirectCallOutcome, PolicyOutcome, PolicyRuleRef, ToolClass } from './events.ts';
import type { StoredEvent } from './events.ts';

// The Callers projection (docs/thread-store.md, "Callers"): each Caller with
// the hash of its current key, and each of its direct calls. Rebuilt from the
// log like every projection.

type Failure = SqlError | Schema.SchemaError;

const Tools = Schema.fromJsonString(Schema.Array(Schema.String));
const encodeTools = Schema.encodeSync(Tools);
const encodeRule = Schema.encodeSync(Schema.fromJsonString(PolicyRuleRef));

const CallerRow = Schema.Struct({
  name: Schema.String,
  status: Schema.Literals(['paired', 'revoked']),
  tools: Tools,
  revision: Schema.Number,
  pairedAt: Schema.String,
  revokedAt: Schema.NullOr(Schema.String),
  lastCalledAt: Schema.NullOr(Schema.String),
});
// Read for every request to /mcp, so the latest call and the latest Request are
// each found from the index and never by reading a Caller's whole history.
const callerColumns = `c.name, CASE WHEN c.key_hash IS NULL THEN 'revoked' ELSE 'paired' END AS status,
  c.tools, c.revision, c.paired_at AS pairedAt, c.revoked_at AS revokedAt,
  NULLIF(MAX(
    COALESCE((SELECT d.decided_at FROM direct_calls d WHERE d.caller = c.name
      ORDER BY d.sequence DESC LIMIT 1), ''),
    COALESCE((SELECT q.sent_at FROM requests q WHERE q.caller = c.name
      ORDER BY q.sequence DESC LIMIT 1), '')), '') AS lastCalledAt`;

const DirectCallRow = Schema.Struct({
  id: Schema.String,
  caller: Schema.String,
  tool: Schema.String,
  toolClass: ToolClass,
  arguments: Schema.String,
  decision: PolicyOutcome,
  rule: Schema.fromJsonString(PolicyRuleRef),
  tableId: Schema.String,
  raised: Schema.Number,
  decidedAt: Schema.String,
  endedAt: Schema.NullOr(Schema.String),
  outcome: Schema.NullOr(DirectCallOutcome),
  content: Schema.NullOr(Schema.String),
  durationMs: Schema.NullOr(Schema.Number),
});
const directCallColumns = `id, caller, tool, tool_class AS toolClass, arguments, decision, rule,
  table_id AS tableId, raised, decided_at AS decidedAt, ended_at AS endedAt, outcome, content,
  duration_ms AS durationMs`;

const toDirectCall = ({ raised, ...row }: typeof DirectCallRow.Type): DirectCallRecord => ({
  ...row,
  raisedForUnreadableRule: raised === 1,
});

const decodeCallers = Schema.decodeUnknownEffect(Schema.Array(CallerRow));
const decodeCalls = Schema.decodeUnknownEffect(Schema.Array(DirectCallRow));

export function makeCallerRecords(sql: SqlClient.SqlClient) {
  /** Every Caller by name, revoked ones included. */
  const callers: Effect.Effect<ReadonlyArray<CallerRecord>, Failure> = sql`
    SELECT ${sql.literal(callerColumns)} FROM callers c ORDER BY c.name
  `.pipe(Effect.flatMap(decodeCallers));

  const callerBy = (column: 'name' | 'key_hash', value: string) =>
    sql`SELECT ${sql.literal(callerColumns)} FROM callers c WHERE c.${sql(column)} = ${value}`.pipe(
      Effect.flatMap(decodeCallers),
      Effect.map(([found]): Option.Option<CallerRecord> => Option.fromNullishOr(found)),
    );

  const directCall = (id: string) =>
    sql`SELECT ${sql.literal(directCallColumns)} FROM direct_calls WHERE id = ${id}`.pipe(
      Effect.flatMap(decodeCalls),
      Effect.map(([found]) => Option.map(Option.fromNullishOr(found), toDirectCall)),
    );

  /** A Caller's direct calls, newest first: `limit` after `skip`. */
  const directCallsOf = (
    caller: string,
    limit: number,
    skip: number,
  ): Effect.Effect<ReadonlyArray<DirectCallRecord>, Failure> =>
    sql`
      SELECT ${sql.literal(directCallColumns)} FROM direct_calls
      WHERE caller = ${caller} ORDER BY sequence DESC LIMIT ${limit} OFFSET ${skip}
    `.pipe(
      Effect.flatMap(decodeCalls),
      Effect.map((found) => found.map(toDirectCall)),
    );

  /** Applies a Caller's event to the projection. Other events change nothing here. */
  const project = ({ event, sequence, streamVersion, recordedAt }: StoredEvent) => {
    switch (event._tag) {
      case 'CallerPaired':
        return sql`
          INSERT INTO callers (name, key_hash, tools, revision, paired_at, revoked_at)
          VALUES (${event.callerName}, ${event.keyHash}, ${encodeTools(event.tools)}, ${streamVersion}, ${recordedAt}, NULL)
          ON CONFLICT (name) DO UPDATE SET key_hash = excluded.key_hash, tools = excluded.tools,
            revision = excluded.revision, paired_at = excluded.paired_at, revoked_at = NULL
        `.pipe(Effect.asVoid);
      case 'CallerToolsChanged':
        return sql`
          UPDATE callers SET tools = ${encodeTools(event.tools)}, revision = ${streamVersion}
          WHERE name = ${event.callerName}
        `.pipe(Effect.asVoid);
      case 'CallerKeyRevoked':
        return sql`
          UPDATE callers SET key_hash = NULL, revoked_at = ${recordedAt}, revision = ${streamVersion}
          WHERE name = ${event.callerName}
        `.pipe(Effect.asVoid);
      case 'DirectCallDecided':
        return sql`
          INSERT INTO direct_calls (id, caller, tool, tool_class, arguments, decision, rule, table_id, raised, decided_at, sequence)
          VALUES (${event.callId}, ${event.callerName}, ${event.tool}, ${event.toolClass}, ${event.arguments},
            ${event.outcome}, ${encodeRule(event.rule)}, ${event.tableId},
            ${Number(event.raisedForUnreadableRule)}, ${recordedAt}, ${sequence})
        `.pipe(Effect.asVoid);
      case 'DirectCallEnded':
        return sql`
          UPDATE direct_calls SET ended_at = ${recordedAt}, outcome = ${event.outcome},
            content = ${event.content}, duration_ms = ${event.durationMs}
          WHERE id = ${event.callId}
        `.pipe(Effect.asVoid);
      default:
        return Effect.void;
    }
  };

  const clear = Effect.all([sql`DELETE FROM callers`, sql`DELETE FROM direct_calls`]).pipe(
    Effect.asVoid,
  );

  return { callers, callerBy, directCall, directCallsOf, project, clear };
}
