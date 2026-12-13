import { randomUUID } from 'node:crypto';
import { SqliteClient, SqliteMigrator } from '@effect/sql-sqlite-node';
import { Clock, Context, Data, Effect, Layer, Option, PubSub, Result, Schema } from 'effect';
import type { Scope } from 'effect';
import { SqlClient } from 'effect/sql';
import type { SqlError } from 'effect/sql/SqlError';
import { chatViewOf } from './chat-view.ts';
import type { ChatView } from './chat-view.ts';
import { decide } from './decider.ts';
import type {
  AgentRecord,
  Command,
  CommandRejected,
  DecisionState,
  InputRecord,
  RunRecord,
  ThreadRecord,
} from './decider.ts';
import {
  decodeStoredEvent,
  encodeEventPayload,
  InputContent,
  Principal,
  streamIdOf,
} from './events.ts';
import type { OdinEvent, StoredEvent } from './events.ts';
import { threadStoreMigrations } from './migrations.ts';

/** The Thread store could not read or write its database. */
export class StoreError extends Data.TaggedError('StoreError')<{ readonly message: string }> {}

/** One entry of the conversation the model sees. */
export interface ThreadMessage {
  /** The sequence number of the event that recorded the message. */
  readonly sequence: number;
  readonly role: 'user' | 'assistant';
  readonly text: string;
}

/**
 * Odin's record of its Agents, Threads, Inputs, and Runs (docs/thread-store.md).
 * Every change is a command, decided and committed in one transaction.
 */
export class ThreadStore extends Context.Service<
  ThreadStore,
  {
    /** Decides and commits one command, and returns the events it recorded. */
    readonly execute: (
      command: Command,
    ) => Effect.Effect<ReadonlyArray<StoredEvent>, CommandRejected | StoreError>;
    /** Decides and commits commands in order in one transaction. A rejection records none of them. */
    readonly executeAll: (
      commands: ReadonlyArray<Command>,
    ) => Effect.Effect<ReadonlyArray<StoredEvent>, CommandRejected | StoreError>;
    readonly agent: (name: string) => Effect.Effect<Option.Option<AgentRecord>, StoreError>;
    readonly thread: (id: string) => Effect.Effect<Option.Option<ThreadRecord>, StoreError>;
    readonly run: (id: string) => Effect.Effect<Option.Option<RunRecord>, StoreError>;
    /** The Thread's Run that is `running`, if it has one. */
    readonly runningRun: (threadId: string) => Effect.Effect<Option.Option<RunRecord>, StoreError>;
    /** Every Run that is `running`, on any Thread. */
    readonly runningRuns: Effect.Effect<ReadonlyArray<RunRecord>, StoreError>;
    /** A Thread's messages in log order. */
    readonly threadMessages: (
      threadId: string,
    ) => Effect.Effect<ReadonlyArray<ThreadMessage>, StoreError>;
    readonly chatView: (
      agentName: string,
      selected?: string,
    ) => Effect.Effect<ChatView, StoreError>;
    /** Last committed event id, for cheap revalidation of an unchanged view. */
    readonly revision: Effect.Effect<string, StoreError>;
    /** Latest settings events, one per section, in a single read. */
    readonly sections: Effect.Effect<ReadonlyArray<StoredEvent>, StoreError>;
    readonly hostedId: Effect.Effect<Option.Option<string>, StoreError>;
    /** The whole log in sequence order. */
    readonly events: Effect.Effect<ReadonlyArray<StoredEvent>, StoreError>;
    /** Clears every projection and applies the whole log again. */
    readonly rebuildProjections: Effect.Effect<void, StoreError>;
    /** Committed events, in log order, from the moment of subscribing. */
    readonly subscribe: Effect.Effect<PubSub.Subscription<StoredEvent>, never, Scope.Scope>;
  }
>()('@odin/core/ThreadStore') {}

