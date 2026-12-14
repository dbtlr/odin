import { Effect } from 'effect';
import { Migrator } from 'effect/sql';
import { SqlClient } from 'effect/sql';

// The Thread store's schema. A migration is never edited once it has shipped:
// a change is a new migration, followed by a rebuild of the projections when a
// projection's shape changed (ADR-0005).

const initialSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // The log. `sequence` orders every event; `stream_version` numbers the events
  // of one stream, and the unique index rejects a conflicting write.
  yield* sql`
    CREATE TABLE events (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      stream_id TEXT NOT NULL,
      stream_version INTEGER NOT NULL,
      type TEXT NOT NULL,
      version INTEGER NOT NULL,
      recorded_at TEXT NOT NULL,
      payload TEXT NOT NULL,
      UNIQUE (stream_id, stream_version)
    )
  `;
  // The projections, rebuilt from the log by `rebuildProjections`.
  yield* sql`
    CREATE TABLE agents (
      name TEXT PRIMARY KEY,
      instructions TEXT NOT NULL,
      model TEXT NOT NULL
    )
  `;
  yield* sql`CREATE TABLE threads (id TEXT PRIMARY KEY, agent_name TEXT NOT NULL)`;
  yield* sql`
    CREATE TABLE inputs (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      principal TEXT NOT NULL,
      content TEXT NOT NULL,
      run_id TEXT
    )
  `;
  yield* sql`
    CREATE TABLE runs (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      input_id TEXT NOT NULL,
      status TEXT NOT NULL,
      failure_reason TEXT
    )
  `;
  // A Thread's messages, ordered by the sequence of the event that added each.
  yield* sql`
    CREATE TABLE messages (
      sequence INTEGER PRIMARY KEY,
      thread_id TEXT NOT NULL,
      role TEXT NOT NULL,
      text TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX messages_by_thread ON messages (thread_id, sequence)`;
});

/** Every migration of the Thread store, in order. */
export const threadStoreMigrations = Migrator.fromRecord({
  '0001_initial_schema': initialSchema,
  // Earlier logs have no AgentSectionSaved events, so the initial projection is empty.
  '0002_agent_sections': Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE agent_sections (
      section TEXT PRIMARY KEY, agent_id TEXT NOT NULL, event_id TEXT NOT NULL
    )`;
  }),

  '0003_topics': Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE topics (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, name TEXT NOT NULL, revision TEXT NOT NULL)`;
    yield* sql`CREATE TABLE thread_filing (thread_id TEXT PRIMARY KEY, topic_id TEXT, pinned INTEGER NOT NULL DEFAULT 0)`;
  }),

  // Attachment bytes live in a content table that is not a projection: no
  // rebuild clears it, and no row is ever deleted (ADR-0008). A message names
  // its attachments as JSON refs; every earlier message has none, so the
  // default needs no rebuild.
  '0004_attachments': Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE attachment_content (id TEXT PRIMARY KEY, content_type TEXT NOT NULL, bytes BLOB NOT NULL)`;
    yield* sql`ALTER TABLE messages ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]'`;
  }),

  // The time a Thread settled, or NULL for a Thread in the list. An absent
  // filing row means not settled, so no rebuild is needed.
  '0005_settled': Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`ALTER TABLE thread_filing ADD COLUMN settled_at TEXT`;
  }),
});
