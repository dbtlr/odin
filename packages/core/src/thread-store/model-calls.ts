import { Data, Effect, Option, Schema } from 'effect';
import type { SqlClient } from 'effect/sql';
import type { SqlError } from 'effect/sql/SqlError';
import { contextOfRequest, requestOfContext, storedPart } from './context.ts';
import type { ContextPart, HeldContent, Segment } from './context.ts';
import { RequestedToolCall } from './events.ts';

// Model call and Context records (ADR-0009). They sit beside the event log in
// the same database file and are not projections: a rebuild neither clears
// nor reads them, and the store never deletes a row. A provider key's value
// and the request's headers are never recorded.

/**
 * Why a Model call was made: a reply of the Agent, or a Judge's verdict on a
 * reviewed tool call. A Compaction adds a purpose later.
 */
export const ModelCallPurpose = Schema.Literals(['reply', 'judge']);
export type ModelCallPurpose = typeof ModelCallPurpose.Type;

/** A Model call as it begins, before its request goes out. */
export interface ModelCallStart {
  readonly id: string;
  readonly runId: string;
  readonly threadId: string;
  /**
   * The step of the Run this call records when it finishes. A Judge's call
   * records no step: it names the step of the reply that made the call it
   * reviews.
   */
  readonly step: number;
  readonly purpose: ModelCallPurpose;
  /** The provider's configured name, never its key. */
  readonly provider: string;
  readonly model: string;
  readonly startedAt: string;
}

/** One whole message of a response, as the model sent it, with the tool calls the model made. */
export interface ResponseMessage {
  readonly messageId: string;
  readonly text: string;
  readonly toolCalls?: ReadonlyArray<RequestedToolCall>;
}

/** How a Model call ended: the model finished, it failed or broke off, or the owner stopped it. */
export type ModelCallOutcome = 'finished' | 'failed' | 'stopped';

export interface ModelCallEnd {
  readonly id: string;
  readonly endedAt: string;
  readonly outcome: ModelCallOutcome;
  /** Milliseconds from the call's start to its first chunk, or null when none came. */
  readonly firstChunkMs: number | null;
  /** Token usage as the model reported it. */
  readonly usage: unknown;
  readonly finishReason: string | null;
  readonly error: string | null;
  readonly response: ReadonlyArray<ResponseMessage>;
}

/** A Model call as the store holds it. A call that a restart cut off has no end. */
export interface ModelCallRecord extends ModelCallStart {
  /** The request's fields other than its Context, or null until the request went out. */
  readonly parameters: Schema.Json;
  readonly endedAt: string | null;
  readonly outcome: ModelCallOutcome | null;
  readonly firstChunkMs: number | null;
  readonly usage: unknown;
  readonly finishReason: string | null;
  readonly error: string | null;
  readonly response: ReadonlyArray<ResponseMessage> | null;
  /** The ids of the history events the call produced. */
  readonly events: ReadonlyArray<string>;
}

const Json = Schema.fromJsonString(Schema.Unknown);
const NullableJson = Schema.NullOr(Json);
const ResponseMessages = Schema.Array(
  Schema.Struct({
    messageId: Schema.String,
    text: Schema.String,
    toolCalls: Schema.optionalKey(Schema.Array(RequestedToolCall)),
  }),
);
const encodeJson = Schema.encodeSync(Json);
const encodeResponse = Schema.encodeSync(Schema.fromJsonString(ResponseMessages));
const encodeIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

const ModelCallRow = Schema.Struct({
  id: Schema.String,
  runId: Schema.String,
  threadId: Schema.String,
  step: Schema.Number,
  purpose: ModelCallPurpose,
  provider: Schema.String,
  model: Schema.String,
  parameters: Schema.NullOr(Schema.fromJsonString(Schema.Json)),
  startedAt: Schema.String,
  endedAt: Schema.NullOr(Schema.String),
  outcome: Schema.NullOr(Schema.Literals(['finished', 'failed', 'stopped'])),
  firstChunkMs: Schema.NullOr(Schema.Number),
  usage: NullableJson,
  finishReason: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  response: Schema.NullOr(Schema.fromJsonString(ResponseMessages)),
  events: Schema.fromJsonString(Schema.Array(Schema.String)),
});
const ContextRow = Schema.Struct({ envelope: Schema.NullOr(Schema.String) });
const EntryRow = Schema.Struct({
  kind: Schema.Literals(['instructions', 'message', 'tool', 'request']),
  body: Schema.String,
});
const SegmentsJson = Schema.fromJsonString(
  Schema.Array(
    Schema.Union([
      Schema.String,
      Schema.Struct({ content: Schema.String, as: Schema.Literals(['base64', 'json-text']) }),
    ]),
  ),
);
const decodeSegments = Schema.decodeUnknownEffect(SegmentsJson);
const ContentRow = Schema.Struct({
  id: Schema.String,
  contentType: Schema.String,
  bytes: Schema.Uint8Array,
});

/** A Context that names Attachment content the store does not hold. */
class MissingContent extends Data.TaggedError('MissingContent')<{ readonly message: string }> {}

/** A Model call asked for on a Run that is not running: one that waits or has ended. */
class RunNotRunning extends Data.TaggedError('RunNotRunning')<{ readonly message: string }> {}

type Failure = SqlError | Schema.SchemaError | MissingContent | RunNotRunning;