const AgentRow = Schema.Struct({
  name: Schema.String,
  instructions: Schema.String,
  model: Schema.fromJsonString(
    Schema.Struct({
      provider: Schema.Literal('openai-compatible'),
      baseURL: Schema.String,
      model: Schema.String,
      apiKeyEnv: Schema.String,
    }),
  ),
});
const SectionRow = Schema.Struct({
  agentId: Schema.String,
  section: Schema.String,
  revision: Schema.String,
});
const ThreadRow = Schema.Struct({ id: Schema.String, agent_name: Schema.String });
const InputRow = Schema.Struct({
  id: Schema.String,
  thread_id: Schema.String,
  run_id: Schema.NullOr(Schema.String),
});
const RunRow = Schema.Struct({
  id: Schema.String,
  thread_id: Schema.String,
  input_id: Schema.String,
  status: Schema.Literals(['running', 'completed', 'stopped', 'failed']),
});
function toRunRecord(row: typeof RunRow.Type): RunRecord {
  return { id: row.id, threadId: row.thread_id, inputId: row.input_id, status: row.status };
}
const MessageRow = Schema.Struct({
  sequence: Schema.Number,
  role: Schema.Literals(['user', 'assistant']),
  text: Schema.String,
});
const EventRow = Schema.Struct({
  sequence: Schema.Number,
  event_id: Schema.String,
  stream_id: Schema.String,
  stream_version: Schema.Number,
  type: Schema.String,
  version: Schema.Number,
  recorded_at: Schema.String,
  payload: Schema.String,
});
const StreamVersionRow = Schema.Struct({ version: Schema.Number });

const encodePrincipal = Schema.encodeSync(Schema.fromJsonString(Principal));
const encodeInputContent = Schema.encodeSync(Schema.fromJsonString(InputContent));
const encodeModel = Schema.encodeSync(AgentRow.fields.model);

function toStoreError(
  error: SqlError | Schema.SchemaError | { readonly message: string },
): StoreError {
  return new StoreError({ message: `Thread store: ${error.message}` });
}

/** Reads rows and decodes them with `row`. */
const rows = <S extends Schema.Constraint>(
  row: S,
  query: Effect.Effect<ReadonlyArray<unknown>, SqlError>,
): Effect.Effect<ReadonlyArray<S['Type']>, StoreError, S['DecodingServices']> =>
  query.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(row))),
    Effect.mapError(toStoreError),
  );

const first = <S extends Schema.Constraint>(
  row: S,
  query: Effect.Effect<ReadonlyArray<unknown>, SqlError>,
) => Effect.map(rows(row, query), (found) => Option.fromNullishOr(found[0]));

