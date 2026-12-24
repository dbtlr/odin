import { Effect, Option, Schema } from 'effect';
import type { SqlClient } from 'effect/sql';
import type { SqlError } from 'effect/sql/SqlError';
import { RequestedToolCall, ToolCallOutcome } from './events.ts';

// Reads of a Thread's whole history and of the Agent's list of Threads, for
// the Agent's own history tools. Every read is of one Agent's Threads: a
// Thread of another Agent is as absent as one that does not exist.

type Failure = SqlError | Schema.SchemaError;

/** The name `Unfiled` stands for in a Topic filter: a Thread with no Topic. */
export const unfiledTopic = 'Unfiled';

/**
 * A given title takes precedence. Otherwise the first Input or report
 * supplies the title, just as it does in the owner's Thread list.
 * `threadId` is a column of the query that uses it.
 */
export function titleOfThread(sql: SqlClient.SqlClient, threadId: 'h.thread_id' | 't.id') {
  return sql`COALESCE(
    (SELECT g.title FROM threads g WHERE g.id = ${sql.literal(threadId)}),
    (SELECT CASE WHEN m.role = 'report' THEN json_extract(m.report, '$.scheduleName')
                 WHEN m.text = '' THEN json_extract(m.attachments, '$[0].name') ELSE m.text END
     FROM messages m WHERE m.thread_id = ${sql.literal(threadId)} AND m.role IN ('user', 'report')
     ORDER BY m.sequence LIMIT 1),
    '')`;
}

/**
 * The title author comes from the Thread's first Input or report. A
 * given title keeps this author, so a title the Agent wrote from text that
 * came from outside Odin is still marked as outside text.
 */
export function titleAuthorOfThread(sql: SqlClient.SqlClient, threadId: 'h.thread_id' | 't.id') {
  return sql`COALESCE(
    (SELECT CASE WHEN m.role = 'report' THEN 'schedule' ELSE json_extract(e.payload, '$.principal.kind') END
     FROM messages m JOIN events e ON e.sequence = m.sequence
     WHERE m.thread_id = ${sql.literal(threadId)} AND m.role IN ('user', 'report')
     ORDER BY m.sequence LIMIT 1),
    'owner')`;
}

/**
 * How a tool call with no recorded end stands: `waiting` while its Approval
 * has no answer, `running` once it has started, and otherwise `pending`.
 */
const UnendedState = Schema.Literals(['waiting', 'pending', 'running']);

/** A tool call of a reply, by name and how it ended, or how it stands. */
export interface HistoryToolCall {
  readonly name: string;
  readonly outcome: ToolCallOutcome | typeof UnendedState.Type;
}

/** One message of a Thread: an Input or a reply, with the tool calls a reply made. */
export interface HistoryEntry {
  readonly at: string;
  /** `agent` for a reply, else the kind of Principal of the Input. */
  readonly by: string;
  readonly text: string;
  readonly toolCalls: ReadonlyArray<HistoryToolCall>;
}

/** Whether the owner chose a Thread's title and its Topic (docs/thread-store.md, "The owner's choices"). */
export interface OwnerChoices {
  readonly ownerTitled: boolean;
  readonly ownerFiled: boolean;
}

/** A page of a Thread's history, from the start of the Thread. */
export interface ThreadHistory extends OwnerChoices {
  readonly threadId: string;
  readonly title: string;
  readonly titleBy: string;
  /** How many entries the whole Thread has. */
  readonly total: number;
  readonly entries: ReadonlyArray<HistoryEntry>;
}

/** One row of the Agent's list of Threads. */
export interface ThreadListing extends OwnerChoices {
  readonly threadId: string;
  readonly title: string;
  readonly titleBy: string;
  readonly topic: string | null;
  readonly pinned: boolean;
  readonly settled: boolean;
  readonly latestActivity: string;
  /** The status of the Thread's latest Run, or null when it has had none. */
  readonly latestRun: string | null;
}

