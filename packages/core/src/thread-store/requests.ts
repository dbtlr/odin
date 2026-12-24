import { Effect, Option, Schema } from 'effect';
import type { SqlClient } from 'effect/sql';
import type { SqlError } from 'effect/sql/SqlError';
import type { RequestCommand, RequestRecord, RequestState } from '../requests/decide.ts';
import { emptyRequestState } from '../requests/decide.ts';
import type { StoredEvent } from './events.ts';

// The Requests projection (docs/thread-store.md, "Requests"): each Request
// with its Caller, its Thread and its latest Input. Rebuilt from the log like
// every projection.

type Failure = SqlError | Schema.SchemaError;

const RunStatusColumn = Schema.Literals(['running', 'waiting', 'completed', 'stopped', 'failed']);

const RequestRow = Schema.Struct({
  id: Schema.String,
  caller: Schema.String,
  threadId: Schema.String,
  text: Schema.String,
  runId: Schema.String,
  status: RunStatusColumn,
  reply: Schema.NullOr(Schema.String),
});
const LatestRow = Schema.Struct({
  requestId: Schema.String,
  caller: Schema.String,
  text: Schema.String,
  status: RunStatusColumn,
});
const decodeRequests = Schema.decodeUnknownEffect(Schema.Array(RequestRow));
const decodeLatest = Schema.decodeUnknownEffect(Schema.Array(LatestRow));
const decodeIds = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.String })));

export function makeRequestRecords(sql: SqlClient.SqlClient) {
  // The reply is the last one with text that a completed Run recorded. Text
  // beside a tool call came before the answer, so it is never the reply.
  const columns = sql.literal(`q.id, q.caller, q.thread_id AS threadId,
    json_extract(i.content, '$.text') AS text, r.id AS runId, r.status,
    CASE WHEN r.status = 'completed' THEN COALESCE((
      SELECT m.text FROM messages m JOIN events e ON e.sequence = m.sequence
      WHERE m.thread_id = q.thread_id AND m.role = 'assistant' AND m.text <> ''
        AND m.tool_calls = '[]'
        AND json_extract(e.payload, '$.runId') = r.id
      ORDER BY m.sequence DESC LIMIT 1), '') END AS reply`);
  const joined = sql.literal(
    'requests q JOIN inputs i ON i.id = q.input_id JOIN runs r ON r.id = i.run_id',
  );

  /** One Request of `caller`. Another Caller's reads as absent. */
  const request = (caller: string, id: string) =>
    sql`SELECT ${columns} FROM ${joined} WHERE q.id = ${id} AND q.caller = ${caller}`.pipe(
      Effect.flatMap(decodeRequests),
      Effect.map(([found]): Option.Option<RequestRecord> => Option.fromNullishOr(found)),
    );

  /** A Caller's `limit` newest Requests, newest first. */
  const requestsOf = (
    caller: string,
    limit: number,
  ): Effect.Effect<ReadonlyArray<RequestRecord>, Failure> =>
    sql`
      SELECT ${columns} FROM ${joined}
      WHERE q.caller = ${caller} ORDER BY q.sequence DESC LIMIT ${limit}
    `.pipe(Effect.flatMap(decodeRequests));

  /** What the records of Requests say about `command`: the rest of its state is the store's. */
  const stateOf = (command: RequestCommand, caller: string | undefined) =>
    Effect.gen(function* () {
      if (command._tag === 'RunRequestAgain') {
        const [latest] = yield* sql`
          SELECT q.id AS requestId, q.caller, json_extract(i.content, '$.text') AS text, r.status
          FROM ${joined}
          WHERE i.id = ${command.inputId} AND i.thread_id = ${command.threadId}
            AND i.rowid = (SELECT MAX(rowid) FROM inputs WHERE thread_id = ${command.threadId})
        `.pipe(Effect.flatMap(decodeLatest));
        return { ...emptyRequestState, latest: latest ?? null };
      }
      if (caller === undefined) {
        return emptyRequestState;
      }
      const unfinished = yield* sql`
        SELECT q.id FROM ${joined}
        WHERE q.caller = ${caller} AND r.status IN ('running', 'waiting') ORDER BY q.sequence
      `.pipe(Effect.flatMap(decodeIds));
      const continued =
        command.continues === undefined
          ? Option.none<RequestRecord>()
          : yield* request(caller, command.continues);
      return {
        ...emptyRequestState,
        unfinished: unfinished.map(({ id }) => id),
        continued: Option.getOrNull(continued)?.threadId ?? null,
      };
    }) satisfies Effect.Effect<RequestState, Failure>;

  /** Applies a Request's Input to the projection. Other events change nothing here. */
  const project = ({ event, sequence, recordedAt }: StoredEvent) =>
    event._tag === 'InputReceived' &&
    event.input.kind === 'request' &&
    event.principal.kind === 'caller'
      ? sql`
          INSERT INTO requests (id, caller, thread_id, input_id, sequence, sent_at)
          VALUES (${event.input.requestId}, ${event.principal.name}, ${event.threadId},
            ${event.inputId}, ${sequence}, ${recordedAt})
          ON CONFLICT (id) DO UPDATE SET input_id = excluded.input_id
        `.pipe(Effect.asVoid)
      : Effect.void;

  const clear = sql`DELETE FROM requests`.pipe(Effect.asVoid);

  return { request, requestsOf, stateOf, project, clear };
}