/** Builds the Thread store on the SqlClient in context. Migrations must already have run. */
export const makeThreadStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const committed = yield* PubSub.unbounded<StoredEvent>();

  const agent = (name: string) =>
    first(AgentRow, sql`SELECT name, instructions, model FROM agents WHERE name = ${name}`);
  const thread = (id: string) =>
    Effect.map(
      first(ThreadRow, sql`SELECT id, agent_name FROM threads WHERE id = ${id}`),
      Option.map((row): ThreadRecord => ({ id: row.id, agentName: row.agent_name })),
    );
  const input = (id: string) =>
    Effect.map(
      first(InputRow, sql`SELECT id, thread_id, run_id FROM inputs WHERE id = ${id}`),
      Option.map((row): InputRecord => ({
        id: row.id,
        threadId: row.thread_id,
        runId: row.run_id ?? undefined,
      })),
    );
  const run = (id: string) =>
    Effect.map(
      first(RunRow, sql`SELECT id, thread_id, input_id, status FROM runs WHERE id = ${id}`),
      Option.map(toRunRecord),
    );
  const runningRun = (threadId: string) =>
    Effect.map(
      first(
        RunRow,
        sql`SELECT id, thread_id, input_id, status FROM runs WHERE thread_id = ${threadId} AND status = 'running'`,
      ),
      Option.map(toRunRecord),
    );

  const runningRuns = Effect.map(
    rows(RunRow, sql`SELECT id, thread_id, input_id, status FROM runs WHERE status = 'running'`),
    (found) => found.map(toRunRecord),
  );
  const runsOfInput = (inputId: string) =>
    Effect.map(
      rows(
        RunRow,
        sql`SELECT id, thread_id, input_id, status FROM runs WHERE input_id = ${inputId}`,
      ),
      (found) => found.map(toRunRecord),
    );

  /** Loads the records a command names into a decision state. */
  const loadState = (command: Command): Effect.Effect<DecisionState, StoreError> =>
    Effect.gen(function* () {
      const agentName =
        command._tag === 'ConfigureAgent'
          ? command.agent.name
          : command._tag === 'SaveAgentSection'
            ? command.agentId
            : command._tag === 'OpenThread'
              ? command.agentName
              : undefined;
      const threadId = 'threadId' in command ? command.threadId : undefined;
      const inputId = 'inputId' in command ? command.inputId : undefined;
      const runId = 'runId' in command ? command.runId : undefined;
      const [agentRecord, threadRecord, inputRecord, runRecord, threadRunning] = yield* Effect.all([
        agentName === undefined ? Effect.succeedNone : agent(agentName),
        threadId === undefined ? Effect.succeedNone : thread(threadId),
        inputId === undefined ? Effect.succeedNone : input(inputId),
        runId === undefined ? Effect.succeedNone : run(runId),
        // Start Run is rejected while the Thread already has a Run running.
        command._tag === 'StartRun' ? runningRun(command.threadId) : Effect.succeedNone,
      ]);
      const runs = new Map(keyed(runRecord, (record) => record.id));
      for (const record of Option.toArray(threadRunning)) {
        runs.set(record.id, record);
      }
      if (command._tag === 'RecoverRun') {
        // Recover Run retries a Run only when its Input has no other Run, and
        // the retry's id must be new.
        const inputRuns = yield* Option.match(runRecord, {
          onNone: () => Effect.succeed([]),
          onSome: (record) => runsOfInput(record.inputId),
        });
        const retry = yield* run(command.retryRunId);
        for (const record of [...inputRuns, ...Option.toArray(retry)]) {
          runs.set(record.id, record);
        }
      }
      return {
        sections:
          command._tag === 'SaveAgentSection'
            ? yield* rows(
                SectionRow,
                sql`SELECT agent_id AS agentId, section, event_id AS revision FROM agent_sections`,
              )
            : [],
        agents: keyed(agentRecord, (record) => record.name),
        threads: keyed(threadRecord, (record) => record.id),
        inputs: keyed(inputRecord, (record) => record.id),
        runs,
      };
    });

  /** Applies one stored event to the projections. */
  const project = ({ sequence, event, eventId }: StoredEvent): Effect.Effect<void, SqlError> => {
    switch (event._tag) {
      case 'AgentSectionSaved':
        return sql`
          INSERT INTO agent_sections (section, agent_id, event_id)
          VALUES (${event.section.kind}, ${event.agentId}, ${eventId})
          ON CONFLICT(section) DO UPDATE SET event_id = excluded.event_id
        `.pipe(Effect.asVoid);
      case 'AgentConfigured': {
        const model = encodeModel(event.model);
        return sql`
          INSERT INTO agents (name, instructions, model)
          VALUES (${event.name}, ${event.instructions}, ${model})
          ON CONFLICT (name) DO UPDATE SET instructions = excluded.instructions, model = excluded.model
        `.pipe(Effect.asVoid);
      }
      case 'ThreadOpened':
        return sql`INSERT INTO threads (id, agent_name) VALUES (${event.threadId}, ${event.agentName})`.pipe(
          Effect.asVoid,
        );
      case 'InputReceived':
        return Effect.all([
          sql`
            INSERT INTO inputs (id, thread_id, principal, content)
            VALUES (${event.inputId}, ${event.threadId}, ${encodePrincipal(event.principal)}, ${encodeInputContent(event.input)})
          `,
          sql`
            INSERT INTO messages (sequence, thread_id, role, text)
            VALUES (${sequence}, ${event.threadId}, 'user', ${event.input.text})
          `,
        ]).pipe(Effect.asVoid);
      case 'RunStarted':
        return Effect.all([
          sql`
            INSERT INTO runs (id, thread_id, input_id, status)
            VALUES (${event.runId}, ${event.threadId}, ${event.inputId}, 'running')
          `,
          sql`UPDATE inputs SET run_id = ${event.runId} WHERE id = ${event.inputId}`,
        ]).pipe(Effect.asVoid);
      case 'AssistantMessageRecorded':
        return sql`
          INSERT INTO messages (sequence, thread_id, role, text)
          VALUES (${sequence}, ${event.threadId}, 'assistant', ${event.text})
        `.pipe(Effect.asVoid);
      case 'RunCompleted':
        return sql`UPDATE runs SET status = 'completed' WHERE id = ${event.runId}`.pipe(
          Effect.asVoid,
        );
      case 'RunStopped':
        return sql`UPDATE runs SET status = 'stopped' WHERE id = ${event.runId}`.pipe(
          Effect.asVoid,
        );
      case 'RunFailed':
        return sql`
          UPDATE runs SET status = 'failed', failure_reason = ${event.reason} WHERE id = ${event.runId}
        `.pipe(Effect.asVoid);
      default: {
        const _exhaustive: never = event;
        return _exhaustive;
      }
    }
  };

  /** Appends one event to the log with its envelope, then projects it. */
  const append = (event: OdinEvent): Effect.Effect<StoredEvent, StoreError> =>
    Effect.gen(function* () {
      const streamId = streamIdOf(event);
      const [current] = yield* rows(
        StreamVersionRow,
        sql`SELECT COALESCE(MAX(stream_version), 0) AS version FROM events WHERE stream_id = ${streamId}`,
      );
      const streamVersion = (current?.version ?? 0) + 1;
      const eventId = randomUUID();
      const recordedAt = new Date(yield* Clock.currentTimeMillis).toISOString();
      const { type, version, payload } = encodeEventPayload(event);
      const inserted = yield* rows(
        Schema.Struct({ sequence: Schema.Number }),
        sql`
          INSERT INTO events (event_id, stream_id, stream_version, type, version, recorded_at, payload)
          VALUES (${eventId}, ${streamId}, ${streamVersion}, ${type}, ${version}, ${recordedAt}, ${payload})
          RETURNING sequence
        `,
      );
      const sequence = inserted[0]?.sequence;
      if (sequence === undefined) {
        return yield* new StoreError({
          message: 'Thread store: an appended event has no sequence.',
        });
      }
      const stored: StoredEvent = { sequence, eventId, streamId, streamVersion, recordedAt, event };
      yield* project(stored).pipe(Effect.mapError(toStoreError));
      return stored;
    });

  /** Decides one command against the projections and records its events. Runs inside a transaction. */
  const decideAndRecord = (command: Command) =>
    Effect.gen(function* () {
      const decision = decide(yield* loadState(command), command);
      if (Result.isFailure(decision)) {
        return yield* decision.failure;
      }
      return yield* Effect.forEach(decision.success, append);
    });

  const executeAll = (
    commands: ReadonlyArray<Command>,
  ): Effect.Effect<ReadonlyArray<StoredEvent>, CommandRejected | StoreError> =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const stored = (yield* Effect.forEach(commands, decideAndRecord)).flat();
          yield* sql.afterCommit(PubSub.publishAll(committed, stored).pipe(Effect.asVoid));
          return stored;
        }),
      )
      .pipe(Effect.catchTag('SqlError', (error) => Effect.fail(toStoreError(error))));

  const readEvents = (query: Effect.Effect<ReadonlyArray<unknown>, SqlError>) =>
    Effect.gen(function* () {
      const stored = yield* rows(EventRow, query);
      return yield* Effect.forEach(stored, (row) =>
        decodeStoredEvent(row).pipe(
          Effect.map((event): StoredEvent => ({
            sequence: row.sequence,
            eventId: row.event_id,
            streamId: row.stream_id,
            streamVersion: row.stream_version,
            recordedAt: row.recorded_at,
            event,
          })),
          Effect.mapError(toStoreError),
        ),
      );
    });

  const events = readEvents(sql`SELECT * FROM events ORDER BY sequence`);

  // A single SQLite snapshot. For other Threads, only the title and
  // latest exchange are needed. Never load their assistant text.
  const chatView = (name: string, selected?: string) =>
    Effect.map(
      readEvents(sql`
    WITH visible AS (
      SELECT id, 'thread:' || id AS stream,
        (SELECT MIN(sequence) FROM messages WHERE thread_id = threads.id AND role = 'user') AS first_input,
        (SELECT MAX(sequence) FROM messages WHERE thread_id = threads.id AND role = 'user') AS last_input
      FROM threads WHERE agent_name = ${name}
    )
    SELECT e.* FROM visible v JOIN events e ON e.stream_id = v.stream
    WHERE v.id = ${selected ?? null} OR e.sequence = v.first_input
      OR (e.sequence >= v.last_input AND e.type != 'AssistantMessageRecorded')
    ORDER BY e.sequence
  `),
      (log) => chatViewOf(log, selected),
    );

  const rebuildProjections: Effect.Effect<void, StoreError> = sql
    .withTransaction(
      Effect.gen(function* () {
        yield* sql`DELETE FROM agent_sections`;
        yield* sql`DELETE FROM agents`;
        yield* sql`DELETE FROM threads`;
        yield* sql`DELETE FROM inputs`;
        yield* sql`DELETE FROM runs`;
        yield* sql`DELETE FROM messages`;
        const log = yield* events;
        yield* Effect.forEach(log, project, { discard: true });
      }),
    )
    .pipe(Effect.catchTag('SqlError', (error) => Effect.fail(toStoreError(error))));

  return ThreadStore.of({
    execute: (command) => executeAll([command]),
    executeAll,
    agent: (name) =>
      Effect.map(
        agent(name),
        Option.map((row): AgentRecord => ({
          name: row.name,
          instructions: row.instructions,
          model: row.model,
        })),
      ),
    thread,
    run,
    runningRun,
    runningRuns,
    threadMessages: (threadId) =>
      rows(
        MessageRow,
        sql`SELECT sequence, role, text FROM messages WHERE thread_id = ${threadId} ORDER BY sequence`,
      ),
    chatView,
    revision: Effect.map(
      first(
        Schema.Struct({ event_id: Schema.String }),
        sql`SELECT event_id FROM events ORDER BY sequence DESC LIMIT 1`,
      ),
      (last) => Option.getOrUndefined(last)?.event_id ?? '',
    ),
    events,
    sections: readEvents(
      sql`SELECT e.* FROM agent_sections s JOIN events e ON e.event_id=s.event_id ORDER BY s.section`,
    ),
    hostedId: Effect.map(
      first(
        SectionRow,
        sql`SELECT agent_id AS agentId, section, event_id AS revision FROM agent_sections LIMIT 1`,
      ),
      Option.map((row) => row.agentId),
    ),
    rebuildProjections,
    subscribe: PubSub.subscribe(committed),
  });
});

/**
 * The Thread store on the SQLite database at `file`, created and migrated when
 * needed. The SqlClient it opens is provided too.
 */
export function threadStoreLayer({ file }: { readonly file: string }) {
  const sqlite = SqliteClient.layer({ filename: file });
  const migrated = SqliteMigrator.layer({ loader: threadStoreMigrations }).pipe(
    Layer.provide(sqlite),
  );
  return Layer.effect(ThreadStore, makeThreadStore).pipe(
    Layer.provide(migrated),
    Layer.provideMerge(sqlite),
  );
}

function keyed<A>(record: Option.Option<A>, key: (record: A) => string): ReadonlyMap<string, A> {
  return Option.match(record, {
    onNone: () => new Map(),
    onSome: (value) => new Map([[key(value), value]]),
  });
}