const HeaderRow = Schema.Struct({
  title: Schema.String,
  titleBy: Schema.String,
  ownerTitled: Schema.Number,
  ownerFiled: Schema.Number,
  total: Schema.Number,
});
const EntryRow = Schema.Struct({
  at: Schema.String,
  by: Schema.String,
  text: Schema.String,
  runId: Schema.NullOr(Schema.String),
  toolCalls: Schema.fromJsonString(Schema.Array(RequestedToolCall)),
});
const OutcomeRow = Schema.Struct({
  id: Schema.String,
  outcome: Schema.Union([ToolCallOutcome, UnendedState]),
});
const ListingRow = Schema.Struct({
  threadId: Schema.String,
  title: Schema.String,
  titleBy: Schema.String,
  topic: Schema.NullOr(Schema.String),
  ownerTitled: Schema.Number,
  ownerFiled: Schema.Number,
  pinned: Schema.Number,
  settled: Schema.Number,
  latestActivity: Schema.String,
  latestRun: Schema.NullOr(Schema.String),
});
const TopicRow = Schema.Struct({ id: Schema.String, name: Schema.String });

const decodeRows = <S extends Schema.Constraint>(row: S, found: ReadonlyArray<unknown>) =>
  Schema.decodeUnknownEffect(Schema.Array(row))(found);

