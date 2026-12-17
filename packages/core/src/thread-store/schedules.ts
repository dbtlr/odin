import { Effect, Option, Schema } from 'effect';
import type { SqlClient } from 'effect/sql';
import type { SqlError } from 'effect/sql/SqlError';
import type { ExecutionRecord, ScheduleRecord } from '../schedules/decide.ts';
import {
  AdvanceApproval,
  ExecutionOutcome,
  ExecutionScope,
  ScheduleDefinition,
  ScheduleReport,
} from '../schedules/model.ts';
import type { StoredEvent } from './events.ts';

// The Schedules projection (docs/thread-store.md, "Schedules"): each
// Schedule with its cursor and approval, and each execution of its private
// execution history. Rebuilt from the log like every projection.

type Failure = SqlError | Schema.SchemaError;

// Configured Agent ids must be nonempty. Keep execution ownership on the
// execution record so even an Agent named like a Schedule stays separate.
const privateHistoryOwner = '';

/** Whether a Thread belongs to a Schedule's private execution history. */
export function isPrivateHistory(agentName: string): boolean {
  return agentName === privateHistoryOwner;
}

const encodeDefinition = Schema.encodeSync(Schema.fromJsonString(ScheduleDefinition));
const encodeApproval = Schema.encodeSync(Schema.fromJsonString(AdvanceApproval));
const encodeScope = Schema.encodeSync(Schema.fromJsonString(ExecutionScope));
const encodeReport = Schema.encodeSync(Schema.fromJsonString(ScheduleReport));

const ScheduleRow = Schema.Struct({
  id: Schema.String,
  agentName: Schema.String,
  definition: Schema.fromJsonString(ScheduleDefinition),
  status: Schema.Literals(['active', 'paused', 'deleted']),
  cursor: Schema.String,
  approval: Schema.NullOr(Schema.fromJsonString(AdvanceApproval)),
  revision: Schema.String,
  createdAt: Schema.String,
  activeExecutions: Schema.Number,
});

const scheduleColumns = `s.id, s.agent_name AS agentName, s.definition, s.status, s.cursor,
  s.approval, s.revision, s.created_at AS createdAt,
  (SELECT COUNT(*) FROM schedule_executions x WHERE x.schedule_id = s.id AND x.ended_at IS NULL) AS activeExecutions`;

const ExecutionRow = Schema.Struct({
  id: Schema.String,
  scheduleId: Schema.String,
  dueAt: Schema.String,
  startedAt: Schema.String,
  catchUp: Schema.Number,
  destination: Schema.String,
  snapshot: Schema.NullOr(Schema.Number),
  scope: Schema.fromJsonString(ExecutionScope),
  endedAt: Schema.NullOr(Schema.String),
  outcome: Schema.NullOr(ExecutionOutcome),
  report: Schema.NullOr(Schema.fromJsonString(ScheduleReport)),
  deliveredAt: Schema.NullOr(Schema.String),
});

const executionColumns = `id, schedule_id AS scheduleId, due_at AS dueAt, started_at AS startedAt,
  catch_up AS catchUp, destination, snapshot, scope, ended_at AS endedAt, outcome, report,
  delivered_at AS deliveredAt`;

function toExecution(row: typeof ExecutionRow.Type): ExecutionRecord {
  return { ...row, catchUp: row.catchUp === 1 };
}

const decode =
  <S extends Schema.Top>(row: S) =>
  (found: ReadonlyArray<unknown>) =>
    Schema.decodeUnknownEffect(Schema.Array(row))(found);

