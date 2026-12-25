import { Effect } from 'effect';
import { Migrator } from 'effect/sql';
import { SqlClient } from 'effect/sql';

// The Thread store's schema. A migration is never edited once it has shipped:
// a change is a new migration, followed by a rebuild of the projections when a
// projection's shape changed.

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
  // rebuild clears it, and no row is ever deleted. A message names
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

  // A Run is recorded step by step. The new Run columns and the
  // context pointers are projections, filled here as a rebuild would fill
  // them: a Run's live output is its own id until it continues, a Run with a
  // recorded reply is at step 1 because that reply was its one model call, a
  // Run with none has no step, and each Thread's pointer is at its first
  // event, Thread opened. The Model call
  // and Context tables are not projections: no rebuild clears or reads them.
  '0006_run_steps': Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`ALTER TABLE runs ADD COLUMN live_output TEXT NOT NULL DEFAULT ''`;
    yield* sql`UPDATE runs SET live_output = id`;
    yield* sql`ALTER TABLE runs ADD COLUMN last_step INTEGER NOT NULL DEFAULT 0`;
    yield* sql`
      UPDATE runs SET last_step = 1
      WHERE id IN (
        SELECT json_extract(payload, '$.runId') FROM events WHERE type = 'AssistantMessageRecorded'
      )
    `;
    yield* sql`ALTER TABLE runs ADD COLUMN continued_at_step INTEGER`;
    yield* sql`CREATE TABLE context_pointers (thread_id TEXT PRIMARY KEY, sequence INTEGER NOT NULL)`;
    yield* sql`
      INSERT INTO context_pointers (thread_id, sequence)
      SELECT json_extract(payload, '$.threadId'), sequence FROM events WHERE type = 'ThreadOpened'
    `;
    yield* sql`
      CREATE TABLE model_calls (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        step INTEGER NOT NULL,
        purpose TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        parameters TEXT,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        outcome TEXT,
        first_chunk_ms INTEGER,
        usage TEXT,
        finish_reason TEXT,
        error TEXT,
        response TEXT,
        events TEXT NOT NULL DEFAULT '[]'
      )
    `;
    yield* sql`CREATE INDEX model_calls_by_run ON model_calls (run_id, step)`;
    // A Context: its envelope, and its parts in order by hash. Each distinct
    // part is stored once in context_parts.
    yield* sql`CREATE TABLE contexts (model_call_id TEXT PRIMARY KEY, envelope TEXT)`;
    yield* sql`
      CREATE TABLE context_entries (
        model_call_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        kind TEXT NOT NULL,
        part TEXT NOT NULL,
        PRIMARY KEY (model_call_id, position)
      )
    `;
    yield* sql`CREATE TABLE context_parts (hash TEXT PRIMARY KEY, body TEXT NOT NULL)`;
  }),

  // The Agent calls tools. A reply's tool calls and a tool call's
  // result are messages, and the tool calls of each Run are a projection of
  // their own. Every earlier reply called no tool, so the defaults and a Run's
  // last reply step, its last step, are what a rebuild would give.
  '0007_tool_calls': Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`ALTER TABLE messages ADD COLUMN tool_calls TEXT NOT NULL DEFAULT '[]'`;
    yield* sql`ALTER TABLE messages ADD COLUMN tool_call_id TEXT`;
    yield* sql`ALTER TABLE runs ADD COLUMN last_reply_step INTEGER NOT NULL DEFAULT 0`;
    yield* sql`UPDATE runs SET last_reply_step = last_step`;
    yield* sql`
      CREATE TABLE tool_calls (
        run_id TEXT NOT NULL,
        id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        reply_step INTEGER NOT NULL,
        position INTEGER NOT NULL,
        name TEXT NOT NULL,
        arguments TEXT NOT NULL,
        tool_class TEXT,
        principal TEXT,
        started_step INTEGER,
        ended_step INTEGER,
        outcome TEXT,
        duration_ms INTEGER,
        PRIMARY KEY (run_id, id)
      )
    `;
  }),

  // The Policy decides each tool call. Each table recorded is a
  // projection row, and a tool call's row holds its decision. No earlier
  // event records either, so the empty table and the null columns are what a
  // rebuild would give.
  '0008_policy': Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      CREATE TABLE policy_tables (
        sequence INTEGER PRIMARY KEY,
        id TEXT NOT NULL,
        policy_table TEXT NOT NULL
      )
    `;
    yield* sql`ALTER TABLE tool_calls ADD COLUMN policy_outcome TEXT`;
    yield* sql`ALTER TABLE tool_calls ADD COLUMN policy_rule TEXT`;
    yield* sql`ALTER TABLE tool_calls ADD COLUMN policy_table TEXT`;
    yield* sql`ALTER TABLE tool_calls ADD COLUMN policy_raised INTEGER`;
  }),

  // History search: a full-text table of what the owner and the Agent said,
  // one row per message with text, its rowid the sequence of the event that
  // recorded it. It is a projection, filled here from the messages as a
  // rebuild would fill it from the log. A table that is already there is
  // emptied first, so running the migration again gives the same rows.
  '0009_history_search': Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      CREATE VIRTUAL TABLE IF NOT EXISTS history_search USING fts5(
        text, thread_id UNINDEXED, author UNINDEXED,
        tokenize = 'porter unicode61 remove_diacritics 2'
      )
    `;
    yield* sql`DELETE FROM history_search`;
    yield* sql`
      INSERT INTO history_search (rowid, text, thread_id, author)
      SELECT m.sequence, m.text, m.thread_id,
        CASE m.role WHEN 'assistant' THEN 'agent' ELSE json_extract(e.payload, '$.principal.kind') END
      FROM messages m JOIN events e ON e.sequence = m.sequence
      WHERE m.role IN ('user', 'assistant') AND m.text <> ''
      ORDER BY m.sequence
    `;
  }),

  // A Thread's given title, or NULL for a Thread that shows the title from its
  // first Input. The column is filled from the log as a rebuild would fill it:
  // the title of the Thread's last Thread renamed event. A column that is
  // already there is kept, so running the migration again gives the same rows.
  '0010_thread_titles': Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const columns = yield* sql`SELECT name FROM pragma_table_info('threads') WHERE name = 'title'`;
    if (columns.length === 0) {
      yield* sql`ALTER TABLE threads ADD COLUMN title TEXT`;
    }
    yield* sql`
      UPDATE threads SET title = (
        SELECT json_extract(e.payload, '$.title') FROM events e
        WHERE e.type = 'ThreadRenamed' AND e.stream_id = 'thread:' || threads.id
        ORDER BY e.sequence DESC LIMIT 1
      )
    `;
  }),

  // A Run waits for the owner. Each Approval is a projection row,
  // and a Run's status can be waiting. No earlier event records an Approval,
  // so the empty table is what a rebuild would give. A table that is already
  // there is kept, so running the migration again changes nothing.
  '0011_waiting_runs': Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        tool_call_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        request TEXT NOT NULL,
        approve TEXT NOT NULL,
        deny TEXT NOT NULL,
        why TEXT NOT NULL,
        requested_at TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        state TEXT NOT NULL,
        answered_by TEXT,
        answered_at TEXT,
        waited_ms INTEGER
      )
    `;
    yield* sql`CREATE INDEX IF NOT EXISTS approvals_by_run ON approvals (run_id, tool_call_id)`;
  }),

  // The Judge reviews a call the Policy decides review. A tool
  // call's row holds the Judge's verdict, its reason, why Odin could not read
  // the answer when it could not, and the Judge's Model call. No earlier event
  // records a verdict, so the null columns are what a rebuild would give. A
  // column that is already there is kept, so running the migration again
  // changes nothing.
  '0012_judge_verdicts': Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const columns = ['judge_verdict', 'judge_reason', 'judge_failure', 'judge_model_call'];
    const present = yield* sql<{ readonly name: string }>`
      SELECT name FROM pragma_table_info('tool_calls') WHERE name IN ${sql.in(columns)}
    `;
    for (const column of columns.filter((name) => !present.some((row) => row.name === name))) {
      yield* sql`ALTER TABLE tool_calls ADD COLUMN ${sql(column)} TEXT`;
    }
  }),

  // Earlier settlements were all manual, so a rebuild also gives NULL.
  '0013_automatic_settling': Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const columns =
      yield* sql`SELECT name FROM pragma_table_info('thread_filing') WHERE name = 'auto_settled_sequence'`;
    if (columns.length === 0) {
      yield* sql`ALTER TABLE thread_filing ADD COLUMN auto_settled_sequence INTEGER`;
    }
  }),

  // The owner's choices (docs/thread-store.md, "The owner's choices"): whether
  // the owner made the latest change to a Thread's title and to its Topic,
  // and what a tool's check of them read when its call was decided. Each is
  // filled from the log as a rebuild would fill it: the source of the
  // Thread's last Thread renamed and Thread moved, and the check of each
  // call's last decision that recorded one. A version 1 event has no source and is not the
  // owner's, as its upgrade reads. A column that is already there is kept, so
  // running the migration again gives the same rows.
  '0014_owner_choices': Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const added = [
      ['threads', 'title_by_owner', sql`INTEGER NOT NULL DEFAULT 0`],
      ['thread_filing', 'topic_by_owner', sql`INTEGER NOT NULL DEFAULT 0`],
      ['tool_calls', 'owner_choice', sql`TEXT`],
    ] as const;
    for (const [table, column, type] of added) {
      const present =
        yield* sql`SELECT name FROM pragma_table_info(${table}) WHERE name = ${column}`;
      if (present.length === 0) {
        yield* sql`ALTER TABLE ${sql(table)} ADD COLUMN ${sql(column)} ${type}`;
      }
    }
    const byOwner = (type: string, stream: string) => sql`COALESCE((
      SELECT e.version >= 2 AND json_extract(e.payload, '$.source') = 'owner' FROM events e
      WHERE e.type = ${type} AND e.stream_id = 'thread:' || ${sql.literal(stream)}
      ORDER BY e.sequence DESC LIMIT 1
    ), 0)`;
    yield* sql`UPDATE threads SET title_by_owner = ${byOwner('ThreadRenamed', 'threads.id')}`;
    yield* sql`
      UPDATE thread_filing SET topic_by_owner = ${byOwner('ThreadMoved', 'thread_filing.thread_id')}
    `;
    yield* sql`
      UPDATE tool_calls SET owner_choice = (
        SELECT json_extract(e.payload, '$.ownerChoice') FROM events e
        WHERE e.type = 'ToolCallDecided' AND e.version >= 2
          AND e.stream_id = 'thread:' || tool_calls.thread_id
          AND json_extract(e.payload, '$.runId') = tool_calls.run_id
          AND json_extract(e.payload, '$.toolCallId') = tool_calls.id
          AND json_extract(e.payload, '$.ownerChoice') IS NOT NULL
        ORDER BY e.sequence DESC LIMIT 1
      )
    `;
  }),

  // Daily Model calls belong to the Agent. They survive projection rebuilds.
  '0015_memory_consolidations': Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE IF NOT EXISTS memory_consolidations (
      agent TEXT NOT NULL, day TEXT NOT NULL, source TEXT NOT NULL,
      provider TEXT NOT NULL, model TEXT NOT NULL, started_at TEXT NOT NULL,
      request TEXT, answer TEXT, ended_at TEXT, usage TEXT, outcome TEXT, result TEXT,
      PRIMARY KEY(agent, day)
    )`;
  }),

  // Earlier logs contain no Compactions, so their working briefs start empty.
  '0016_working_briefs': Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const columns =
      yield* sql`SELECT name FROM pragma_table_info('context_pointers') WHERE name = 'summary'`;
    if (columns.length === 0) {
      yield* sql`ALTER TABLE context_pointers ADD COLUMN summary TEXT`;
    }
  }),

  // Schedules. Earlier logs have no Schedule events, so the new
  // tables start empty, no earlier message is a report, and no earlier call
  // ran under an advance approval.
  '0017_schedules': Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE IF NOT EXISTS schedules (
      id TEXT PRIMARY KEY, agent_name TEXT NOT NULL, definition TEXT NOT NULL,
      status TEXT NOT NULL, cursor TEXT NOT NULL, approval TEXT, revision TEXT NOT NULL,
      created_at TEXT NOT NULL, sequence INTEGER NOT NULL
    )`;
    yield* sql`CREATE TABLE IF NOT EXISTS schedule_executions (
      id TEXT PRIMARY KEY, schedule_id TEXT NOT NULL, due_at TEXT NOT NULL,
      started_at TEXT NOT NULL, catch_up INTEGER NOT NULL, destination TEXT NOT NULL,
      snapshot INTEGER, scope TEXT NOT NULL, sequence INTEGER NOT NULL,
      ended_at TEXT, outcome TEXT, report TEXT, delivered_at TEXT, delivered_sequence INTEGER
    )`;
    yield* sql`CREATE INDEX IF NOT EXISTS schedule_executions_by_schedule
      ON schedule_executions (schedule_id, sequence)`;
    yield* sql`CREATE TABLE IF NOT EXISTS schedule_skips (
      schedule_id TEXT NOT NULL, due_at TEXT NOT NULL, sequence INTEGER NOT NULL,
      recorded_at TEXT NOT NULL
    )`;
    const added = [
      ['messages', 'report'],
      ['tool_calls', 'advance_approval'],
      ['tool_calls', 'nothing_to_report'],
    ] as const;
    for (const [table, column] of added) {
      const present =
        yield* sql`SELECT name FROM pragma_table_info(${table}) WHERE name = ${column}`;
      if (present.length === 0) {
        yield* sql`ALTER TABLE ${sql(table)} ADD COLUMN ${sql(column)} ${column === 'nothing_to_report' ? sql`INTEGER NOT NULL DEFAULT 0` : sql`TEXT`}`;
      }
    }
  }),

  // The Policy page lists the latest Judge verdicts (docs/thread-store.md,
  // "Editing the Policy"). A tool call's row holds when its verdict was
  // recorded and the event's sequence, filled from the log as a rebuild
  // fills them. A column that is already there is kept, so running the
  // migration again gives the same rows.
  '0018_judge_verdict_times': Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const added = [
      ['judge_sequence', sql`INTEGER`],
      ['judge_recorded_at', sql`TEXT`],
    ] as const;
    for (const [column, type] of added) {
      const present =
        yield* sql`SELECT name FROM pragma_table_info('tool_calls') WHERE name = ${column}`;
      if (present.length === 0) {
        yield* sql`ALTER TABLE tool_calls ADD COLUMN ${sql(column)} ${type}`;
      }
    }
    const verdict = (column: 'sequence' | 'recorded_at') => sql`(
      SELECT e.${sql(column)} FROM events e
      WHERE e.type = 'JudgeVerdictRecorded'
        AND e.stream_id = 'thread:' || tool_calls.thread_id
        AND json_extract(e.payload, '$.runId') = tool_calls.run_id
        AND json_extract(e.payload, '$.toolCallId') = tool_calls.id
      ORDER BY e.sequence DESC LIMIT 1
    )`;
    yield* sql`
      UPDATE tool_calls SET judge_sequence = ${verdict('sequence')},
        judge_recorded_at = ${verdict('recorded_at')}
      WHERE judge_verdict IS NOT NULL
    `;
    yield* sql`CREATE INDEX IF NOT EXISTS tool_calls_by_verdict ON tool_calls (judge_sequence)`;
  }),

  // Callers and their direct calls (docs/thread-store.md, "Callers"). The
  // tables start empty: no earlier event names a Caller.
  '0019_callers': Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE IF NOT EXISTS callers (
      name TEXT PRIMARY KEY, key_hash TEXT UNIQUE, tools TEXT NOT NULL,
      revision INTEGER NOT NULL, paired_at TEXT NOT NULL, revoked_at TEXT
    )`;
    yield* sql`CREATE TABLE IF NOT EXISTS direct_calls (
      id TEXT PRIMARY KEY, caller TEXT NOT NULL, tool TEXT NOT NULL, tool_class TEXT NOT NULL,
      arguments TEXT NOT NULL, decision TEXT NOT NULL, rule TEXT NOT NULL, table_id TEXT NOT NULL,
      raised INTEGER NOT NULL, decided_at TEXT NOT NULL, ended_at TEXT, outcome TEXT,
      content TEXT, duration_ms INTEGER, sequence INTEGER NOT NULL
    )`;
    yield* sql`CREATE INDEX IF NOT EXISTS direct_calls_by_caller ON direct_calls (caller, sequence)`;
  }),

  // Requests (docs/thread-store.md, "Requests"). The table starts empty: no
  // earlier event holds one. `sent_at` is when the Caller sent it, which Run
  // again leaves alone.
  '0020_requests': Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE IF NOT EXISTS requests (
      id TEXT PRIMARY KEY, caller TEXT NOT NULL, thread_id TEXT NOT NULL,
      input_id TEXT NOT NULL, sequence INTEGER NOT NULL, sent_at TEXT NOT NULL
    )`;
    yield* sql`CREATE INDEX IF NOT EXISTS requests_by_caller ON requests (caller, sequence)`;
  }),

  // One row per Model call of a consolidation. Attempts from before batches
  // have none: their request and answer stay on their memory_consolidations row.
  '0021_consolidation_batches': Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE IF NOT EXISTS memory_consolidation_batches (
      agent TEXT NOT NULL, day TEXT NOT NULL, batch INTEGER NOT NULL,
      request TEXT NOT NULL, answer TEXT, usage TEXT, started_at TEXT NOT NULL,
      ended_at TEXT, outcome TEXT,
      PRIMARY KEY(agent, day, batch)
    )`;
  }),

  // The owner's logins (docs/configuration.md, "The owner's login"). Not a
  // projection: no event records a login.
  '0022_owner_logins': Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE IF NOT EXISTS owner_logins (
      token_hash TEXT PRIMARY KEY, started_at TEXT NOT NULL, last_used_at TEXT NOT NULL
    )`;
  }),
});