export function makeHistoryPages(sql: SqlClient.SqlClient) {
  /** The tool calls of one reply, each by name and outcome. */
  const toolCallsOfReply = (runId: string, calls: typeof EntryRow.Type.toolCalls) =>
    Effect.gen(function* () {
      if (calls.length === 0) {
        return [];
      }
      const outcomes = new Map(
        (yield* decodeRows(
          OutcomeRow,
          yield* sql`
            SELECT c.id AS id, COALESCE(c.outcome, CASE
              WHEN c.started_step IS NOT NULL THEN 'running'
              WHEN a.state = 'waiting' THEN 'waiting'
              ELSE 'pending' END) AS outcome
            FROM tool_calls c
            LEFT JOIN approvals a ON a.run_id = c.run_id AND a.tool_call_id = c.id
            WHERE c.run_id = ${runId}
          `,
        )).map(({ id, outcome }) => [id, outcome]),
      );
      return calls.map(({ id, name }): HistoryToolCall => ({
        name,
        outcome: outcomes.get(id) ?? 'pending',
      }));
    });

  /**
   * `limit` entries of a Thread of `agentName` after skipping `skip`, in the
   * order of the log and from the Thread's start, whatever its context
   * pointer is. None when the Agent has no such Thread.
   */
  const readThread = ({
    agentName,
    threadId,
    limit,
    skip,
  }: {
    readonly agentName: string;
    readonly threadId: string;
    readonly limit: number;
    readonly skip: number;
  }): Effect.Effect<Option.Option<ThreadHistory>, Failure> =>
    Effect.gen(function* () {
      const [header] = yield* decodeRows(
        HeaderRow,
        yield* sql`
          SELECT ${titleOfThread(sql, 't.id')} AS title, ${titleAuthorOfThread(sql, 't.id')} AS titleBy,
            t.title_by_owner AS ownerTitled,
            COALESCE((SELECT f.topic_by_owner FROM thread_filing f WHERE f.thread_id = t.id), 0) AS ownerFiled,
            (SELECT COUNT(*) FROM messages WHERE thread_id = t.id AND role IN ('user', 'assistant', 'report')) AS total
          FROM threads t WHERE t.id = ${threadId} AND t.agent_name = ${agentName}
        `,
      );
      if (header === undefined) {
        return Option.none();
      }
      const rows = yield* decodeRows(
        EntryRow,
        yield* sql`
          SELECT e.recorded_at AS at,
            CASE m.role WHEN 'assistant' THEN 'agent' WHEN 'report' THEN 'schedule'
              ELSE COALESCE(json_extract(e.payload, '$.principal.kind'), 'owner') END AS by,
            m.text AS text, json_extract(e.payload, '$.runId') AS runId, m.tool_calls AS toolCalls
          FROM messages m JOIN events e ON e.sequence = m.sequence
          WHERE m.thread_id = ${threadId} AND m.role IN ('user', 'assistant', 'report')
          ORDER BY m.sequence LIMIT ${limit} OFFSET ${skip}
        `,
      );
      const entries = yield* Effect.forEach(rows, (row) =>
        Effect.map(
          row.runId === null ? Effect.succeed([]) : toolCallsOfReply(row.runId, row.toolCalls),
          (toolCalls): HistoryEntry => ({ at: row.at, by: row.by, text: row.text, toolCalls }),
        ),
      );
      const { ownerTitled, ownerFiled, ...shown } = header;
      return Option.some({
        threadId,
        ...shown,
        ownerTitled: ownerTitled === 1,
        ownerFiled: ownerFiled === 1,
        entries,
      });
    });

  /**
   * The Agent's Threads, the latest activity first. `topic` is a Topic's
   * name, compared as Topics are, or `Unfiled`; `settled` keeps the Threads
   * that are, or are not, settled. None when `topic` names no Topic.
   */
  const listThreads = ({
    agentName,
    topic,
    settled,
    limit,
    skip,
  }: {
    readonly agentName: string;
    readonly topic?: string;
    readonly settled?: boolean;
    readonly limit: number;
    readonly skip: number;
  }): Effect.Effect<
    Option.Option<{ rows: ReadonlyArray<ThreadListing>; more: boolean }>,
    Failure
  > =>
    Effect.gen(function* () {
      const wanted = topic?.trim().toLowerCase();
      const topics = yield* decodeRows(
        TopicRow,
        yield* sql`SELECT id, name FROM topics WHERE agent_id = ${agentName}`,
      );
      const named = topics.find(({ name }) => name.trim().toLowerCase() === wanted);
      const unfiled = wanted === unfiledTopic.toLowerCase() && named === undefined;
      if (wanted !== undefined && named === undefined && !unfiled) {
        return Option.none();
      }
      const found = yield* decodeRows(
        ListingRow,
        yield* sql`
          SELECT t.id AS threadId, ${titleOfThread(sql, 't.id')} AS title,
            ${titleAuthorOfThread(sql, 't.id')} AS titleBy, tp.name AS topic,
            t.title_by_owner AS ownerTitled, COALESCE(f.topic_by_owner, 0) AS ownerFiled,
            COALESCE(f.pinned, 0) AS pinned, f.settled_at IS NOT NULL AS settled,
            a.recorded_at AS latestActivity,
            (SELECT r.status FROM runs r WHERE r.thread_id = t.id ORDER BY r.rowid DESC LIMIT 1) AS latestRun
          FROM threads t
          LEFT JOIN thread_filing f ON f.thread_id = t.id
          LEFT JOIN topics tp ON tp.id = f.topic_id
          JOIN events a ON a.sequence = (
            SELECT MAX(e.sequence) FROM events e
            WHERE e.stream_id = 'thread:' || t.id
              AND e.type NOT IN (
                'ThreadMoved', 'ThreadPinSet', 'ThreadSettled', 'ThreadReturned', 'ThreadRenamed'
              )
          )
          WHERE t.agent_name = ${agentName}
            ${named === undefined ? sql`` : sql`AND f.topic_id = ${named.id}`}
            ${unfiled ? sql`AND f.topic_id IS NULL` : sql``}
            ${settled === undefined ? sql`` : sql`AND (f.settled_at IS NOT NULL) = ${Number(settled)}`}
          ORDER BY a.sequence DESC LIMIT ${limit + 1} OFFSET ${skip}
        `,
      );
      return Option.some({
        rows: found.slice(0, limit).map((row) => ({
          ...row,
          ownerTitled: row.ownerTitled === 1,
          ownerFiled: row.ownerFiled === 1,
          pinned: row.pinned === 1,
          settled: row.settled === 1,
        })),
        more: found.length > limit,
      });
    });

  return { readThread, listThreads };
}