export function makeScheduleRecords(sql: SqlClient.SqlClient) {
  /** A Schedule by its id, a deleted one included. */
  const schedule = (id: string): Effect.Effect<Option.Option<ScheduleRecord>, Failure> =>
    sql`SELECT ${sql.literal(scheduleColumns)} FROM schedules s WHERE s.id = ${id}`.pipe(
      Effect.flatMap(decode(ScheduleRow)),
      Effect.map((found) => Option.fromNullishOr(found[0])),
    );

  /** An Agent's Schedules that are not deleted, oldest first. */
  const schedulesOf = (agentName: string): Effect.Effect<ReadonlyArray<ScheduleRecord>, Failure> =>
    sql`
      SELECT ${sql.literal(scheduleColumns)} FROM schedules s
      WHERE s.agent_name = ${agentName} AND s.status <> 'deleted' ORDER BY s.sequence
    `.pipe(Effect.flatMap(decode(ScheduleRow)));

  const execution = (id: string): Effect.Effect<Option.Option<ExecutionRecord>, Failure> =>
    sql`SELECT ${sql.literal(executionColumns)} FROM schedule_executions WHERE id = ${id}`.pipe(
      Effect.flatMap(decode(ExecutionRow)),
      Effect.map((found) => Option.map(Option.fromNullishOr(found[0]), toExecution)),
    );

  /** A Schedule's executions, newest first, `limit` of them after `skip`. */
  const executionsOf = (
    scheduleId: string,
    limit: number,
    skip: number,
  ): Effect.Effect<ReadonlyArray<ExecutionRecord>, Failure> =>
    sql`
      SELECT ${sql.literal(executionColumns)} FROM schedule_executions
      WHERE schedule_id = ${scheduleId} ORDER BY sequence DESC LIMIT ${limit} OFFSET ${skip}
    `.pipe(
      Effect.flatMap(decode(ExecutionRow)),
      Effect.map((found) => found.map(toExecution)),
    );

  /** Executions that have not ended, on any Schedule: running or waiting for the owner. */
  const activeExecutions: Effect.Effect<ReadonlyArray<ExecutionRecord>, Failure> = sql`
    SELECT ${sql.literal(executionColumns)} FROM schedule_executions
    WHERE ended_at IS NULL ORDER BY sequence
  `.pipe(
    Effect.flatMap(decode(ExecutionRow)),
    Effect.map((found) => found.map(toExecution)),
  );

  /** Ended executions whose report has not been delivered, oldest first. */
  const pendingReports: Effect.Effect<ReadonlyArray<ExecutionRecord>, Failure> = sql`
    SELECT ${sql.literal(executionColumns)} FROM schedule_executions
    WHERE ended_at IS NOT NULL AND report IS NOT NULL AND delivered_at IS NULL ORDER BY sequence
  `.pipe(
    Effect.flatMap(decode(ExecutionRow)),
    Effect.map((found) => found.map(toExecution)),
  );

  /** The firings a Schedule skipped, newest first. */
  const skippedOf = (scheduleId: string, limit: number) =>
    sql`
      SELECT due_at AS dueAt, recorded_at AS skippedAt FROM schedule_skips
      WHERE schedule_id = ${scheduleId} ORDER BY sequence DESC, due_at DESC LIMIT ${limit}
    `.pipe(
      Effect.flatMap(decode(Schema.Struct({ dueAt: Schema.String, skippedAt: Schema.String }))),
    );

  const later = (column: 'cursor', value: string) =>
    sql`CASE WHEN ${sql.literal(column)} < ${value} THEN ${value} ELSE ${sql.literal(column)} END`;

  /** Applies a Schedule event to the projection. Other events change nothing here. */
  const project = ({ event, eventId, sequence, recordedAt }: StoredEvent) => {
    switch (event._tag) {
      case 'ScheduleCreated':
        return sql`
          INSERT INTO schedules (id, agent_name, definition, status, cursor, approval, revision, created_at, sequence)
          VALUES (${event.scheduleId}, ${event.agentName}, ${encodeDefinition(event.definition)},
            ${event.active ? 'active' : 'paused'}, ${event.from}, NULL, ${eventId}, ${recordedAt}, ${sequence})
        `.pipe(Effect.asVoid);
      case 'ScheduleEdited':
        return sql`
          UPDATE schedules SET definition = ${encodeDefinition(event.definition)},
            cursor = COALESCE(${event.from}, cursor), revision = ${eventId}
          WHERE id = ${event.scheduleId}
        `.pipe(Effect.asVoid);
      case 'SchedulePaused':
        return sql`UPDATE schedules SET status = 'paused', revision = ${eventId} WHERE id = ${event.scheduleId}`.pipe(
          Effect.asVoid,
        );
      case 'ScheduleResumed':
        return sql`
          UPDATE schedules SET status = 'active', cursor = ${event.from}, revision = ${eventId}
          WHERE id = ${event.scheduleId}
        `.pipe(Effect.asVoid);
      case 'ScheduleDeleted':
        return sql`UPDATE schedules SET status = 'deleted', revision = ${eventId} WHERE id = ${event.scheduleId}`.pipe(
          Effect.asVoid,
        );
      case 'AdvanceApprovalGranted':
        return sql`
          UPDATE schedules SET approval = ${encodeApproval(event.approval)}, revision = ${eventId}
          WHERE id = ${event.scheduleId}
        `.pipe(Effect.asVoid);
      case 'AdvanceApprovalRevoked':
        return sql`UPDATE schedules SET approval = NULL, revision = ${eventId} WHERE id = ${event.scheduleId}`.pipe(
          Effect.asVoid,
        );
      case 'FiringsSkipped':
        return Effect.gen(function* () {
          for (const dueAt of event.dueAts) {
            yield* sql`
              INSERT INTO schedule_skips (schedule_id, due_at, sequence, recorded_at)
              VALUES (${event.scheduleId}, ${dueAt}, ${sequence}, ${recordedAt})
            `;
          }
          const last = event.dueAts.toSorted().at(-1);
          if (last !== undefined) {
            yield* sql`UPDATE schedules SET cursor = ${later('cursor', last)} WHERE id = ${event.scheduleId}`;
          }
        });
      case 'ExecutionStarted':
        // The execution's private history is a Thread owned by its Schedule.
        return Effect.all([
          sql`
            INSERT INTO schedule_executions (id, schedule_id, due_at, started_at, catch_up, destination, snapshot, scope, sequence)
            VALUES (${event.executionId}, ${event.scheduleId}, ${event.dueAt}, ${recordedAt},
              ${Number(event.catchUp)}, ${event.destination}, ${event.snapshot}, ${encodeScope(event.scope)}, ${sequence})
          `,
          sql`UPDATE schedules SET cursor = ${later('cursor', event.dueAt)} WHERE id = ${event.scheduleId}`,
          sql`INSERT INTO threads (id, agent_name) VALUES (${event.executionId}, ${privateHistoryOwner})`,
          sql`INSERT INTO context_pointers (thread_id, sequence) VALUES (${event.executionId}, ${sequence})`,
        ]).pipe(Effect.asVoid);
      case 'ExecutionEnded':
        return sql`
          UPDATE schedule_executions SET ended_at = ${recordedAt}, outcome = ${event.outcome},
            report = ${event.report === null ? null : encodeReport(event.report)}
          WHERE id = ${event.executionId}
        `.pipe(Effect.asVoid);
      case 'ReportDelivered':
        return sql`
          UPDATE schedule_executions SET delivered_at = ${recordedAt}, delivered_sequence = ${sequence}
          WHERE id = ${event.executionId}
        `.pipe(Effect.asVoid);
      default:
        return Effect.void;
    }
  };

  const clear = Effect.all([
    sql`DELETE FROM schedules`,
    sql`DELETE FROM schedule_executions`,
    sql`DELETE FROM schedule_skips`,
  ]).pipe(Effect.asVoid);

  return {
    schedule,
    schedulesOf,
    execution,
    executionsOf,
    activeExecutions,
    pendingReports,
    skippedOf,
    project,
    clear,
  };
}