const decodeRows =
  <S extends Schema.Constraint>(row: S) =>
  (query: Effect.Effect<ReadonlyArray<unknown>, SqlError>) =>
    Effect.flatMap(query, Schema.decodeUnknownEffect(Schema.Array(row)));

/** The Model call and Context records on the store's SQL client. */
export function makeModelCallRecords(sql: SqlClient.SqlClient) {
  /**
   * Records the start of a Model call, for a Run that is running only. The
   * check and the record are one statement, so a Run that a Stop ended a
   * moment ago, such as one stopped between an answer and its continuation,
   * sends nothing to a model: the request goes out only after this record.
   */
  const start = (call: ModelCallStart): Effect.Effect<void, Failure> =>
    Effect.flatMap(
      sql`
        INSERT INTO model_calls (id, run_id, thread_id, step, purpose, provider, model, started_at)
        SELECT ${call.id}, ${call.runId}, ${call.threadId}, ${call.step}, ${call.purpose}, ${call.provider}, ${call.model}, ${call.startedAt}
        WHERE EXISTS (SELECT 1 FROM runs WHERE id = ${call.runId} AND status = 'running')
        RETURNING id
      `,
      (recorded) =>
        recorded.length === 0
          ? Effect.fail(
              new RunNotRunning({
                message: `Run ${call.runId} is not running, so it makes no Model call.`,
              }),
            )
          : Effect.void,
    );

  /** Records a request body as the call's Context, naming `held` Attachment bytes by content id. */
  const recordContext = (
    modelCallId: string,
    body: string,
    held: ReadonlyArray<HeldContent>,
  ): Effect.Effect<void, Failure> =>
    Effect.gen(function* () {
      const context = contextOfRequest(body, held);
      yield* sql`UPDATE model_calls SET parameters = ${context.parameters} WHERE id = ${modelCallId}`;
      yield* sql`INSERT INTO contexts (model_call_id, envelope) VALUES (${modelCallId}, ${context.envelope})`;
      yield* Effect.forEach(
        context.parts,
        (part: ContextPart, position) => {
          const { hash, body: stored } = storedPart(part);
          return Effect.all([
            sql`INSERT OR IGNORE INTO context_parts (hash, body) VALUES (${hash}, ${stored})`,
            sql`
              INSERT INTO context_entries (model_call_id, position, kind, part)
              VALUES (${modelCallId}, ${position}, ${part.kind}, ${hash})
            `,
          ]);
        },
        { discard: true },
      );
    });

  const end = (call: ModelCallEnd, events: ReadonlyArray<string>): Effect.Effect<void, SqlError> =>
    sql`
      UPDATE model_calls SET
        ended_at = ${call.endedAt},
        outcome = ${call.outcome},
        first_chunk_ms = ${call.firstChunkMs},
        usage = ${call.usage === undefined || call.usage === null ? null : encodeJson(call.usage)},
        finish_reason = ${call.finishReason},
        error = ${call.error},
        response = ${encodeResponse(call.response)},
        events = ${encodeIds(events)}
      WHERE id = ${call.id}
    `.pipe(Effect.asVoid);

  const ofRun = (runId: string): Effect.Effect<ReadonlyArray<ModelCallRecord>, Failure> =>
    decodeRows(ModelCallRow)(sql`
      SELECT id, run_id AS runId, thread_id AS threadId, step, purpose, provider, model,
        parameters, started_at AS startedAt, ended_at AS endedAt, outcome,
        first_chunk_ms AS firstChunkMs, usage, finish_reason AS finishReason, error, response, events
      FROM model_calls WHERE run_id = ${runId} ORDER BY started_at, rowid
    `);

  /** The exact request body a Model call's Context records, when it has one. */
  const request = (modelCallId: string): Effect.Effect<Option.Option<string>, Failure> =>
    Effect.gen(function* () {
      const [found] = yield* decodeRows(ContextRow)(
        sql`SELECT envelope FROM contexts WHERE model_call_id = ${modelCallId}`,
      );
      if (found === undefined) {
        return Option.none();
      }
      const entries = yield* decodeRows(EntryRow)(sql`
        SELECT e.kind, p.body FROM context_entries e JOIN context_parts p ON p.hash = e.part
        WHERE e.model_call_id = ${modelCallId} ORDER BY e.position
      `);
      const parts = yield* Effect.forEach(entries, ({ kind, body }) =>
        Effect.map(decodeSegments(body), (segments: ReadonlyArray<Segment>) => ({
          kind,
          segments,
        })),
      );
      const named = [
        ...new Set(
          parts.flatMap(({ segments }) =>
            segments.flatMap((segment) => (typeof segment === 'string' ? [] : [segment.content])),
          ),
        ),
      ];
      const content = yield* Effect.forEach(named, (id) =>
        decodeRows(ContentRow)(
          sql`SELECT id, content_type AS contentType, bytes FROM attachment_content WHERE id = ${id}`,
        ),
      );
      const byId = new Map(content.flat().map((held) => [held.id, held]));
      const reproduced = requestOfContext({ envelope: found.envelope, parts }, byId);
      if (reproduced === undefined) {
        return yield* new MissingContent({
          message: `The Context of Model call ${modelCallId} names content the store lacks.`,
        });
      }
      return Option.some(reproduced);
    });

  return { start, recordContext, end, ofRun, request };
}
