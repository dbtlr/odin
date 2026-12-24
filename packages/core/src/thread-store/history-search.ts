import { Effect, Schema } from 'effect';
import type { SqlClient } from 'effect/sql';
import type { SqlError } from 'effect/sql/SqlError';
import type { StoredEvent } from './events.ts';
import { titleAuthorOfThread, titleOfThread } from './history-pages.ts';

// History search (docs/thread-store.md, "History search"): a projection of
// what the owner and the Agent said, one row per message with text, kept in a
// full-text table. The table is built by applying events, so a rebuild
// reproduces it. Nothing outside this file names the engine or its syntax.

/** Who wrote a message: the Agent, or the kind of Principal of the Input. */
export type Author = string;

/** The author of a message that the Agent replied. */
export const agentAuthor = 'agent';

/** A search query's words in `text`: runs of letters and digits, which is what the table indexes. */
export function wordsOf(text: string): ReadonlyArray<string> {
  return text.match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * A query for the table from plain words. Each word is quoted, so no word is
 * read as syntax, and a Thread that says any of them matches; a Thread that
 * says more of them, and rarer ones, ranks higher. A repeated word is sent once:
 * the time a search takes grows with every term, and the whole server waits.
 */
export function matchExpression(query: string): string | undefined {
  const words = new Map(wordsOf(query).map((word) => [word.toLowerCase(), `"${word}"`]));
  return words.size === 0 ? undefined : [...words.values()].join(' OR ');
}

/** The words of an event that the table indexes, and who wrote them. */
export function historyEntryOf({
  event,
}: StoredEvent):
  | { readonly text: string; readonly author: Author; readonly threadId: string }
  | undefined {
  if (event._tag === 'InputReceived' && event.input.text !== '') {
    return { text: event.input.text, author: event.principal.kind, threadId: event.threadId };
  }
  if (event._tag === 'AssistantMessageRecorded' && event.text !== '') {
    return { text: event.text, author: agentAuthor, threadId: event.threadId };
  }
  // A delivered report is part of its destination's history, from its Schedule.
  if (event._tag === 'ReportDelivered' && event.report.text !== '') {
    return { text: event.report.text, author: 'schedule', threadId: event.threadId };
  }
  return undefined;
}

const PassageRow = Schema.Struct({
  threadId: Schema.String,
  title: Schema.String,
  titleBy: Schema.String,
  at: Schema.String,
  by: Schema.String,
  text: Schema.String,
});

/** One matching message, with the Thread it was said in. */
export type HistoryPassage = typeof PassageRow.Type;

/** A page of passages in rank order, and whether more follow it. */
export interface HistoryPassages {
  readonly passages: ReadonlyArray<HistoryPassage>;
  readonly more: boolean;
}

/** The tokens of a message a passage shows around the match. */
const passageTokens = 40;

export function makeHistorySearch(sql: SqlClient.SqlClient) {
  /** Adds the table's row for an event, when the event has words. */
  const project = (stored: StoredEvent): Effect.Effect<void, SqlError> => {
    const entry = historyEntryOf(stored);
    return entry === undefined
      ? Effect.void
      : sql`
          INSERT INTO history_search (rowid, text, thread_id, author)
          VALUES (${stored.sequence}, ${entry.text}, ${entry.threadId}, ${entry.author})
        `.pipe(Effect.asVoid);
  };

  const clear = sql`DELETE FROM history_search`.pipe(Effect.asVoid);

  /**
   * The messages of `agentName`'s Threads that match `query`, best first,
   * `limit` of them after skipping `skip`.
   */
  const search = ({
    agentName,
    query,
    limit,
    skip,
  }: {
    readonly agentName: string;
    readonly query: string;
    readonly limit: number;
    readonly skip: number;
  }): Effect.Effect<HistoryPassages, SqlError | Schema.SchemaError> => {
    const expression = matchExpression(query);
    if (expression === undefined) {
      return Effect.succeed({ passages: [], more: false });
    }
    return Effect.gen(function* () {
      const found = yield* sql`
        SELECT h.thread_id AS threadId,
          ${titleOfThread(sql, 'h.thread_id')} AS title,
          ${titleAuthorOfThread(sql, 'h.thread_id')} AS titleBy,
          e.recorded_at AS at,
          h.author AS by,
          snippet(history_search, 0, '', '', '…', ${passageTokens}) AS text
        FROM history_search h
        JOIN threads t ON t.id = h.thread_id
        JOIN events e ON e.sequence = h.rowid
        WHERE history_search MATCH ${expression} AND t.agent_name = ${agentName}
        ORDER BY h.rank, h.rowid DESC
        LIMIT ${limit + 1} OFFSET ${skip}
      `;
      const passages = yield* Schema.decodeUnknownEffect(Schema.Array(PassageRow))(found);
      return { passages: passages.slice(0, limit), more: passages.length > limit };
    });
  };

  return { project, clear, search };
}
